/**
 * The input layer's main-thread side (docs/spec.md, sections 2 and 7; Product Rule 4; owner
 * review R45): samples the driver's devices independently of the display's frame rate and posts
 * them raw to the physics worker as `deviceInput` messages. The worker smooths them per physics
 * step (`InputSmoother`, ./smoother.ts).
 *
 * - Keyboard: every change of the held driving keys is posted at once, stamped with the key
 *   event's own time (`KeyboardEvent.timeStamp`, on the `performance.now()` clock), so a key
 *   press keeps its time even when its dispatch waited for a frame.
 * - Gamepad and mouse: polled on a main-thread timer every `DEVICE_SAMPLE_INTERVAL_MS` (the
 *   Gamepad API has no events for axis changes and is not available in workers), each sample
 *   posted in the callback that takes it, stamped with the time it was taken.
 *
 * Nothing is posted while stopped (menus, paused, after a run): the input layer never acts on the
 * car outside a run (Product Rule 2). `start` posts the full device state at once, so the worker
 * starts every run, and every resume, from the devices as they are.
 */

import type { AidSwitches } from '../physics/types';
import type { DeviceInputMessage, DeviceSample } from '../worker/protocol';
import { PROTOCOL_VERSION } from '../worker/protocol';
import type { InputBindings } from './bindings';
import type { GetGamepads } from './gamepad';
import { readGamepad } from './gamepad';
import type { KeyboardFrame, MouseFrame } from './mapping';

/** Interval of the gamepad and mouse sampling timer, ms (owner review R45). */
export const DEVICE_SAMPLE_INTERVAL_MS = 4;

/** Whether the page is visible and has the focus, or always true without a document. */
export function browserPageActive(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState === 'visible' && document.hasFocus();
}

/** The keyboard as the sampler reads it (a `KeyboardTracker`). */
export interface SampledKeyboard {
  /** The bound actions held now. */
  frame(): KeyboardFrame;
  /**
   * Calls `listener` after every change of the held keys, with the event's time when an event
   * caused it (ms, `performance.now()` clock). Null removes it.
   */
  setChangeListener(listener: ((eventTimeMs: number | undefined) => void) | null): void;
}

/** The timer the sampler uses (`window`'s in the app, a fake one in tests). */
export interface IntervalTimer {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface InputSamplerDeps {
  keyboard: SampledKeyboard;
  /** `navigator.getGamepads`, or a stand-in. */
  getGamepads: GetGamepads;
  /** The mouse pointer (a `MouseTracker`'s `frame`), null while mouse steering is off. */
  mouse?: () => MouseFrame | null;
  /**
   * Whether the page is visible and focused (default `browserPageActive`). While it is not, the
   * worker holds the gamepad at neutral and the mouse does not steer.
   */
  pageActive?: () => boolean;
  bindings: InputBindings;
  /** The aid switches the inputs carry (the drill's: spec 4.5). */
  aids: AidSwitches;
  /** Posts a message to the worker. */
  post: (message: DeviceInputMessage) => void;
  /** The main thread's clock, ms (default `performance.now`). */
  now?: () => number;
  /** Default: the global `setInterval` and `clearInterval`. */
  timer?: IntervalTimer;
}

const GLOBAL_TIMER: IntervalTimer = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export class InputSampler {
  private handle: unknown = null;

  constructor(private readonly deps: InputSamplerDeps) {}

  /** Whether the sampler runs (between `start` and `stop`). */
  get running(): boolean {
    return this.handle !== null;
  }

  /** Replaces the bindings (remapping). */
  setBindings(bindings: InputBindings): void {
    this.deps.bindings = bindings;
  }

  /** Replaces the aid switches (a new drill). */
  setAids(aids: AidSwitches): void {
    this.deps.aids = { ...aids };
  }

  /** The aid switches the inputs carry. */
  get aids(): AidSwitches {
    return { ...this.deps.aids };
  }

  /**
   * Posts the whole device state now, then the gamepad and mouse every
   * `DEVICE_SAMPLE_INTERVAL_MS` and each key change as it happens. Does nothing more if running.
   */
  start(): void {
    if (this.handle !== null) return;
    const timer = this.deps.timer ?? GLOBAL_TIMER;
    this.deps.keyboard.setChangeListener(this.onKeys);
    this.handle = timer.setInterval(this.onTimer, DEVICE_SAMPLE_INTERVAL_MS);
    this.post(this.now(), this.deps.keyboard.frame(), this.sampleDevices());
  }

  /** Stops posting (menus, pause, end of a run). */
  stop(): void {
    if (this.handle === null) return;
    (this.deps.timer ?? GLOBAL_TIMER).clearInterval(this.handle);
    this.handle = null;
    this.deps.keyboard.setChangeListener(null);
  }

  private readonly onKeys = (eventTimeMs: number | undefined): void => {
    // An event's time is when the key moved; never later than now (a clock quirk), never negative.
    const now = this.now();
    const at =
      eventTimeMs !== undefined && Number.isFinite(eventTimeMs) && eventTimeMs >= 0
        ? Math.min(eventTimeMs, now)
        : now;
    this.post(at, this.deps.keyboard.frame(), undefined);
  };

  private readonly onTimer = (): void => {
    this.post(this.now(), undefined, this.sampleDevices());
  };

  private sampleDevices(): DeviceSample {
    return {
      gamepad: readGamepad(this.deps.getGamepads, this.deps.bindings.gamepad),
      mouse: this.deps.mouse?.() ?? null,
      pageActive: (this.deps.pageActive ?? browserPageActive)(),
    };
  }

  private now(): number {
    return (this.deps.now ?? (() => performance.now()))();
  }

  private post(
    sampledAtMs: number,
    keys: KeyboardFrame | undefined,
    devices: DeviceSample | undefined,
  ): void {
    const message: DeviceInputMessage = {
      v: PROTOCOL_VERSION,
      type: 'deviceInput',
      sampledAtMs,
      aids: { ...this.deps.aids },
    };
    if (keys !== undefined) message.keys = keys;
    if (devices !== undefined) message.devices = devices;
    this.deps.post(message);
  }
}
