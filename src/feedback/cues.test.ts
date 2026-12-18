import { describe, expect, it } from 'vitest';
import type { AbsPhase, PerWheel, VehicleState } from '../physics/types';
import { createVehicleState } from '../physics/vehicle';
import {
  ABS_BUZZ_LEVEL,
  absBuzzLevel,
  absClicks,
  absRegulatedWheels,
  ENGINE_LEVEL_CLOSED,
  ENGINE_MAX_RPM,
  engineCue,
  RUMBLE_ABS_RELEASE_STRONG,
  RUMBLE_ABS_STRONG,
  RUMBLE_SPIN_WEAK,
  rumbleCue,
  SCRUB_FULL_SPEED,
  SCRUB_TONES,
  scrubCue,
} from './cues';

/** A car at `speed` m/s on `surface`, all four tires on the ground and gripping. */
function car(speed = 20, surface: 'dryAsphalt' | 'packedSnow' = 'packedSnow'): VehicleState {
  const state = createVehicleState();
  state.speed = speed;
  for (const wheel of state.wheels) {
    wheel.inContact = true;
    wheel.surface = surface;
    wheel.frictionUse = 0.2;
    wheel.slipRatio = 0;
    wheel.slipAngle = 0;
  }
  return state;
}

const OFF: PerWheel<AbsPhase> = ['off', 'off', 'off', 'off'];

describe('engine note', () => {
  it('is the firing frequency of a four-cylinder four-stroke engine', () => {
    // 2 firings per turn: 800 rpm idle is 26.7 Hz, 3000 rpm is 100 Hz.
    expect(engineCue(800, 0).frequencyHz).toBeCloseTo(26.667, 2);
    expect(engineCue(3000, 0).frequencyHz).toBeCloseTo(100, 6);
  });

  it('rises with rpm, and gets louder with the throttle', () => {
    expect(engineCue(4000, 0).frequencyHz).toBeGreaterThan(engineCue(2000, 0).frequencyHz);
    expect(engineCue(2000, 1).level).toBeGreaterThan(engineCue(2000, 0).level);
    expect(engineCue(800, 0).level).toBeGreaterThanOrEqual(ENGINE_LEVEL_CLOSED);
  });

  it('stops rising above the top of the range and stays within 0..1', () => {
    const top = engineCue(ENGINE_MAX_RPM, 1);
    expect(engineCue(20000, 1)).toEqual(top);
    expect(top.level).toBeLessThanOrEqual(1);
  });

  it('is silent for a stopped engine or a bad value', () => {
    expect(engineCue(0, 1)).toEqual({ frequencyHz: 0, level: 0 });
    expect(engineCue(Number.NaN, 1)).toEqual({ frequencyHz: 0, level: 0 });
    expect(engineCue(-500, 1).level).toBe(0);
  });
});

describe('tire scrub', () => {
  it('is silent with grip in reserve', () => {
    expect(scrubCue(car()).level).toBe(0);
  });

  it('grows with friction use toward the limit', () => {
    const levels = [0.5, 0.7, 0.85, 1].map((use) => {
      const state = car();
      state.wheels[0].frictionUse = use;
      state.wheels[1].frictionUse = use;
      return scrubCue(state).level;
    });
    expect(levels[0]).toBe(0);
    for (let i = 1; i < levels.length; i++)
      expect(levels[i]).toBeGreaterThan(levels[i - 1] as number);
    // Two tires at the limit: full level.
    expect(levels[3]).toBe(1);
  });

  it('is full for a locked tire past its friction peak, whose friction use falls again', () => {
    const state = car(15, 'dryAsphalt');
    for (const wheel of state.wheels) {
      wheel.slipRatio = -1;
      wheel.frictionUse = 0.9;
    }
    expect(scrubCue(state).level).toBe(1);
  });

  it('fades to silence at standstill', () => {
    const at = (speed: number): number => {
      // Two tires at the limit: full level once the car moves at speed.
      const state = car(speed);
      state.wheels[0].frictionUse = 1;
      state.wheels[1].frictionUse = 1;
      return scrubCue(state).level;
    };
    expect(at(0)).toBe(0);
    expect(at(SCRUB_FULL_SPEED / 2)).toBeCloseTo(0.5, 9);
    expect(at(1)).toBeLessThan(at(3));
    expect(at(SCRUB_FULL_SPEED)).toBe(1);
  });

  it('ignores a tire off the ground', () => {
    const state = car();
    state.wheels[2].inContact = false;
    state.wheels[2].frictionUse = 1;
    expect(scrubCue(state).level).toBe(0);
  });

  it('takes the tone of the loudest tire surface: squeal on asphalt, hiss on snow', () => {
    const state = car(20, 'packedSnow');
    state.wheels[1].surface = 'dryAsphalt';
    state.wheels[1].frictionUse = 1;
    state.wheels[0].frictionUse = 0.7;
    expect(scrubCue(state).tone).toBe(SCRUB_TONES.dryAsphalt);
    state.wheels[0].frictionUse = 1;
    state.wheels[1].frictionUse = 0.7;
    expect(scrubCue(state).tone).toBe(SCRUB_TONES.packedSnow);
    expect(SCRUB_TONES.dryAsphalt.frequencyHz).toBeGreaterThan(SCRUB_TONES.packedSnow.frequencyHz);
  });
});

describe('ABS chatter', () => {
  it('buzzes only while a wheel is regulated, louder with more wheels', () => {
    expect(absRegulatedWheels(OFF)).toBe(0);
    expect(absBuzzLevel(OFF)).toBe(0);
    const one = absBuzzLevel(['release', 'off', 'off', 'off']);
    const four = absBuzzLevel(['release', 'hold', 'build', 'release']);
    expect(one).toBeGreaterThan(0);
    expect(four).toBeGreaterThan(one);
    expect(four).toBe(ABS_BUZZ_LEVEL);
  });

  it('clicks once per wheel that changes to a regulating phase', () => {
    expect(absClicks(OFF, OFF)).toBe(0);
    expect(absClicks(null, ['release', 'release', 'off', 'off'])).toBe(2);
    expect(absClicks(['release', 'hold', 'off', 'off'], ['hold', 'hold', 'build', 'off'])).toBe(2);
    // Leaving regulation does not click.
    expect(absClicks(['release', 'hold', 'build', 'release'], OFF)).toBe(0);
    // A steady phase does not click again.
    expect(absClicks(['hold', 'hold', 'hold', 'hold'], ['hold', 'hold', 'hold', 'hold'])).toBe(0);
  });
});

describe('rumble', () => {
  it('is still when nothing happens', () => {
    expect(rumbleCue(car())).toEqual({ strong: 0, weak: 0 });
  });

  it('runs the strong motor while the ABS regulates, harder on a pressure release', () => {
    const state = car();
    state.aids.abs.phase = ['hold', 'build', 'off', 'off'];
    expect(rumbleCue(state).strong).toBe(RUMBLE_ABS_STRONG);
    state.aids.abs.phase = ['release', 'build', 'off', 'off'];
    expect(rumbleCue(state).strong).toBe(RUMBLE_ABS_RELEASE_STRONG);
  });

  it('runs the weak motor with the wheelspin of a driven wheel', () => {
    const at = (slipRatio: number, driveTorque = 200): number => {
      const state = car();
      state.wheels[0].slipRatio = slipRatio;
      state.wheels[0].driveTorque = driveTorque;
      return rumbleCue(state).weak;
    };
    expect(at(0.05)).toBe(0);
    expect(at(0.2)).toBeGreaterThan(0);
    expect(at(0.3)).toBeGreaterThan(at(0.2));
    expect(at(1)).toBe(RUMBLE_SPIN_WEAK);
    // An undriven wheel, or a driven wheel braking, does not count as wheelspin.
    expect(at(1, 0)).toBe(0);
    expect(at(-0.5)).toBe(0);
  });

  it('scales with the strength setting, and stops at 0', () => {
    const state = car();
    state.aids.abs.phase = ['release', 'off', 'off', 'off'];
    const full = rumbleCue(state, 1);
    const half = rumbleCue(state, 0.5);
    expect(half.strong).toBeCloseTo(full.strong / 2, 9);
    expect(half.weak).toBeCloseTo(full.weak / 2, 9);
    expect(rumbleCue(state, 0)).toEqual({ strong: 0, weak: 0 });
  });
});
