/**
 * Local storage of settings, best scores and the last replay of each drill (docs/spec.md, sections
 * 8.3 and 13; W9). Nothing leaves the browser: no cookies, no request, no account.
 *
 * - **Settings and best scores** go to `localStorage`, as JSON, under versioned keys that all start
 *   with `STORAGE_PREFIX` (`winter-driving:`), then the format version (`v1:`).
 * - **The last replay of each drill** goes to IndexedDB (`src/ui/idb.ts`), as the encoded record
 *   (`encodeReplay` in `src/coach/replay.ts`), keyed by drill id.
 *
 * Everything read back is untrusted: values are validated (types, ranges, drill id pattern, the
 * replay decoder) and anything wrong, or written by another format version, is ignored and the
 * defaults used, without throwing. Each settings field falls back on its own, so one bad field
 * does not reset the others.
 *
 * Nothing here throws into the app. A write that fails (quota full, storage blocked) returns a
 * `StorageResult` with the reason, and the value stays in memory for the session. When
 * `localStorage` or IndexedDB is unavailable (private mode, blocked by the browser), storage runs
 * from memory for the session; `status()` tells the UI so it can say progress will not be kept.
 *
 * This lives in `src/ui/` rather than `src/coach/` because it uses main-thread browser storage
 * (`localStorage` does not exist in a worker) and its callers are the menus, the settings and the
 * post-run screen; `src/coach/` stays free of browser storage so it runs in the worker and Vitest.
 *
 * ## Changing a stored format
 *
 * Bump `STORAGE_VERSION`: keys of the old version are then ignored (and removed by `clearMyData`,
 * which removes every key under `STORAGE_PREFIX`, whatever its version). Replays carry their own
 * versions, checked by `decodeReplay`.
 */

import { decodeReplay } from '../coach/replay';
import type { ReplayRecord } from '../coach/replay';
import {
  cloneBindings,
  DEFAULT_BINDINGS,
  MAX_KEYS_PER_ACTION,
  RESERVED_KEY_CODES,
} from '../input/bindings';
import type { InputBindings } from '../input/bindings';
import { DEFAULT_QUALITY_PRESET, parseQualityPreset } from '../render/quality';
import type { QualityPresetId } from '../render/quality';
import { isScenarioId } from '../scenarios/validate';
import { DEFAULT_SPEED_UNIT, parseSpeedUnit } from './units';
import type { SpeedUnit } from './units';
import { deleteReplayDatabase, getStoredReplay, openReplayDatabase, putStoredReplay } from './idb';

/** Every key this app writes to `localStorage` starts with this. */
export const STORAGE_PREFIX = 'winter-driving:';
/** Version of the `localStorage` formats below. */
export const STORAGE_VERSION = 1;
/** Prefix of the keys of the current version. */
export const KEY_PREFIX = `${STORAGE_PREFIX}v${STORAGE_VERSION}:`;
/** Key of the settings object. */
export const SETTINGS_KEY = `${KEY_PREFIX}settings`;
/** Prefix of the best score keys; the drill id follows. */
export const BEST_SCORE_KEY_PREFIX = `${KEY_PREFIX}best-score:`;

/** Highest score of a run (spec 8.4: out of 100). */
export const MAX_SCORE = 100;
/**
 * Largest replay kept, bytes (about 11 minutes of driving at single precision; a 90 s drill is
 * about 2.8 MB). A larger one is not stored, and `saveLastReplay` says so.
 */
export const MAX_STORED_REPLAY_BYTES = 20 * 1024 * 1024;

/** Sanity limits on stored field-of-view values, degrees. The camera clamps to its own range. */
export const STORED_FOV_MIN_DEG = 1;
export const STORED_FOV_MAX_DEG = 179;
/** Most cameras a stored field-of-view map may name (sanity). */
const MAX_FOV_ENTRIES = 8;
/** Longest `KeyboardEvent.code` accepted (sanity: the longest real code is under 20 characters). */
const MAX_KEY_CODE_LENGTH = 32;
/** Highest gamepad axis or button index accepted (sanity: the standard mapping uses 0 to 16). */
const MAX_GAMEPAD_INDEX = 63;

/** What the driver can set, and what the app remembers between visits. */
export interface Settings {
  /** Rendering quality preset (`src/render/quality.ts`). */
  quality: QualityPresetId;
  /**
   * Vertical field of view chosen per camera, degrees, keyed by camera mode name. A camera that is
   * not listed uses its own default; the camera module clamps a value to its allowed range.
   */
  fieldOfViewDeg: Readonly<Record<string, number>>;
  /** Control bindings (`src/input/bindings.ts`), changed on the controls screen (#27). */
  bindings: InputBindings;
  /** Whether the mouse steers (spec 7, optional; owner review R37). Off by default. */
  mouseSteering: boolean;
  /** Master audio volume, 0 (silent) to 1 (full). */
  audioVolume: number;
  /** Sound muted (the volume is kept for when it is switched back on). */
  audioMuted: boolean;
  /** Gamepad rumble on (where the browser and the pad support it). */
  rumble: boolean;
  /** Whether the driver has acknowledged the first-launch disclaimer (spec 13). */
  disclaimerAcknowledged: boolean;
  /** Unit of the speed readouts (`src/ui/units.ts`); the physics stays in m/s. */
  speedUnit: SpeedUnit;
}

/** Default master volume, 0..1 (owner review R14). */
export const DEFAULT_AUDIO_VOLUME = 0.8;

/** A fresh copy of the default settings. */
export function defaultSettings(): Settings {
  return {
    quality: DEFAULT_QUALITY_PRESET,
    fieldOfViewDeg: {},
    bindings: cloneBindings(DEFAULT_BINDINGS),
    mouseSteering: false,
    audioVolume: DEFAULT_AUDIO_VOLUME,
    audioMuted: false,
    rumble: true,
    disclaimerAcknowledged: false,
    speedUnit: DEFAULT_SPEED_UNIT,
  };
}

/** Why a write did not persist. */
export type StorageFailureReason =
  /** The browser's storage quota is full. */
  | 'quota'
  /** The browser blocks this storage (private mode, settings): the value is kept for the session. */
  | 'unavailable'
  /** The value given is not valid (a bug in the caller): nothing was stored. */
  | 'invalid'
  /** Clearing: the replay database is still open in another tab; it is deleted once that closes. */
  | 'blocked'
  /** Any other storage error. */
  | 'failed';

export type StorageResult =
  { ok: true } | { ok: false; reason: StorageFailureReason; message: string };

/** Where each kind of data lives now: kept between visits, or only for this session. */
export interface StorageStatus {
  settingsAndScores: 'persistent' | 'session';
  replays: 'persistent' | 'session';
}

/** The parts of the Web Storage API (`localStorage`) used here. */
export interface KeyValueStore {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A `KeyValueStore` in memory: the fallback when `localStorage` is unavailable. */
export class MemoryKeyValueStore implements KeyValueStore {
  protected readonly items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, String(value));
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

export interface StorageEnvironment {
  /** `localStorage`, or null when unavailable. Read from the browser by `createAppStorage`. */
  localStorage: KeyValueStore | null;
  /** `indexedDB`, or null when unavailable. */
  indexedDB: IDBFactory | null;
}

// ---------------------------------------------------------------------------------------------
// Validation of what is read back

type Data = Record<string, unknown>;

function isObject(value: unknown): value is Data {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isUnitInterval(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isGamepadIndex(value: unknown): value is number {
  return (
    Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_GAMEPAD_INDEX
  );
}

function parseKeyList(value: unknown): string[] | undefined {
  // An empty list would leave the action with no key at all (steering or braking impossible).
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_KEYS_PER_ACTION)
    return undefined;
  const keys: string[] = [];
  for (const key of value) {
    if (typeof key !== 'string' || key.length > MAX_KEY_CODE_LENGTH || !/^[A-Za-z0-9]+$/.test(key))
      return undefined;
    keys.push(key);
  }
  return keys;
}

/** Parses stored bindings; anything incomplete or out of range gives undefined (use defaults). */
export function parseBindings(value: unknown): InputBindings | undefined {
  if (!isObject(value) || !isObject(value.keyboard) || !isObject(value.gamepad)) return undefined;
  const k = value.keyboard;
  const g = value.gamepad;
  const steerLeft = parseKeyList(k.steerLeft);
  const steerRight = parseKeyList(k.steerRight);
  const throttle = parseKeyList(k.throttle);
  const brake = parseKeyList(k.brake);
  const halfPedal = parseKeyList(k.halfPedal);
  if (!steerLeft || !steerRight || !throttle || !brake || !halfPedal) return undefined;
  // The controls screen never binds a key twice or an app key (src/input/bindings.ts, rebindKey).
  const all = [...steerLeft, ...steerRight, ...throttle, ...brake, ...halfPedal];
  if (new Set(all).size !== all.length || all.some((key) => RESERVED_KEY_CODES.has(key)))
    return undefined;
  if (!isGamepadIndex(g.steerAxis) || !isGamepadIndex(g.throttleButton)) return undefined;
  if (!isGamepadIndex(g.brakeButton)) return undefined;
  return {
    keyboard: { steerLeft, steerRight, throttle, brake, halfPedal },
    gamepad: {
      steerAxis: g.steerAxis,
      throttleButton: g.throttleButton,
      brakeButton: g.brakeButton,
    },
  };
}

function parseFieldOfView(value: unknown): Record<string, number> | undefined {
  if (!isObject(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length > MAX_FOV_ENTRIES) return undefined;
  const fov: Record<string, number> = {};
  for (const [camera, deg] of entries) {
    if (!isScenarioId(camera)) return undefined;
    if (typeof deg !== 'number' || !Number.isFinite(deg)) return undefined;
    if (deg < STORED_FOV_MIN_DEG || deg > STORED_FOV_MAX_DEG) return undefined;
    fov[camera] = deg;
  }
  return fov;
}

/**
 * Parses a stored settings object. Never throws: anything that is not an object gives the
 * defaults, and each field that is missing or invalid takes its default on its own.
 */
export function parseSettings(value: unknown): Settings {
  const settings = defaultSettings();
  if (!isObject(value)) return settings;
  const quality = typeof value.quality === 'string' ? parseQualityPreset(value.quality) : undefined;
  if (quality) settings.quality = quality;
  const fov = parseFieldOfView(value.fieldOfViewDeg);
  if (fov) settings.fieldOfViewDeg = fov;
  const bindings = parseBindings(value.bindings);
  if (bindings) settings.bindings = bindings;
  if (typeof value.mouseSteering === 'boolean') settings.mouseSteering = value.mouseSteering;
  if (isUnitInterval(value.audioVolume)) settings.audioVolume = value.audioVolume;
  if (typeof value.audioMuted === 'boolean') settings.audioMuted = value.audioMuted;
  if (typeof value.rumble === 'boolean') settings.rumble = value.rumble;
  if (typeof value.disclaimerAcknowledged === 'boolean')
    settings.disclaimerAcknowledged = value.disclaimerAcknowledged;
  const speedUnit = parseSpeedUnit(value.speedUnit);
  if (speedUnit) settings.speedUnit = speedUnit;
  return settings;
}

/** Whether every field of a settings object is valid (what `saveSettings` accepts). */
function isValidSettings(s: Settings): boolean {
  return (
    isObject(s) &&
    parseQualityPreset(s.quality) === s.quality &&
    parseFieldOfView(s.fieldOfViewDeg) !== undefined &&
    parseBindings(s.bindings) !== undefined &&
    typeof s.mouseSteering === 'boolean' &&
    isUnitInterval(s.audioVolume) &&
    typeof s.audioMuted === 'boolean' &&
    typeof s.rumble === 'boolean' &&
    typeof s.disclaimerAcknowledged === 'boolean' &&
    parseSpeedUnit(s.speedUnit) === s.speedUnit
  );
}

/** Whether a value is a valid score: a finite number from 0 to `MAX_SCORE`. */
export function isValidScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_SCORE;
}

// ---------------------------------------------------------------------------------------------
// Errors

function errorName(error: unknown): string {
  return isObject(error) && typeof error.name === 'string' ? error.name : '';
}

function errorMessage(error: unknown): string {
  if (isObject(error) && typeof error.message === 'string') return error.message;
  return String(error);
}

function isQuotaError(error: unknown): boolean {
  const name = errorName(error);
  // Firefox used its own name before the standard one.
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

function failed(error: unknown): StorageResult {
  return {
    ok: false,
    reason: isQuotaError(error) ? 'quota' : 'failed',
    message: errorMessage(error),
  };
}

function invalid(message: string): StorageResult {
  return { ok: false, reason: 'invalid', message };
}

const OK: StorageResult = { ok: true };

// ---------------------------------------------------------------------------------------------
// Opening the browser's storage

/**
 * Returns `localStorage` if it can be read and written, else null. Reading the property itself
 * throws when the browser blocks storage, and Safari's old private mode threw on every write.
 */
export function probeLocalStorage(
  get: () => KeyValueStore | null | undefined,
): KeyValueStore | null {
  try {
    const store = get();
    if (!store) return null;
    const probe = `${STORAGE_PREFIX}probe`;
    store.setItem(probe, '1');
    store.removeItem(probe);
    return store;
  } catch {
    return null;
  }
}

/** The browser's `indexedDB`, or null when reading it throws or it is missing. */
function browserIndexedDb(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB;
  } catch {
    return null;
  }
}

/** Storage over the browser's `localStorage` and IndexedDB, with in-memory fallbacks. */
export function createAppStorage(): AppStorage {
  const local = probeLocalStorage(() =>
    typeof localStorage === 'undefined' ? null : localStorage,
  );
  const storage = new AppStorage({ localStorage: local, indexedDB: browserIndexedDb() });
  if (local && typeof window !== 'undefined') {
    // Another tab changed or cleared our keys: drop what this tab kept only for the session.
    window.addEventListener('storage', (event) => {
      if (event.storageArea === local) storage.handleStorageChange(event.key, event.newValue);
    });
  }
  return storage;
}

// ---------------------------------------------------------------------------------------------
// The storage object

export class AppStorage {
  /** The persistent store, or the memory fallback. */
  private readonly local: KeyValueStore;
  private readonly localPersistent: boolean;
  private readonly idbFactory: IDBFactory | null;
  private replaysPersistent: boolean;
  private db: Promise<IDBDatabase | null> | null = null;
  /** Whether the replay database opened at least once in this session. */
  private dbOpened = false;
  /**
   * Values the browser refused to persist (quota), kept for the session. Everything else is read
   * from `localStorage` on each call, so another tab's writes and "clear my data" are seen at once
   * and a lower score from this tab never overwrites a higher one written by another.
   */
  private settingsOverride: Settings | undefined;
  private readonly scoreOverrides = new Map<string, number>();
  /** Replays that could not be stored persistently, kept for the session. */
  private readonly sessionReplays = new Map<string, ArrayBuffer>();
  /** Bumped by `clearMyData`, so a replay save still in flight does not bring data back. */
  private generation = 0;

  constructor(env: StorageEnvironment) {
    this.local = env.localStorage ?? new MemoryKeyValueStore();
    this.localPersistent = env.localStorage !== null;
    this.idbFactory = env.indexedDB;
    this.replaysPersistent = env.indexedDB !== null;
  }

  /** Where data lives now. Replays turn to `session` once IndexedDB fails to open. */
  status(): StorageStatus {
    return {
      settingsAndScores: this.localPersistent ? 'persistent' : 'session',
      replays: this.replaysPersistent ? 'persistent' : 'session',
    };
  }

  private read(key: string): string | null {
    try {
      return this.local.getItem(key);
    } catch {
      return null;
    }
  }

  private write(key: string, value: string): StorageResult {
    try {
      this.local.setItem(key, value);
      return this.localPersistent
        ? OK
        : { ok: false, reason: 'unavailable', message: 'localStorage is unavailable' };
    } catch (error) {
      return failed(error);
    }
  }

  // Settings ------------------------------------------------------------------------------------

  /** The stored settings, validated; the defaults for anything missing or invalid. */
  loadSettings(): Settings {
    return structuredClone(
      this.settingsOverride ?? parseSettings(parseJson(this.read(SETTINGS_KEY))),
    );
  }

  /** Stores the settings. Invalid settings are refused; a failed write keeps them for the session. */
  saveSettings(settings: Settings): StorageResult {
    if (!isValidSettings(settings)) return invalid('settings out of range');
    const copy = parseSettings(settings);
    const result = this.write(SETTINGS_KEY, JSON.stringify(copy));
    // Without localStorage the memory store holds the value; a refused write keeps it here.
    this.settingsOverride = !result.ok && this.localPersistent ? copy : undefined;
    return result;
  }

  /**
   * Another tab changed a `localStorage` key (the `storage` event; `key` null means it cleared
   * everything). A session-only value it replaces or removes is dropped, so this tab sees the
   * change, including "clear my data".
   */
  handleStorageChange(key: string | null, newValue: string | null): void {
    if (key === null || key === SETTINGS_KEY) this.settingsOverride = undefined;
    if (key === null) this.scoreOverrides.clear();
    else if (newValue === null && key.startsWith(BEST_SCORE_KEY_PREFIX))
      this.scoreOverrides.delete(key.slice(BEST_SCORE_KEY_PREFIX.length));
  }

  // Best scores ---------------------------------------------------------------------------------

  /** The best score stored for a drill, or undefined when there is none (or it is invalid). */
  getBestScore(drillId: string): number | undefined {
    if (!isScenarioId(drillId)) return undefined;
    const value = parseJson(this.read(BEST_SCORE_KEY_PREFIX + drillId));
    const stored = isValidScore(value) ? value : undefined;
    const session = this.scoreOverrides.get(drillId);
    if (session === undefined) return stored;
    return stored === undefined ? session : Math.max(stored, session);
  }

  /** Every valid best score, by drill id. */
  bestScores(): Map<string, number> {
    const ids = new Set<string>(this.scoreOverrides.keys());
    try {
      for (let i = 0; i < this.local.length; i++) {
        const key = this.local.key(i);
        if (key?.startsWith(BEST_SCORE_KEY_PREFIX))
          ids.add(key.slice(BEST_SCORE_KEY_PREFIX.length));
      }
    } catch {
      // Listing failed: report what this session holds.
    }
    const scores = new Map<string, number>();
    for (const id of ids) {
      const score = this.getBestScore(id);
      if (score !== undefined) scores.set(id, score);
    }
    return scores;
  }

  /**
   * Records the score of a finished run: it becomes the drill's best score when it beats the
   * stored one. `saved` says whether a new best was persisted (ok when there was nothing to write).
   */
  recordScore(
    drillId: string,
    score: number,
  ): { best: number | undefined; isNewBest: boolean; saved: StorageResult } {
    const previous = this.getBestScore(drillId);
    if (!isScenarioId(drillId)) {
      return { best: undefined, isNewBest: false, saved: invalid('invalid drill id') };
    }
    if (!isValidScore(score))
      return { best: previous, isNewBest: false, saved: invalid('invalid score') };
    if (previous !== undefined && score <= previous)
      return { best: previous, isNewBest: false, saved: OK };
    const saved = this.write(BEST_SCORE_KEY_PREFIX + drillId, JSON.stringify(score));
    if (!saved.ok && this.localPersistent) this.scoreOverrides.set(drillId, score);
    else this.scoreOverrides.delete(drillId);
    return { best: score, isNewBest: true, saved };
  }

  // Replays -------------------------------------------------------------------------------------

  private replayDb(): Promise<IDBDatabase | null> {
    const factory = this.idbFactory;
    if (!factory) return Promise.resolve(null);
    if (!this.db) {
      const opening: Promise<IDBDatabase | null> = openReplayDatabase(factory, () => {
        // Closed under us (another tab cleared the data, or the browser did): reopen next time.
        if (this.db === opening) this.db = null;
      }).then(
        (db) => {
          this.dbOpened = true;
          return db;
        },
        () => {
          this.replaysPersistent = false;
          return null;
        },
      );
      this.db = opening;
    }
    return this.db;
  }

  /**
   * The last replay stored for a drill, decoded and validated, or undefined when there is none or
   * it is invalid (corrupt, another format version, another drill's, too large).
   */
  async loadLastReplay(drillId: string): Promise<ReplayRecord | undefined> {
    if (!isScenarioId(drillId)) return undefined;
    let value: unknown = this.sessionReplays.get(drillId);
    if (value === undefined) {
      const db = await this.replayDb();
      if (!db) return undefined;
      try {
        value = await getStoredReplay(db, drillId);
      } catch {
        return undefined;
      }
    }
    return decodeForDrill(value, drillId);
  }

  /**
   * Stores the encoded record of a drill's last run (`encodeReplay`), replacing the previous one.
   * Refuses a record that does not decode or belongs to another drill. When it cannot be stored
   * persistently, it is kept for the session and the result says why.
   */
  async saveLastReplay(drillId: string, buffer: ArrayBuffer): Promise<StorageResult> {
    if (!isScenarioId(drillId)) return invalid('invalid drill id');
    if (!(buffer instanceof ArrayBuffer)) return invalid('not an ArrayBuffer');
    if (buffer.byteLength > MAX_STORED_REPLAY_BYTES) return invalid('replay too large to store');
    if (!decodeForDrill(buffer, drillId)) return invalid('not a valid replay of this drill');
    const generation = this.generation;
    const cleared: StorageResult = {
      ok: false,
      reason: 'failed',
      message: 'the data was cleared while the replay was being saved',
    };
    const db = await this.replayDb();
    if (!db) {
      if (generation !== this.generation) return cleared;
      this.sessionReplays.set(drillId, buffer);
      return { ok: false, reason: 'unavailable', message: 'IndexedDB is unavailable' };
    }
    try {
      await putStoredReplay(db, drillId, buffer);
      this.sessionReplays.delete(drillId);
      return OK;
    } catch (error) {
      // "Clear my data" closed the connection under this save: keep nothing.
      if (generation !== this.generation) return cleared;
      this.sessionReplays.set(drillId, buffer);
      return failed(error);
    }
  }

  // Clear my data -------------------------------------------------------------------------------

  /**
   * Removes everything this module stores (spec 13, "clear my data"): every `localStorage` key
   * under `STORAGE_PREFIX`, of any version, and the whole IndexedDB database, plus the session
   * copies. Afterwards every read gives the defaults.
   */
  async clearMyData(): Promise<StorageResult> {
    this.generation++;
    this.settingsOverride = undefined;
    this.scoreOverrides.clear();
    this.sessionReplays.clear();

    let result: StorageResult = OK;
    try {
      const keys: string[] = [];
      for (let i = 0; i < this.local.length; i++) {
        const key = this.local.key(i);
        if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
      }
      for (const key of keys) this.local.removeItem(key);
    } catch (error) {
      result = failed(error);
    }

    const factory = this.idbFactory;
    if (factory) {
      const opening = this.db;
      this.db = null;
      const db = opening ? await opening : null;
      db?.close();
      try {
        const outcome = await deleteReplayDatabase(factory);
        if (outcome === 'blocked' && result.ok) {
          result = {
            ok: false,
            reason: 'blocked',
            message:
              'the replay database is open in another tab; it is deleted once that tab closes',
          };
        }
      } catch (error) {
        // A browser that cannot open IndexedDB (old private modes) fails the deletion the same
        // way; it never held a replay, so there is nothing to clear.
        if (result.ok && !(await this.replayDatabaseUnusable())) result = failed(error);
      }
    }
    return result;
  }

  /** Whether the replay database cannot be opened here, so it can hold nothing. */
  private async replayDatabaseUnusable(): Promise<boolean> {
    if (this.dbOpened) return false;
    const db = await this.replayDb();
    if (!db) return true;
    // It opens after all: the deletion failure is real. Close this probe connection again.
    this.db = null;
    db.close();
    return false;
  }
}

/** Decodes a stored value as a replay of the given drill, or undefined. Never throws. */
function decodeForDrill(value: unknown, drillId: string): ReplayRecord | undefined {
  if (!(value instanceof ArrayBuffer) || value.byteLength > MAX_STORED_REPLAY_BYTES)
    return undefined;
  const decoded = decodeReplay(value);
  if (!decoded.ok || decoded.record.header.scenarioId !== drillId) return undefined;
  return decoded.record;
}
