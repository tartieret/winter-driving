import { describe, expect, it } from 'vitest';
import {
  AID_LIGHT_HOLD_S,
  AidLight,
  formatGear,
  formatSpeed,
  GRIP_HIGH,
  GRIP_LIMIT,
  gripBar,
  LowFrameRateMonitor,
  pedalPct,
  steerBar,
  steeringWheel,
  steerMarkPct,
  travelAngle,
} from './hudModel';

describe('HUD readouts', () => {
  it('shows the speed in whole km/h or mph, never negative', () => {
    expect(formatSpeed(0, 'kmh')).toBe('0');
    expect(formatSpeed(10, 'kmh')).toBe('36');
    expect(formatSpeed(27.78, 'kmh')).toBe('100');
    expect(formatSpeed(-1, 'kmh')).toBe('0');
    // 26.8224 m/s = 60 mph exactly.
    expect(formatSpeed(26.8224, 'mph')).toBe('60');
    expect(formatSpeed(27.78, 'mph')).toBe('62');
  });

  it('names neutral and reverse', () => {
    expect(formatGear(0)).toBe('N');
    expect(formatGear(-1)).toBe('R');
    expect(formatGear(3)).toBe('3');
  });

  it('grows the steering bar from the centre, to the left for a left steer (+)', () => {
    expect(steerBar(0)).toEqual({ leftPct: 50, widthPct: 0 });
    expect(steerBar(1)).toEqual({ leftPct: 0, widthPct: 50 });
    expect(steerBar(-0.5)).toEqual({ leftPct: 50, widthPct: 25 });
    expect(steerBar(-3)).toEqual({ leftPct: 50, widthPct: 50 });
    expect(steerBar(Number.NaN)).toEqual({ leftPct: 50, widthPct: 0 });
    expect(steerMarkPct(1)).toBe(0);
    expect(steerMarkPct(-1)).toBe(100);
    expect(steerMarkPct(0)).toBe(50);
  });

  it('clamps pedal bars to 0..100 %', () => {
    expect(pedalPct(0.25)).toBe(25);
    expect(pedalPct(2)).toBe(100);
    expect(pedalPct(-1)).toBe(0);
    expect(pedalPct(Number.NaN)).toBe(0);
  });

  it('turns the steering wheel anticlockwise on screen for a left turn (+)', () => {
    const left = steeringWheel(Math.PI / 2);
    expect(left.rotateDeg).toBeCloseTo(-90);
    expect(left.text).toBe('Wheel 90° left');
    const right = steeringWheel(-Math.PI);
    expect(right.rotateDeg).toBeCloseTo(180);
    expect(right.text).toBe('Wheel 180° right');
    expect(steeringWheel(0.001).text).toBe('Wheel centred');
  });
});

describe('grip meter: friction use to bar', () => {
  it('makes the bar length the share of friction in use', () => {
    expect(gripBar(0).pct).toBe(0);
    expect(gripBar(0.3).pct).toBeCloseTo(30);
    expect(gripBar(0.5).pct).toBeCloseTo(50);
    expect(gripBar(1).pct).toBe(100);
  });

  it('is monotonic: more friction use never gives a shorter bar', () => {
    let last = -1;
    for (let u = 0; u <= 1.0001; u += 0.01) {
      const { pct } = gripBar(u);
      expect(pct).toBeGreaterThanOrEqual(last);
      last = pct;
    }
  });

  it('clamps out-of-range and non-finite values (wheel off the ground reads empty)', () => {
    expect(gripBar(-0.2)).toEqual({ pct: 0, level: 'low' });
    expect(gripBar(1.3)).toEqual({ pct: 100, level: 'limit' });
    expect(gripBar(Number.NaN)).toEqual({ pct: 0, level: 'low' });
    expect(gripBar(Number.POSITIVE_INFINITY)).toEqual({ pct: 0, level: 'low' });
  });

  it('colours the bar by level, the length still carrying the value', () => {
    expect(gripBar(GRIP_HIGH - 0.01).level).toBe('low');
    expect(gripBar(GRIP_HIGH).level).toBe('high');
    expect(gripBar(GRIP_LIMIT - 0.01).level).toBe('high');
    expect(gripBar(GRIP_LIMIT).level).toBe('limit');
  });
});

describe('heading against travel', () => {
  it('reads the direction of travel relative to the heading, + left', () => {
    expect(travelAngle({ x: 10, y: 0, z: 0 })).toBe(0);
    expect(travelAngle({ x: 10, y: 10, z: 0 })).toBeCloseTo(Math.PI / 4);
    expect(travelAngle({ x: 10, y: -10, z: 0 })).toBeCloseTo(-Math.PI / 4);
  });

  it('covers a full spin: sliding backwards reads ±π', () => {
    expect(Math.abs(travelAngle({ x: -10, y: 0, z: 0 }) ?? 0)).toBeCloseTo(Math.PI);
  });

  it('shows nothing at walking pace or with a non-finite velocity', () => {
    expect(travelAngle({ x: 0.5, y: 0.5, z: 5 })).toBeNull();
    expect(travelAngle({ x: Number.NaN, y: 0, z: 0 })).toBeNull();
  });
});

describe('aid lights', () => {
  it('stays on for the hold after the aid stops acting, then goes off', () => {
    const light = new AidLight();
    expect(light.update(false, 0)).toBe(false);
    expect(light.update(true, 1)).toBe(true);
    expect(light.update(false, 1 + AID_LIGHT_HOLD_S / 2)).toBe(true);
    expect(light.update(false, 1 + AID_LIGHT_HOLD_S + 0.01)).toBe(false);
  });

  it('forgets the old run when the time goes back (restart)', () => {
    const light = new AidLight();
    light.update(true, 5);
    expect(light.update(false, 0)).toBe(false);
  });
});

/** Feeds `seconds` of frames at `fps`; returns the warning after each frame. */
function run(monitor: LowFrameRateMonitor, fps: number, seconds: number): boolean[] {
  const out: boolean[] = [];
  const n = Math.round(fps * seconds);
  for (let i = 0; i < n; i += 1) out.push(monitor.frame(1 / fps));
  return out;
}

describe('low frame rate warning (spec 10: under 30 fps for 5 s)', () => {
  it('never shows at 60 fps, nor at exactly 30 fps', () => {
    const m = new LowFrameRateMonitor();
    expect(run(m, 60, 20).some(Boolean)).toBe(false);
    expect(run(m, 30, 20).some(Boolean)).toBe(false);
  });

  it('shows after 5 s under 30 fps, not before', () => {
    const m = new LowFrameRateMonitor();
    run(m, 60, 2);
    expect(run(m, 20, 4.4).some(Boolean)).toBe(false);
    expect(run(m, 20, 1.2).at(-1)).toBe(true);
  });

  it('starts counting again when the rate recovers in between', () => {
    const m = new LowFrameRateMonitor();
    run(m, 20, 4);
    run(m, 60, 1);
    expect(run(m, 20, 4).some(Boolean)).toBe(false);
    expect(run(m, 20, 1.6).at(-1)).toBe(true);
  });

  it('is not fooled by single long frames at 60 fps', () => {
    const m = new LowFrameRateMonitor();
    for (let i = 0; i < 600; i += 1) expect(m.frame(i % 30 === 0 ? 0.1 : 1 / 60)).toBe(false);
  });

  it('goes after 2 s at 30 fps or more, and keeps showing in between', () => {
    const m = new LowFrameRateMonitor();
    run(m, 20, 6);
    expect(m.warning).toBe(true);
    expect(run(m, 60, 1.4).every(Boolean)).toBe(true);
    expect(run(m, 60, 1).at(-1)).toBe(false);
  });

  it('treats a gap (hidden tab) as a restart, not as a slow frame', () => {
    const m = new LowFrameRateMonitor();
    run(m, 20, 4);
    m.frame(3);
    expect(run(m, 20, 4.4).some(Boolean)).toBe(false);
  });

  it('reset hides the warning and forgets the slow time', () => {
    const m = new LowFrameRateMonitor();
    run(m, 20, 6);
    expect(m.warning).toBe(true);
    m.reset();
    expect(m.warning).toBe(false);
    expect(run(m, 20, 4.4).some(Boolean)).toBe(false);
  });

  it('ignores zero, negative and non-finite intervals', () => {
    const m = new LowFrameRateMonitor();
    expect(m.frame(0)).toBe(false);
    expect(m.frame(-1)).toBe(false);
    expect(m.frame(Number.NaN)).toBe(false);
  });
});
