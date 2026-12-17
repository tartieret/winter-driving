import { describe, expect, it } from 'vitest';
import { MAX_CATCH_UP_MS, SLOW_AFTER_MS, STEP_MS, StepClock } from './stepClock';

/** A fixed, irregular rhythm of timer intervals, ms (4 ms timers with jitter and a few stalls). */
const RHYTHM = [4, 4.3, 3.9, 5.1, 4, 16.7, 4.2, 3.6, 4, 33.4, 4.1, 0.2, 7.9];

describe('StepClock', () => {
  it('uses a 1 ms step', () => {
    expect(STEP_MS).toBe(1);
  });

  it('runs nothing until started', () => {
    const clock = new StepClock();
    expect(clock.advance(1000)).toBe(0);
    expect(clock.running).toBe(false);
  });

  it('runs 1000 steps per second of wall time over 10 s, whatever the timer rhythm', () => {
    const clock = new StepClock();
    let now = 12_345.678;
    clock.start(now);
    const end = now + 10_000;
    let steps = 0;
    let i = 0;
    while (now < end) {
      now = Math.min(end, now + (RHYTHM[i++ % RHYTHM.length] as number));
      steps += clock.advance(now);
    }
    // Every whole millisecond is stepped; the last fraction of a step waits for the next call.
    expect(steps).toBeGreaterThanOrEqual(9999);
    expect(steps).toBeLessThanOrEqual(10_000);
    expect(Math.abs(steps / 10 - 1000) / 1000).toBeLessThan(0.01);
    expect(clock.slow).toBe(false);
    expect(clock.droppedMs).toBe(0);
  });

  it('caps the catch-up at 100 ms and drops the rest instead of skipping steps', () => {
    const clock = new StepClock();
    clock.start(0);
    expect(clock.advance(500)).toBe(MAX_CATCH_UP_MS / STEP_MS);
    expect(clock.droppedMs).toBe(400);
    // The dropped time is gone: the next call owes only the time since.
    expect(clock.advance(504)).toBe(4);
  });

  it('slows down on a machine too slow for real time and raises the flag after 1 s behind', () => {
    // Each step costs 1.5 ms of wall time: the machine manages two thirds of real time.
    const clock = new StepClock();
    let now = 0;
    clock.start(now);
    let steps = 0;
    let slowAt: number | null = null;
    let firstDrop: number | null = null;
    while (now < 20_000) {
      now += 4;
      const n = clock.advance(now);
      if (firstDrop === null && clock.droppedMs > 0) firstDrop = now;
      if (slowAt === null && clock.slow) slowAt = now;
      steps += n;
      now += n * 1.5;
      expect(n).toBeLessThanOrEqual(100);
    }
    // The simulation runs at the machine's pace, 100 steps per 4 + 150 ms once behind: never a
    // skipped step, never a longer one.
    expect(steps / now).toBeCloseTo(100 / 154, 2);
    expect(firstDrop).not.toBeNull();
    expect(slowAt).not.toBeNull();
    expect((slowAt as number) - (firstDrop as number)).toBeGreaterThanOrEqual(SLOW_AFTER_MS);
    expect((slowAt as number) - (firstDrop as number)).toBeLessThan(SLOW_AFTER_MS + 200);
  });

  it('lowers the flag after 1 s caught up, and does not raise it for a short stall', () => {
    const clock = new StepClock();
    let now = 0;
    clock.start(now);
    // A single 500 ms stall: time dropped once, not slow.
    now += 500;
    clock.advance(now);
    for (let i = 0; i < 400; i++) clock.advance((now += 4));
    expect(clock.slow).toBe(false);
    // Stalls of 200 ms for 1.2 s: slow.
    for (let i = 0; i < 7; i++) clock.advance((now += 200));
    expect(clock.slow).toBe(true);
    // Caught up for just under a second: still slow; past it: not.
    const caughtUp = now + 4;
    while (now + 4 - caughtUp < SLOW_AFTER_MS) clock.advance((now += 4));
    expect(clock.slow).toBe(true);
    clock.advance(now + 4);
    expect(clock.slow).toBe(false);
  });

  it('owes nothing for the time between stop and start (pause)', () => {
    const clock = new StepClock();
    clock.start(0);
    expect(clock.advance(10)).toBe(10);
    clock.stop();
    expect(clock.advance(5000)).toBe(0);
    clock.start(5000);
    expect(clock.advance(5004)).toBe(4);
    expect(clock.droppedMs).toBe(0);
  });

  it('owes nothing when the clock goes backwards', () => {
    const clock = new StepClock();
    clock.start(100);
    expect(clock.advance(50)).toBe(0);
    expect(clock.advance(53)).toBe(3);
  });
});
