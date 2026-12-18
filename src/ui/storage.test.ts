import { describe, expect, it } from 'vitest';
import { appendInput, encodeReplay } from '../coach/replay';
import type { InputRun, ReplayRecord } from '../coach/replay';
import { cloneBindings, DEFAULT_BINDINGS, rebindKey } from '../input/bindings';
import { SCENARIO_FORMAT_VERSION } from '../scenarios/types';
import { REPLAY_DB_NAME, REPLAY_STORE } from './idb';
import {
  AppStorage,
  BEST_SCORE_KEY_PREFIX,
  DEFAULT_AUDIO_VOLUME,
  MAX_STORED_REPLAY_BYTES,
  MemoryKeyValueStore,
  SETTINGS_KEY,
  STORAGE_PREFIX,
  defaultSettings,
  parseSettings,
  probeLocalStorage,
} from './storage';
import type { KeyValueStore, Settings } from './storage';
import { FakeIndexedDb } from './testing/fakeIndexedDb';

/** A `localStorage` stand-in that can run out of quota, like a browser's. */
class FakeLocalStorage extends MemoryKeyValueStore {
  quotaExceeded = false;
  override setItem(key: string, value: string): void {
    if (this.quotaExceeded)
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    super.setItem(key, value);
  }
  keys(): string[] {
    return [...this.items.keys()];
  }
}

function setup(): { local: FakeLocalStorage; idb: FakeIndexedDb; storage: AppStorage } {
  const local = new FakeLocalStorage();
  const idb = new FakeIndexedDb();
  return {
    local,
    idb,
    storage: new AppStorage({ localStorage: local, indexedDB: idb.asFactory() }),
  };
}

/** A small valid run of the given drill, encoded. */
function replayOf(drillId: string, steps = 10): ArrayBuffer {
  const inputs: InputRun[] = [];
  const input = {
    steer: 0.25,
    throttle: 0.5,
    brake: 0,
    handbrake: false,
    aids: { abs: true, tcs: true, esc: true },
  };
  for (let i = 0; i < steps; i++) appendInput(inputs, input);
  const record: ReplayRecord = {
    header: {
      scenarioId: drillId,
      scenarioFormatVersion: SCENARIO_FORMAT_VERSION,
      physicsStep: 0.001,
      start: {
        road: 'r',
        station: 0,
        offset: 0,
        relativeHeading: 0,
        speed: 10,
        gear: 2,
        aids: { abs: true, tcs: true, esc: true },
        driverMayChangeAids: false,
      },
    },
    inputs,
    snapshots: [],
    events: [{ kind: 'skidOnset', time: 0.005 }],
    end: { reason: 'stopped', time: steps * 0.001, step: steps },
  };
  return encodeReplay(record);
}

const custom: Settings = {
  quality: 'high',
  fieldOfViewDeg: { driver: 70, chase: 55 },
  bindings: {
    keyboard: { ...DEFAULT_BINDINGS.keyboard, throttle: ['KeyI'], brake: ['KeyK'] },
    gamepad: { steerAxis: 2, throttleButton: 5, brakeButton: 4 },
  },
  mouseSteering: true,
  audioVolume: 0.3,
  audioMuted: true,
  rumble: false,
  disclaimerAcknowledged: true,
  speedUnit: 'mph',
};

describe('settings', () => {
  it('gives the defaults when nothing is stored', () => {
    const { storage } = setup();
    expect(storage.loadSettings()).toEqual(defaultSettings());
    expect(storage.loadSettings()).toMatchObject({
      quality: 'medium',
      audioVolume: DEFAULT_AUDIO_VOLUME,
      audioMuted: false,
      rumble: true,
      disclaimerAcknowledged: false,
      bindings: DEFAULT_BINDINGS,
    });
  });

  it('keeps remapped bindings and mouse steering across a reload, and resets them (#27)', () => {
    const { local, idb, storage } = setup();
    const remap = rebindKey(DEFAULT_BINDINGS, 'throttle', 1, 'KeyS');
    if (!remap.ok) throw new Error('rebind refused');
    const changed: Settings = {
      ...storage.loadSettings(),
      bindings: remap.bindings,
      mouseSteering: true,
    };
    expect(storage.saveSettings(changed)).toEqual({ ok: true });
    // A reload: a new storage object over the same browser storage.
    const reloaded = new AppStorage({ localStorage: local, indexedDB: idb.asFactory() });
    const read = reloaded.loadSettings();
    expect(read.bindings.keyboard.throttle).toEqual(['ArrowUp', 'KeyS']);
    expect(read.bindings.keyboard.brake).toEqual(['ArrowDown', 'KeyW']);
    expect(read.mouseSteering).toBe(true);
    // Reset to defaults, as the controls screen does: the default bindings, mouse steering off.
    reloaded.saveSettings({
      ...read,
      bindings: cloneBindings(DEFAULT_BINDINGS),
      mouseSteering: false,
    });
    const again = new AppStorage({ localStorage: local, indexedDB: idb.asFactory() });
    expect(again.loadSettings().bindings).toEqual(DEFAULT_BINDINGS);
    expect(again.loadSettings().mouseSteering).toBe(false);
  });

  it('round-trips through localStorage, across sessions', () => {
    const { local, idb, storage } = setup();
    expect(storage.saveSettings(custom)).toEqual({ ok: true });
    expect(local.getItem(SETTINGS_KEY)).not.toBeNull();
    const next = new AppStorage({ localStorage: local, indexedDB: idb.asFactory() });
    expect(next.loadSettings()).toEqual(custom);
  });

  it('returns copies: changing what was loaded does not change what is stored', () => {
    const { storage } = setup();
    const s = storage.loadSettings();
    s.audioVolume = 0;
    expect(storage.loadSettings().audioVolume).toBe(DEFAULT_AUDIO_VOLUME);
  });

  it('ignores corrupt data without throwing', () => {
    for (const text of ['{not json', 'null', '42', '"text"', '[1,2]', '']) {
      const local = new FakeLocalStorage();
      local.setItem(SETTINGS_KEY, text);
      const storage = new AppStorage({ localStorage: local, indexedDB: null });
      expect(storage.loadSettings()).toEqual(defaultSettings());
    }
  });

  it('ignores the settings of another format version', () => {
    const local = new FakeLocalStorage();
    local.setItem(`${STORAGE_PREFIX}v0:settings`, JSON.stringify({ ...custom }));
    local.setItem(`${STORAGE_PREFIX}v2:settings`, JSON.stringify({ ...custom }));
    const storage = new AppStorage({ localStorage: local, indexedDB: null });
    expect(storage.loadSettings()).toEqual(defaultSettings());
  });

  it('falls back field by field: one bad field keeps the others', () => {
    const stored = { ...custom, quality: 'ultra', audioVolume: 3 };
    expect(parseSettings(stored)).toEqual({
      ...custom,
      quality: 'medium',
      audioVolume: DEFAULT_AUDIO_VOLUME,
    });
  });

  it.each([
    ['quality', { quality: 7 }],
    ['volume below 0', { audioVolume: -0.1 }],
    ['volume not finite', { audioVolume: null }],
    ['mute not boolean', { audioMuted: 1 }],
    ['rumble not boolean', { rumble: 'on' }],
    ['disclaimer not boolean', { disclaimerAcknowledged: 'yes' }],
    ['speed unit unknown', { speedUnit: 'knots' }],
    ['field of view out of range', { fieldOfViewDeg: { driver: 500 } }],
    ['field of view not a number', { fieldOfViewDeg: { driver: '60' } }],
    ['field of view camera name', { fieldOfViewDeg: { '<script>': 60 } }],
    ['bindings missing a part', { bindings: { keyboard: DEFAULT_BINDINGS.keyboard } }],
    [
      'binding key not a code',
      {
        bindings: {
          ...custom.bindings,
          keyboard: { ...custom.bindings.keyboard, brake: ['Key K'] },
        },
      },
    ],
    [
      'binding key list empty',
      {
        bindings: {
          ...custom.bindings,
          keyboard: { ...custom.bindings.keyboard, steerLeft: [] },
        },
      },
    ],
    [
      'binding key on two actions',
      {
        bindings: {
          ...custom.bindings,
          keyboard: { ...custom.bindings.keyboard, brake: ['KeyI'] },
        },
      },
    ],
    [
      'binding an app key (R restarts)',
      {
        bindings: {
          ...custom.bindings,
          keyboard: { ...custom.bindings.keyboard, brake: ['KeyR'] },
        },
      },
    ],
    [
      'binding a menu key (Space presses the focused button)',
      {
        bindings: {
          ...custom.bindings,
          keyboard: { ...custom.bindings.keyboard, brake: ['ArrowDown', 'Space'] },
        },
      },
    ],
    [
      'binding a menu key (Enter presses the focused button)',
      {
        bindings: {
          ...custom.bindings,
          keyboard: { ...custom.bindings.keyboard, brake: ['ArrowDown', 'Enter'] },
        },
      },
    ],
    [
      'binding a menu key (the keypad Enter)',
      {
        bindings: {
          ...custom.bindings,
          keyboard: { ...custom.bindings.keyboard, brake: ['ArrowDown', 'NumpadEnter'] },
        },
      },
    ],
    ['mouse steering not boolean', { mouseSteering: 1 }],
    [
      'binding index negative',
      {
        bindings: { ...custom.bindings, gamepad: { ...custom.bindings.gamepad, brakeButton: -1 } },
      },
    ],
    [
      'binding index not integer',
      { bindings: { ...custom.bindings, gamepad: { ...custom.bindings.gamepad, steerAxis: 0.5 } } },
    ],
  ])('rejects a bad field (%s)', (_name, patch) => {
    const parsed = parseSettings({ ...custom, ...patch });
    const field = Object.keys(patch)[0] as keyof Settings;
    expect(parsed[field]).toEqual(defaultSettings()[field]);
  });

  it('refuses to save invalid settings, and keeps the previous ones', () => {
    const { storage } = setup();
    storage.saveSettings(custom);
    const result = storage.saveSettings({ ...custom, audioVolume: Number.NaN });
    expect(result).toMatchObject({ ok: false, reason: 'invalid' });
    expect(storage.loadSettings()).toEqual(custom);
  });

  it('reports a full quota instead of throwing, and keeps the settings for the session', () => {
    const { local, storage } = setup();
    local.quotaExceeded = true;
    const result = storage.saveSettings(custom);
    expect(result).toMatchObject({ ok: false, reason: 'quota' });
    expect(storage.loadSettings()).toEqual(custom);
    expect(local.getItem(SETTINGS_KEY)).toBeNull();
  });
});

describe('best scores', () => {
  it('keeps the best score of each drill, across sessions', () => {
    const { local, storage } = setup();
    expect(storage.getBestScore('abs-stop')).toBeUndefined();
    expect(storage.recordScore('abs-stop', 62)).toEqual({
      best: 62,
      isNewBest: true,
      saved: { ok: true },
    });
    expect(storage.recordScore('abs-stop', 50)).toEqual({
      best: 62,
      isNewBest: false,
      saved: { ok: true },
    });
    expect(storage.recordScore('abs-stop', 80.5)).toMatchObject({ best: 80.5, isNewBest: true });
    storage.recordScore('lift-off', 40);
    const next = new AppStorage({ localStorage: local, indexedDB: null });
    expect(next.getBestScore('abs-stop')).toBe(80.5);
    expect(next.bestScores()).toEqual(
      new Map([
        ['abs-stop', 80.5],
        ['lift-off', 40],
      ]),
    );
  });

  it('ignores corrupt, out-of-range and old-version scores', () => {
    const local = new FakeLocalStorage();
    local.setItem(`${BEST_SCORE_KEY_PREFIX}a`, '"90"');
    local.setItem(`${BEST_SCORE_KEY_PREFIX}b`, '150');
    local.setItem(`${BEST_SCORE_KEY_PREFIX}c`, '-1');
    local.setItem(`${BEST_SCORE_KEY_PREFIX}d`, '{oops');
    local.setItem(`${BEST_SCORE_KEY_PREFIX}bad id!`, '50');
    local.setItem(`${STORAGE_PREFIX}v0:best-score:e`, '50');
    local.setItem(`${BEST_SCORE_KEY_PREFIX}ok`, '75');
    const storage = new AppStorage({ localStorage: local, indexedDB: null });
    for (const id of ['a', 'b', 'c', 'd', 'e', 'bad id!'])
      expect(storage.getBestScore(id)).toBeUndefined();
    expect(storage.bestScores()).toEqual(new Map([['ok', 75]]));
    // A corrupt stored best is replaced by the next valid score.
    expect(storage.recordScore('b', 10)).toMatchObject({ best: 10, isNewBest: true });
  });

  it('refuses invalid scores and drill ids', () => {
    const { storage } = setup();
    for (const score of [Number.NaN, Infinity, -1, 101]) {
      expect(storage.recordScore('abs-stop', score).saved).toMatchObject({ reason: 'invalid' });
    }
    expect(storage.recordScore('../x', 50).saved).toMatchObject({ reason: 'invalid' });
    expect(storage.bestScores().size).toBe(0);
  });

  it('reports a full quota and keeps the best score for the session', () => {
    const { local, storage } = setup();
    local.quotaExceeded = true;
    expect(storage.recordScore('abs-stop', 70).saved).toMatchObject({ ok: false, reason: 'quota' });
    expect(storage.getBestScore('abs-stop')).toBe(70);
    expect(storage.bestScores().get('abs-stop')).toBe(70);
  });
});

describe('two tabs on one store', () => {
  function twoTabs(): { local: FakeLocalStorage; a: AppStorage; b: AppStorage } {
    const local = new FakeLocalStorage();
    return {
      local,
      a: new AppStorage({ localStorage: local, indexedDB: null }),
      b: new AppStorage({ localStorage: local, indexedDB: null }),
    };
  }

  it('never overwrites a higher best score from the other tab with a lower one', () => {
    const { local, a, b } = twoTabs();
    a.recordScore('abs-stop', 50);
    expect(b.recordScore('abs-stop', 80)).toMatchObject({ best: 80, isNewBest: true });
    expect(a.getBestScore('abs-stop')).toBe(80);
    expect(a.recordScore('abs-stop', 60)).toEqual({
      best: 80,
      isNewBest: false,
      saved: { ok: true },
    });
    expect(local.getItem(`${BEST_SCORE_KEY_PREFIX}abs-stop`)).toBe('80');
    expect(a.bestScores()).toEqual(new Map([['abs-stop', 80]]));
  });

  it('sees settings saved by the other tab', () => {
    const { a, b } = twoTabs();
    a.loadSettings();
    b.saveSettings(custom);
    expect(a.loadSettings()).toEqual(custom);
  });

  it('sees "clear my data" from the other tab, and does not write the old data back', async () => {
    const { local, a, b } = twoTabs();
    a.saveSettings(custom);
    a.recordScore('abs-stop', 90);
    expect(b.loadSettings()).toEqual(custom);
    expect(await b.clearMyData()).toEqual({ ok: true });
    expect(a.loadSettings()).toEqual(defaultSettings());
    expect(a.getBestScore('abs-stop')).toBeUndefined();
    expect(a.bestScores().size).toBe(0);
    a.saveSettings({ ...a.loadSettings(), audioVolume: 0.5 });
    expect(b.loadSettings()).toEqual({ ...defaultSettings(), audioVolume: 0.5 });
    expect(local.getItem(`${BEST_SCORE_KEY_PREFIX}abs-stop`)).toBeNull();
  });

  it('drops values kept only for the session when the other tab removes them', () => {
    const { local, a, b } = twoTabs();
    local.quotaExceeded = true;
    a.saveSettings(custom);
    a.recordScore('abs-stop', 70);
    local.quotaExceeded = false;
    expect(a.loadSettings()).toEqual(custom);
    expect(a.getBestScore('abs-stop')).toBe(70);
    // The storage events a browser sends this tab while the other one clears.
    a.handleStorageChange(`${BEST_SCORE_KEY_PREFIX}abs-stop`, null);
    a.handleStorageChange(SETTINGS_KEY, null);
    expect(a.getBestScore('abs-stop')).toBeUndefined();
    expect(a.loadSettings()).toEqual(defaultSettings());
    // A new score from the other tab does not drop a higher session score here.
    local.quotaExceeded = true;
    a.recordScore('lift-off', 90);
    local.quotaExceeded = false;
    b.recordScore('lift-off', 40);
    a.handleStorageChange(`${BEST_SCORE_KEY_PREFIX}lift-off`, '40');
    expect(a.getBestScore('lift-off')).toBe(90);
    a.handleStorageChange(null, null); // localStorage.clear() in the other tab
    expect(a.getBestScore('lift-off')).toBe(40);
  });
});

describe('last replays', () => {
  it('round-trips through IndexedDB, across sessions', async () => {
    const { local, idb, storage } = setup();
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop', 10))).toEqual({
      ok: true,
    });
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop', 12))).toEqual({
      ok: true,
    });
    expect(idb.store(REPLAY_DB_NAME, REPLAY_STORE)?.get('abs-stop')).toBeInstanceOf(ArrayBuffer);
    const next = new AppStorage({ localStorage: local, indexedDB: idb.asFactory() });
    const record = await next.loadLastReplay('abs-stop');
    expect(record?.header.scenarioId).toBe('abs-stop');
    expect(record?.end.step).toBe(12);
    expect(next.status()).toEqual({ settingsAndScores: 'persistent', replays: 'persistent' });
  });

  it('ignores corrupt, foreign and old-version replays without throwing', async () => {
    const { idb, storage } = setup();
    await storage.saveLastReplay('seed', replayOf('seed'));
    const store = idb.store(REPLAY_DB_NAME, REPLAY_STORE);
    if (!store) throw new Error('store missing');
    const oldVersion = replayOf('old');
    new DataView(oldVersion).setUint16(4, 0, true); // format version 0
    const truncated = replayOf('cut').slice(0, 20);
    store.set('old', oldVersion);
    store.set('cut', truncated);
    store.set('junk', new Uint8Array([1, 2, 3]).buffer);
    store.set('text', 'not a buffer');
    store.set('object', { buffer: replayOf('object') });
    store.set('other', replayOf('someone-else'));
    for (const id of ['old', 'cut', 'junk', 'text', 'object', 'other']) {
      expect(await storage.loadLastReplay(id)).toBeUndefined();
    }
    expect(await storage.loadLastReplay('not an id')).toBeUndefined();
  });

  it('refuses to store something it would not read back', async () => {
    const { storage } = setup();
    expect(await storage.saveLastReplay('abs-stop', replayOf('lift-off'))).toMatchObject({
      reason: 'invalid',
    });
    expect(await storage.saveLastReplay('abs-stop', new ArrayBuffer(8))).toMatchObject({
      reason: 'invalid',
    });
    expect(await storage.saveLastReplay('bad id', replayOf('bad id'))).toMatchObject({
      reason: 'invalid',
    });
    const huge = new ArrayBuffer(MAX_STORED_REPLAY_BYTES + 1);
    expect(await storage.saveLastReplay('abs-stop', huge)).toMatchObject({ reason: 'invalid' });
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
  });

  it('reports a full quota and keeps the replay for the session', async () => {
    const { idb, storage } = setup();
    idb.quotaExceeded = true;
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop'))).toMatchObject({
      ok: false,
      reason: 'quota',
    });
    expect((await storage.loadLastReplay('abs-stop'))?.header.scenarioId).toBe('abs-stop');
    expect(idb.store(REPLAY_DB_NAME, REPLAY_STORE)?.has('abs-stop')).toBe(false);
    // Once the browser has room again, the next save persists and replaces the session copy.
    idb.quotaExceeded = false;
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop', 20))).toEqual({
      ok: true,
    });
    expect((await storage.loadLastReplay('abs-stop'))?.end.step).toBe(20);
  });

  it('reopens the database after another tab deleted it', async () => {
    const { local, idb, storage } = setup();
    await storage.saveLastReplay('abs-stop', replayOf('abs-stop'));
    const otherTab = new AppStorage({ localStorage: local, indexedDB: idb.asFactory() });
    expect(await otherTab.clearMyData()).toEqual({ ok: true });
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop'))).toEqual({ ok: true });
  });
});

describe('when storage is unavailable', () => {
  it('detects a blocked or broken localStorage', () => {
    expect(
      probeLocalStorage(() => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      }),
    ).toBeNull();
    const full = new FakeLocalStorage();
    full.quotaExceeded = true;
    expect(probeLocalStorage(() => full)).toBeNull();
    expect(probeLocalStorage(() => undefined)).toBeNull();
    const fine = new FakeLocalStorage();
    expect(probeLocalStorage(() => fine)).toBe(fine);
    expect(fine.length).toBe(0);
  });

  it('runs from memory for the session when neither storage is available', async () => {
    const storage = new AppStorage({ localStorage: null, indexedDB: null });
    expect(storage.status()).toEqual({ settingsAndScores: 'session', replays: 'session' });
    expect(storage.saveSettings(custom)).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(storage.loadSettings()).toEqual(custom);
    expect(storage.recordScore('abs-stop', 55).saved).toMatchObject({ reason: 'unavailable' });
    expect(storage.getBestScore('abs-stop')).toBe(55);
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop'))).toMatchObject({
      reason: 'unavailable',
    });
    expect((await storage.loadLastReplay('abs-stop'))?.header.scenarioId).toBe('abs-stop');
    expect(await storage.clearMyData()).toEqual({ ok: true });
    expect(storage.loadSettings()).toEqual(defaultSettings());
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
  });

  it('falls back to memory when opening is blocked by another tab', async () => {
    const { idb, storage } = setup();
    idb.blockOpen = true;
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
    expect(storage.status().replays).toBe('session');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(idb.connections.size).toBe(0); // the late connection was closed
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop'))).toMatchObject({
      reason: 'unavailable',
    });
    expect((await storage.loadLastReplay('abs-stop'))?.header.scenarioId).toBe('abs-stop');
  });

  it.each([
    ['throws when opened', (idb: FakeIndexedDb) => (idb.throwOnOpen = true)],
    ['fails to open', (idb: FakeIndexedDb) => (idb.failOpen = true)],
  ])('falls back to memory when IndexedDB %s', async (_name, breakIt) => {
    const { idb, storage } = setup();
    breakIt(idb);
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
    expect(storage.status().replays).toBe('session');
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop'))).toMatchObject({
      reason: 'unavailable',
    });
    expect((await storage.loadLastReplay('abs-stop'))?.header.scenarioId).toBe('abs-stop');
  });
});

describe('clear my data', () => {
  async function filled(): Promise<ReturnType<typeof setup>> {
    const s = setup();
    s.storage.saveSettings(custom);
    s.storage.recordScore('abs-stop', 90);
    s.storage.recordScore('lift-off', 30);
    await s.storage.saveLastReplay('abs-stop', replayOf('abs-stop'));
    s.local.setItem(`${STORAGE_PREFIX}v0:settings`, '{}');
    s.local.setItem('another-app:key', 'kept');
    return s;
  }

  it('removes everything this module stores, of every version', async () => {
    const { local, idb, storage } = await filled();
    expect(await storage.clearMyData()).toEqual({ ok: true });
    expect(local.keys()).toEqual(['another-app:key']);
    expect(idb.databases.has(REPLAY_DB_NAME)).toBe(false);
    expect(storage.loadSettings()).toEqual(defaultSettings());
    expect(storage.getBestScore('abs-stop')).toBeUndefined();
    expect(storage.bestScores().size).toBe(0);
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
    // A fresh session sees nothing either.
    const next = new AppStorage({ localStorage: local, indexedDB: idb.asFactory() });
    expect(next.loadSettings()).toEqual(defaultSettings());
    expect(next.bestScores().size).toBe(0);
    expect(await next.loadLastReplay('abs-stop')).toBeUndefined();
  });

  it('removes the session copies kept after a failed write', async () => {
    const { local, idb, storage } = setup();
    local.quotaExceeded = true;
    idb.quotaExceeded = true;
    storage.saveSettings(custom);
    storage.recordScore('abs-stop', 90);
    await storage.saveLastReplay('abs-stop', replayOf('abs-stop'));
    await storage.clearMyData();
    expect(storage.loadSettings()).toEqual(defaultSettings());
    expect(storage.getBestScore('abs-stop')).toBeUndefined();
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
  });

  it('closes the connections of other tabs so the database is deleted', async () => {
    const { local, idb, storage } = await filled();
    const otherTab = new AppStorage({ localStorage: local, indexedDB: idb.asFactory() });
    expect(await otherTab.loadLastReplay('abs-stop')).toBeDefined();
    expect(await storage.clearMyData()).toEqual({ ok: true });
    expect(idb.databases.has(REPLAY_DB_NAME)).toBe(false);
  });

  it('reports a deletion blocked by a tab that keeps the database open', async () => {
    const { idb, storage } = await filled();
    idb.ignoreVersionChange = true;
    const stuck = new AppStorage({
      localStorage: new FakeLocalStorage(),
      indexedDB: idb.asFactory(),
    });
    await stuck.loadLastReplay('abs-stop');
    expect(await storage.clearMyData()).toMatchObject({ ok: false, reason: 'blocked' });
    expect(storage.loadSettings()).toEqual(defaultSettings());
  });

  it('does not keep a replay whose save was in flight', async () => {
    const { idb, storage } = setup();
    await storage.loadLastReplay('abs-stop'); // the database is open
    idb.quotaExceeded = true;
    const saving = storage.saveLastReplay('abs-stop', replayOf('abs-stop'));
    const clearing = storage.clearMyData();
    expect(await saving).toMatchObject({ ok: false, reason: 'failed' });
    expect(await clearing).toEqual({ ok: true });
    idb.quotaExceeded = false;
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
  });

  it('reports success in a private window where IndexedDB never opens', async () => {
    const { idb, storage } = setup();
    idb.failOpen = true;
    idb.failDelete = true;
    expect(await storage.clearMyData()).toEqual({ ok: true });
    await storage.saveLastReplay('abs-stop', replayOf('abs-stop'));
    expect(await storage.clearMyData()).toEqual({ ok: true });
    expect(await storage.loadLastReplay('abs-stop')).toBeUndefined();
  });

  it('reports a failed deletion when the database does open', async () => {
    const { idb, storage } = setup();
    idb.failDelete = true;
    expect(await storage.clearMyData()).toMatchObject({ ok: false, reason: 'failed' });
    expect(idb.connections.size).toBe(0);
    idb.failDelete = false;
    expect(await storage.saveLastReplay('abs-stop', replayOf('abs-stop'))).toEqual({ ok: true });
  });

  it('works before anything was opened', async () => {
    const { storage } = setup();
    expect(await storage.clearMyData()).toEqual({ ok: true });
  });
});

describe('KeyValueStore', () => {
  it('is satisfied by the memory store', () => {
    const store: KeyValueStore = new MemoryKeyValueStore();
    store.setItem('a', '1');
    expect([store.length, store.key(0), store.getItem('a'), store.key(5)]).toEqual([
      1,
      'a',
      '1',
      null,
    ]);
    store.removeItem('a');
    expect(store.getItem('a')).toBeNull();
  });
});
