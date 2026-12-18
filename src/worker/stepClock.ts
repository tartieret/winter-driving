/**
 * The worker's real-time scheduler (docs/spec.md, sections 2 and 5): how many fixed 1 ms physics
 * steps to run now, given the wall-clock time that has passed.
 *
 * - Every call to `advance` adds the wall time since the last call to the time owed to the
 *   simulation, and returns as many whole steps as that time holds. The fraction of a step left
 *   over carries to the next call, so over any stretch of time the step count matches the
 *   elapsed time to within one step, whatever the timer's rhythm.
 * - Catch-up is capped at `MAX_CATCH_UP_MS`: when more time is owed (the worker was stalled, or
 *   the machine cannot keep up), the excess is dropped. The simulation then runs slower than the
 *   clock; it never skips a step or takes a longer one (Product Rule 4).
 * - "Behind" means time was dropped at a call. After `SLOW_AFTER_MS` of being behind at every
 *   call, the `slow` flag goes up (the HUD's "running slow" warning); it comes down after the same
 *   time without being behind, so it does not flicker at the edge.
 *
 * The time source is the caller's: `performance.now()` in the worker, a fake clock in the tests.
 * The physics itself never reads a clock (spec 3).
 */

import { VEHICLE_STEP } from '../physics/vehicle';

/** One physics step, ms. */
export const STEP_MS = VEHICLE_STEP * 1000;

/** Most simulation time one call may catch up, ms (spec 2: 100 ms). */
export const MAX_CATCH_UP_MS = 100;

/** Time behind (or caught up) before the `slow` flag changes, ms (spec 2: one second). */
export const SLOW_AFTER_MS = 1000;

export class StepClock {
  /** Wall time of the last call, ms, or null while stopped. */
  private last: number | null = null;
  /** Wall time owed to the simulation and not yet stepped, ms, 0..MAX_CATCH_UP_MS. */
  private owedMs = 0;
  private behindSince: number | null = null;
  private caughtUpSince: number | null = null;
  /** Wall time dropped since the last `reset`, ms. */
  private droppedTotalMs = 0;
  private slowFlag = false;

  /** Whether the simulation has been running slower than the clock (see the module doc). */
  get slow(): boolean {
    return this.slowFlag;
  }

  /** Whether the clock is running (between `start` and `stop`). */
  get running(): boolean {
    return this.last !== null;
  }

  /** Wall time dropped by the catch-up cap since the last `reset`, ms. */
  get droppedMs(): number {
    return this.droppedTotalMs;
  }

  /** Starts (or restarts after `stop`) counting wall time from `now`, ms. Nothing is owed yet. */
  start(now: number): void {
    this.last = now;
    this.owedMs = 0;
    this.behindSince = null;
    this.caughtUpSince = null;
  }

  /** Stops counting (pause): the time until the next `start` is not owed. Keeps the slow flag. */
  stop(): void {
    this.last = null;
    this.owedMs = 0;
  }

  /** Back to the initial state: stopped, nothing owed, not slow. */
  reset(): void {
    this.stop();
    this.behindSince = null;
    this.caughtUpSince = null;
    this.droppedTotalMs = 0;
    this.slowFlag = false;
  }

  /**
   * The number of steps to run now, at wall time `now`, ms. 0 while stopped. At most
   * `MAX_CATCH_UP_MS / STEP_MS` steps.
   */
  advance(now: number): number {
    if (this.last === null) return 0;
    // A clock that goes backwards (it should not) owes nothing.
    const elapsed = Math.max(0, now - this.last);
    this.last = now;
    this.owedMs += elapsed;
    const behind = this.owedMs > MAX_CATCH_UP_MS;
    if (behind) {
      this.droppedTotalMs += this.owedMs - MAX_CATCH_UP_MS;
      this.owedMs = MAX_CATCH_UP_MS;
    }
    this.updateSlow(behind, now);
    const steps = Math.floor(this.owedMs / STEP_MS);
    this.owedMs -= steps * STEP_MS;
    return steps;
  }

  private updateSlow(behind: boolean, now: number): void {
    if (behind) {
      this.caughtUpSince = null;
      this.behindSince ??= now;
      if (!this.slowFlag && now - this.behindSince >= SLOW_AFTER_MS) this.slowFlag = true;
    } else {
      this.behindSince = null;
      if (this.slowFlag) {
        this.caughtUpSince ??= now;
        if (now - this.caughtUpSince >= SLOW_AFTER_MS) {
          this.slowFlag = false;
          this.caughtUpSince = null;
        }
      }
    }
  }
}
