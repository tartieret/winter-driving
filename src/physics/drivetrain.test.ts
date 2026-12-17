import { describe, expect, it } from 'vitest';
import {
  clutchCapacity,
  Drivetrain,
  downshiftRpm,
  engineDragTorque,
  engineTorque,
  fullThrottleTorque,
  overallRatio,
  ROAD_SPEED_HOLD_DECELERATION,
  selectGear,
  SHIFT_HOLD_PEDAL_CHANGE,
  throttleShare,
  upshiftRpm,
  validateShiftSchedule,
} from './drivetrain';
import {
  createRelaxationLengths,
  createTransientSlip,
  lowSpeedSlip,
  lowSpeedSpinDampingRate,
  stepTireSlip,
} from './slip';
import { SURFACES } from './surfaces';
import { DT, StraightLineCar, type StraightLineInput } from './testing/straightLineCar';
import { computeTireForces, createTireForces } from './tire';
import type { SurfaceId } from './types';
import { kmhToMetresPerSecond, radiansPerSecondToRpm, rpmToRadiansPerSecond } from './units';
import { SEDAN } from './vehicles/sedan';

const p = SEDAN;
const R = p.rollingRadius;
const dry = ['dryAsphalt', 'dryAsphalt', 'dryAsphalt', 'dryAsphalt'] as const;
const snow = ['packedSnow', 'packedSnow', 'packedSnow', 'packedSnow'] as const;
/** Road speed as a wheel spin rate, rad/s. */
const spinAt = (speedKmh: number) => kmhToMetresPerSecond(speedKmh) / R;

describe('engine', () => {
  it('follows the torque curve: 200 N·m at 4000 rpm, flat outside it (spec 4.4)', () => {
    expect(fullThrottleTorque(p, 4000)).toBe(200);
    expect(fullThrottleTorque(p, 3500)).toBeCloseTo(192.5, 9);
    expect(fullThrottleTorque(p, 500)).toBe(120);
    expect(fullThrottleTorque(p, 7000)).toBe(165);
    expect(engineTorque(p, 4000, 1, 0)).toBe(200);
  });

  it('brakes with the throttle closed, and the drag vanishes at a standstill', () => {
    expect(engineTorque(p, 3000, 0, 0)).toBeCloseTo(-engineDragTorque(p, 3000), 12);
    expect(engineDragTorque(p, p.idleRpm)).toBe(p.engineDragTorqueAtIdle);
    expect(engineDragTorque(p, p.revLimitRpm)).toBe(p.engineDragTorqueAtRevLimit);
    expect(engineDragTorque(p, 0)).toBe(0);
  });

  it('cuts combustion torque at the rev limiter', () => {
    expect(engineTorque(p, p.revLimitRpm, 1, 0)).toBeCloseTo(0, 12);
    expect(engineTorque(p, p.revLimitRpm + 100, 1, 0)).toBeCloseTo(0, 12);
    expect(engineTorque(p, p.revLimitRpm - 200, 1, 0)).toBeGreaterThan(150);
  });

  it('applies the aids’ torque cut to combustion only: a full cut gives no drive and no extra braking', () => {
    expect(engineTorque(p, 3000, 1, 1)).toBe(0);
    expect(engineTorque(p, 3000, 1, 0.5)).toBeCloseTo(0.5 * fullThrottleTorque(p, 3000), 12);
    expect(engineTorque(p, 3000, 0, 1)).toBe(engineTorque(p, 3000, 0, 0));
  });

  it('gives most of its torque at low engine speed from a small pedal opening (throttle map)', () => {
    expect(throttleShare(p, 0, 1500)).toBe(0);
    expect(throttleShare(p, 1, 1500)).toBe(1);
    expect(throttleShare(p, 0.3, p.partThrottleReferenceRpm)).toBeCloseTo(0.3, 12);
    expect(throttleShare(p, 0.3, 1200)).toBeGreaterThan(0.55);
    expect(throttleShare(p, 0.3, 6000)).toBeLessThan(0.3);
    // Rises with the pedal at every engine speed.
    for (const rpm of [800, 1500, 3000, 6000]) {
      let prev = 0;
      for (let k = 1; k <= 10; k++) {
        const share = throttleShare(p, k / 10, rpm);
        expect(share).toBeGreaterThan(prev);
        prev = share;
      }
    }
    // Spec 11 V10: holding the sedan on an 8 % grade takes about 32 N·m at the crank in first;
    // 0.3 pedal gives about twice that at launch speeds.
    for (const rpm of [1200, 1500, 1800]) expect(engineTorque(p, rpm, 0.3, 0)).toBeGreaterThan(55);
  });

  it('keeps itself running: the idle governor opens below idle, even under a full cut', () => {
    expect(engineTorque(p, p.idleRpm - 50, 0, 1)).toBeGreaterThan(0);
    const car = new StraightLineCar(dry);
    car.run(10, { throttle: 0, brake: 1, torqueCut: 1 });
    expect(car.drivetrain.state.engineRpm).toBeGreaterThan(p.idleRpm - 20);
    expect(car.drivetrain.state.engineRpm).toBeLessThanOrEqual(p.idleRpm);
    expect(car.drivetrain.driveTorque).toEqual([0, 0, 0, 0]);
  });
});

describe('launch clutch', () => {
  it('has no capacity below the engagement speed and full capacity from the lock speed', () => {
    expect(clutchCapacity(p, p.idleRpm)).toBe(0);
    expect(clutchCapacity(p, p.clutchEngageRpm)).toBe(0);
    expect(clutchCapacity(p, 1400)).toBeCloseTo(150, 9);
    expect(clutchCapacity(p, p.clutchLockRpm)).toBe(p.clutchTorqueCapacity);
    expect(clutchCapacity(p, 5000)).toBe(p.clutchTorqueCapacity);
  });

  it('takes up drive at a higher engine speed the harder the pedal (launch map)', () => {
    const rise = p.clutchLaunchRpmRise;
    expect(clutchCapacity(p, p.clutchEngageRpm + rise, 1)).toBe(0);
    expect(clutchCapacity(p, p.clutchLockRpm + rise, 1)).toBe(p.clutchTorqueCapacity);
    expect(clutchCapacity(p, 1400, 0.5)).toBe(0);
    expect(clutchCapacity(p, 1400 + 0.5 * rise, 0.5)).toBeCloseTo(150, 9);
  });

  it('holds a locked clutch on the gearbox input speed when rolling in gear, whatever the engine speed', () => {
    expect(clutchCapacity(p, p.idleRpm, 1, p.clutchLockRpm)).toBe(p.clutchTorqueCapacity);
    expect(clutchCapacity(p, p.idleRpm, 0, 1400)).toBeCloseTo(150, 9);
    expect(clutchCapacity(p, p.idleRpm, 0, p.clutchEngageRpm)).toBe(0);
  });

  it('closes again after a wheel lock opened it, with no shift', () => {
    // Snow, 30 km/h in second: a full brake locks the fronts and opens the clutch; on release the
    // wheels spin up, the gearbox rev-matches the engine and the clutch locks, in the same gear.
    // Only the front brakes act (as an aid would apply them), so the road speed the gearbox reads
    // from the rear wheels holds it in gear.
    const car = new StraightLineCar(snow, kmhToMetresPerSecond(30));
    const gear = car.drivetrain.state.gear;
    let opened = false;
    car.run(0.4, { throttle: 0, brake: 0, torqueCut: 0 }, (c) => {
      c.brakes.clearOverrides();
      c.brakes.setOverride(0, 1);
      c.brakes.setOverride(1, 1);
      if (c.drivetrain.state.clutch < 1) opened = true;
    });
    car.brakes.clearOverrides();
    expect(opened).toBe(true);
    car.run(1, { throttle: 0, brake: 0, torqueCut: 0 });
    const s = car.drivetrain.state;
    expect(s.gear).toBe(gear);
    expect(s.clutch).toBe(1);
    const [fl, fr] = car.drivetrain.spinRate;
    expect(rpmToRadiansPerSecond(s.engineRpm)).toBeCloseTo(
      (overallRatio(p, gear) * ((fl ?? NaN) + (fr ?? NaN))) / 2,
      9,
    );
    expect(s.engineRpm).toBeGreaterThan(p.clutchEngageRpm);
  });

  for (const [name, surfaces] of [
    ['snow', snow],
    ['dry asphalt', dry],
  ] as const) {
    it(`pulls away gently up an 8 % grade on ${name} at 0.3 pedal (spec 11 V10)`, () => {
      const car = new StraightLineCar(surfaces, 0, p, 0.08);
      let minSpeed = 0;
      let slipRpm = 0;
      let locked = false;
      car.run(8, { throttle: 0.3, brake: 0, torqueCut: 0 }, (c) => {
        minSpeed = Math.min(minSpeed, c.speed);
        if (c.drivetrain.state.clutch === 1) locked = true;
        if (!locked) slipRpm = Math.max(slipRpm, c.drivetrain.state.engineRpm);
      });
      // Rolls back a little while the clutch takes up (no hill-start assist), then climbs.
      expect(minSpeed).toBeGreaterThan(-0.3);
      expect(locked).toBe(true);
      expect(car.speed).toBeGreaterThan(kmhToMetresPerSecond(15));
      expect(slipRpm).toBeLessThan(2000); // a gentle launch, not a flare
    });
  }

  for (const grade of [0, 0.08]) {
    it(`takes up drive without flaring the fronts at 0.3 pedal on snow, grade ${grade * 100} %`, () => {
      // The slipping clutch holds its launch capacity until the gearbox speed meets the engine's,
      // so the engine's flywheel is not dumped into the tires as the clutch locks.
      const car = new StraightLineCar(snow, 0, p, grade);
      let t = 0;
      let maxSlip = 0;
      let locked = false;
      car.run(8, { throttle: 0.3, brake: 0, torqueCut: 0 }, (c) => {
        t += DT;
        if (c.drivetrain.state.clutch === 1) locked = true;
        if (t > 0.5) maxSlip = Math.max(maxSlip, c.slip[0] ?? NaN, c.slip[1] ?? NaN);
      });
      expect(locked).toBe(true);
      expect(maxSlip).toBeLessThan(0.2);
    });
  }

  it('launches near the torque peak at full throttle, up an 8 % grade on dry asphalt', () => {
    const car = new StraightLineCar(dry, 0, p, 0.08);
    let slipRpm = 0;
    let locked = false;
    car.run(3, { throttle: 1, brake: 0, torqueCut: 0 }, (c) => {
      const s = c.drivetrain.state;
      if (s.clutch === 1) locked = true;
      if (!locked && s.clutch > 0) slipRpm = Math.max(slipRpm, s.engineRpm);
    });
    expect(locked).toBe(true);
    expect(slipRpm).toBeGreaterThan(3000);
    expect(slipRpm).toBeLessThan(4500);
    expect(car.speed).toBeGreaterThan(kmhToMetresPerSecond(20));
  });

  it('keeps a driven wheel its brake holds at exactly zero through the clutch lock', () => {
    // The drivetrain alone, no tire forces: the right front is braked, the left front free, so the
    // open differential spins the left one up until the clutch locks onto it.
    const d = new Drivetrain(p);
    const zero = [0, 0, 0, 0];
    // More than the clutch's full capacity can put on one wheel in first (0.5 × 14.8 × 300 N·m).
    const brake = [0, 4000, 0, 0];
    let lockedAt = -1;
    for (let k = 0; k < 3000; k++) {
      const wasLocked = d.state.clutch === 1;
      d.step(1, 0, zero, zero, brake, DT);
      if (!wasLocked && d.state.clutch === 1 && lockedAt < 0) lockedAt = k;
      expect(d.spinRate[1]).toBe(0);
    }
    expect(lockedAt).toBeGreaterThan(0);
    expect(d.spinRate[0]).toBeGreaterThan(0);
  });

  for (const [name, surfaces, throttle] of [
    ['gently on snow', snow, 0.3],
    ['at full throttle on dry asphalt', dry, 1],
  ] as const) {
    it(`slips, then locks, pulling away ${name}, without stalling`, () => {
      const car = new StraightLineCar(surfaces);
      let slipped = false;
      let minRpm = Infinity;
      car.run(8, { throttle, brake: 0, torqueCut: 0 }, (c) => {
        const s = c.drivetrain.state;
        if (s.clutch > 0 && s.clutch < 1) slipped = true;
        minRpm = Math.min(minRpm, s.engineRpm);
      });
      expect(slipped).toBe(true);
      expect(car.drivetrain.state.clutch).toBe(1);
      expect(minRpm).toBeGreaterThan(p.idleRpm - 20);
      expect(car.speed).toBeGreaterThan(kmhToMetresPerSecond(5));
      // Locked: the engine turns with the differential's carrier, the driven wheels' mean spin.
      const [fl, fr] = car.drivetrain.spinRate;
      const G = overallRatio(p, car.drivetrain.state.gear);
      expect(rpmToRadiansPerSecond(car.drivetrain.state.engineRpm)).toBeCloseTo(
        (G * ((fl ?? NaN) + (fr ?? NaN))) / 2,
        9,
      );
    });
  }

  it('opens when the car slows to a stop, so the engine returns to idle', () => {
    const car = new StraightLineCar(dry, kmhToMetresPerSecond(60));
    car.run(8, { throttle: 0, brake: 0.3, torqueCut: 0 });
    expect(car.speed).toBeLessThan(0.05);
    expect(car.drivetrain.state.gear).toBe(1);
    expect(car.drivetrain.state.engineRpm).toBeGreaterThan(p.idleRpm - 20);
    expect(car.drivetrain.state.engineRpm).toBeLessThanOrEqual(p.idleRpm);
  });
});

describe('shift schedule', () => {
  it('upshift and downshift points rise with the throttle', () => {
    expect(upshiftRpm(p, 0)).toBe(p.shiftUpRpmClosedThrottle);
    expect(upshiftRpm(p, 1)).toBe(p.shiftUpRpm);
    expect(downshiftRpm(p, 0)).toBe(p.shiftDownRpm);
    expect(downshiftRpm(p, 1)).toBe(p.shiftDownRpmFullThrottle);
  });

  it('is accepted for the sedan, and a schedule that could hunt is rejected', () => {
    expect(() => validateShiftSchedule(p)).not.toThrow();
    expect(() => new Drivetrain({ ...p, shiftUpRpmClosedThrottle: 2600 })).toThrow(/hunts/);
    expect(() => new Drivetrain({ ...p, shiftDownRpmFullThrottle: 3400 })).toThrow(/hunts/);
  });

  for (const throttle of [0, 0.3, 0.6, 1]) {
    it(`shifts at the scheduled engine speeds at throttle ${throttle}, up then down`, () => {
      const up = upshiftRpm(p, throttle);
      const down = downshiftRpm(p, throttle);
      let gear = 1;
      // Speed swept slowly up to 200 km/h and back to 0.
      for (let k = 0; k <= 4000; k++) {
        const speedKmh = k <= 2000 ? k / 10 : (4000 - k) / 10;
        const before = gear;
        const rpmBefore = radiansPerSecondToRpm(spinAt(speedKmh) * overallRatio(p, gear));
        gear = selectGear(p, gear, spinAt(speedKmh), throttle);
        const rpmAfter = radiansPerSecondToRpm(spinAt(speedKmh) * overallRatio(p, gear));
        if (gear > before) {
          expect(k).toBeLessThanOrEqual(2000);
          expect(gear).toBe(before + 1);
          expect(rpmBefore).toBeGreaterThan(up);
          expect(rpmBefore).toBeLessThan(up + 20); // shifted as soon as it passed (0.1 km/h steps)
          expect(rpmAfter).toBeGreaterThan(down * 1.05);
        } else if (gear < before) {
          expect(k).toBeGreaterThan(2000);
          expect(gear).toBe(before - 1);
          expect(rpmBefore).toBeLessThan(down);
          expect(rpmBefore).toBeGreaterThan(down - 20);
          expect(rpmAfter).toBeLessThan(up);
        }
      }
      expect(gear).toBe(1);
    });
  }

  it('asks for first gear at a standstill from any gear', () => {
    for (let g = 1; g <= 6; g++) expect(selectGear(p, g, 0, 0)).toBe(1);
  });

  it('refuses a downshift that would over-rev the engine at the fastest wheel’s speed', () => {
    // Rear wheels held at zero, fronts at 90 km/h, fourth gear: the schedule alone would ask for
    // first; the guard keeps every gear whose engine speed at 90 km/h passes the upshift point.
    for (const throttle of [0, 0.5, 1]) {
      const g = selectGear(p, 4, 0, throttle, spinAt(90));
      const up = upshiftRpm(p, throttle);
      expect(radiansPerSecondToRpm(spinAt(90) * overallRatio(p, g))).toBeLessThanOrEqual(up);
      if (g > 1) {
        expect(radiansPerSecondToRpm(spinAt(90) * overallRatio(p, g - 1))).toBeGreaterThan(up);
      }
    }
    expect(selectGear(p, 4, 0, 0, spinAt(90))).toBe(4);
    // The guard never changes a downshift the schedule makes with all wheels at road speed.
    for (let kmh = 0; kmh <= 200; kmh += 0.5) {
      for (let g = 1; g <= 6; g++) {
        for (const throttle of [0, 0.3, 0.7, 1]) {
          expect(selectGear(p, g, spinAt(kmh), throttle, spinAt(kmh))).toBe(
            selectGear(p, g, spinAt(kmh), throttle),
          );
        }
      }
    }
  });

  for (const speedKmh of [50, 90]) {
    it(`never over-revs the engine when the handbrake locks the rears at ${speedKmh} km/h on snow`, () => {
      const car = new StraightLineCar(snow, kmhToMetresPerSecond(speedKmh));
      const startRpm = car.drivetrain.state.engineRpm;
      let maxRpm = 0;
      let minFrontFx = 0;
      car.run(3, { throttle: 0, brake: 0, torqueCut: 0, handbrake: true }, (c) => {
        maxRpm = Math.max(maxRpm, c.drivetrain.state.engineRpm);
        minFrontFx = Math.min(minFrontFx, c.fx[0] ?? NaN, c.fx[1] ?? NaN);
      });
      expect(car.drivetrain.spinRate[2]).toBe(0); // the rears are locked
      expect(maxRpm).toBeLessThanOrEqual(Math.max(startRpm, upshiftRpm(p, 0)) + 1);
      // Engine braking on the fronts stays mild (no 1st-gear snatch).
      expect(minFrontFx).toBeGreaterThan(-400);
    });
  }

  it('holds its gear while all four wheels are locked, then asks for first once a 1.2 g stop is over', () => {
    const speed = kmhToMetresPerSecond(90);
    const d = new Drivetrain(p);
    d.reset(speed);
    const gear = d.state.gear;
    expect(gear).toBeGreaterThan(2);
    const zero = [0, 0, 0, 0];
    const brake = [3000, 3000, 3000, 3000];
    const holdTime = speed / ROAD_SPEED_HOLD_DECELERATION;
    let t = 0;
    let firstAt = -1;
    for (let k = 0; k < 4000; k++) {
      d.spinRate.fill(0);
      d.step(0, 0, zero, zero, brake, DT);
      t += DT;
      if (t < holdTime - DT) expect(d.state.gear).toBe(gear);
      if (d.state.gear === 1 && firstAt < 0) firstAt = t;
    }
    expect(firstAt).toBeGreaterThanOrEqual(holdTime - DT);
    expect(firstAt).toBeLessThan(holdTime + 0.01);
  });

  for (const speedKmh of [50, 90]) {
    for (const lock of [0.3, 1]) {
      it(`frees the fronts at once after a ${lock} s four-wheel lock from ${speedKmh} km/h on snow`, () => {
        // ABS off, full brake: all four wheels lock. The gear is held (no road speed to read) and,
        // on release, the gearbox rev-matches the engine before the clutch locks, so the driven
        // fronts recover as fast as the free rears and can steer again (spec 11 V4).
        const car = new StraightLineCar(snow, kmhToMetresPerSecond(speedKmh));
        const gear = car.drivetrain.state.gear;
        let maxRpm = 0;
        car.run(lock, { throttle: 0, brake: 1, torqueCut: 0 }, (c) => {
          maxRpm = Math.max(maxRpm, c.drivetrain.state.engineRpm);
          expect(c.drivetrain.state.gear).toBe(gear);
        });
        expect(car.drivetrain.spinRate).toEqual([0, 0, 0, 0]);
        let t = 0;
        let released = -1;
        let front = 0;
        let rear = 0;
        car.run(2, { throttle: 0, brake: 0, torqueCut: 0 }, (c) => {
          t += DT;
          maxRpm = Math.max(maxRpm, c.drivetrain.state.engineRpm);
          if (released < 0 && c.brakes.torque[0] === 0) released = t;
          if (released < 0) return;
          if (Math.min(c.slip[0] ?? NaN, c.slip[1] ?? NaN) < -0.2) front = t - released;
          if (Math.min(c.slip[2] ?? NaN, c.slip[3] ?? NaN) < -0.2) rear = t - released;
        });
        expect(released).toBeGreaterThan(0);
        expect(front).toBeLessThan(0.15);
        expect(front).toBeLessThanOrEqual(rear + 0.005);
        expect(car.drivetrain.state.clutch).toBe(1);
        expect(maxRpm).toBeLessThanOrEqual(upshiftRpm(p, 0));
      });
    }
  }

  it('never passes the rev limit after a four-wheel lock, from 20 to 130 km/h on snow', () => {
    for (let speedKmh = 20; speedKmh <= 130; speedKmh += 10) {
      for (const lock of [0.3, 0.6, 1, 1.5]) {
        for (const throttle of [0, 0.5]) {
          const car = new StraightLineCar(snow, kmhToMetresPerSecond(speedKmh));
          let maxRpm = 0;
          const track = (c: StraightLineCar) => {
            maxRpm = Math.max(maxRpm, c.drivetrain.state.engineRpm);
          };
          car.run(lock, { throttle: 0, brake: 1, torqueCut: 0 }, track);
          car.run(1.5, { throttle, brake: 0, torqueCut: 0 }, track);
          const label = `${speedKmh} km/h, lock ${lock} s, throttle ${throttle}`;
          expect(maxRpm, label).toBeLessThanOrEqual(p.revLimitRpm);
        }
      }
    }
  });

  it('never flares the engine past the upshift point after a 2 to 4 s four-wheel lock on snow', () => {
    // A lock longer than a 1.2 g stop from the speed drops the box to first while the car still
    // rolls; on release the gearbox shifts on into the right gear instead of revving the engine to
    // first-gear speed (PR #86 review).
    for (let speedKmh = 60; speedKmh <= 130; speedKmh += 10) {
      for (const lock of [2, 3, 4]) {
        for (const throttle of [0, 0.5, 1]) {
          const car = new StraightLineCar(snow, kmhToMetresPerSecond(speedKmh));
          const startRpm = car.drivetrain.state.engineRpm;
          // With the pedal pressed the fronts may spin on snow, and the engine then runs toward the
          // limiter by design (road speed from the rear wheels, owner-review R12): the bound is the
          // limiter there, the upshift point with the throttle closed.
          const bound = throttle === 0 ? Math.max(startRpm, upshiftRpm(p, 0)) : p.revLimitRpm;
          let maxRpm = 0;
          const track = (c: StraightLineCar) => {
            maxRpm = Math.max(maxRpm, c.drivetrain.state.engineRpm);
          };
          car.run(lock, { throttle: 0, brake: 1, torqueCut: 0 }, track);
          car.run(2, { throttle, brake: 0, torqueCut: 0 }, track);
          const label = `${speedKmh} km/h, lock ${lock} s, throttle ${throttle}`;
          expect(maxRpm, label).toBeLessThanOrEqual(bound);
        }
      }
    }
  });

  it('shifts on into a higher gear during a shift when the driven wheels speed up', () => {
    // Drivetrain alone: a downshift to first starts, then the wheels jump to 50 km/h.
    const d = new Drivetrain(p);
    d.reset(0);
    const zero = [0, 0, 0, 0];
    d.spinRate.fill(spinAt(50));
    d.step(0, 0, zero, zero, zero, DT);
    let maxRpm = 0;
    for (let k = 0; k < 1000; k++) {
      d.spinRate.fill(spinAt(50));
      d.step(0, 0, zero, zero, zero, DT);
      maxRpm = Math.max(maxRpm, d.state.engineRpm);
    }
    expect(d.state.gear).toBeGreaterThan(1);
    expect(radiansPerSecondToRpm(spinAt(50) * overallRatio(p, d.state.gear))).toBeLessThanOrEqual(
      upshiftRpm(p, 0),
    );
    expect(maxRpm).toBeLessThanOrEqual(upshiftRpm(p, 0));
    expect(d.state.clutch).toBe(1);
  });

  it('lets an upshift after a downshift made while braking skip the minimum time in gear', () => {
    // Drivetrain alone, wheel speeds scripted: third at 2000 rpm, then a slower road speed (with
    // or without a brake) asks for second, then a rising one asks for third again.
    const spinFor = (rpm: number, gear: number) =>
      rpmToRadiansPerSecond(rpm) / overallRatio(p, gear);
    const zero = [0, 0, 0, 0];
    for (const braking of [true, false]) {
      const d = new Drivetrain(p);
      d.reset(spinFor(2000, 3) * R);
      expect(d.state.gear).toBe(3);
      let t = 0;
      let downAt = -1;
      let upAt = -1;
      for (let k = 0; k < 8000; k++) {
        t += DT;
        // The road speed rises over 1 s, so the locked clutch carries the engine along.
        const rise = Math.min(Math.max(t - 1, 0), 1);
        const spin = spinFor(1400, 3) + (spinFor(3300, 2) - spinFor(1400, 3)) * rise;
        d.spinRate.fill(spin);
        const brake = t < 1 && braking ? [50, 50, 50, 50] : zero;
        d.step(0, 0, zero, zero, brake, DT);
        if (d.state.gear === 2 && downAt < 0) downAt = t;
        if (d.state.gear === 3 && downAt > 0 && upAt < 0) upAt = t;
      }
      expect(downAt).toBeGreaterThan(0);
      expect(downAt).toBeLessThan(1);
      if (braking) {
        // Up as soon as second passes the closed-throttle upshift point on the way.
        const crossing =
          (upshiftRpm(p, 0) - 1400 * (overallRatio(p, 2) / overallRatio(p, 3))) /
          (3300 - 1400 * (overallRatio(p, 2) / overallRatio(p, 3)));
        expect(upAt).toBeGreaterThanOrEqual(1 + crossing);
        expect(upAt).toBeLessThan(1 + crossing + 0.01);
      } else {
        expect(upAt - downAt).toBeGreaterThanOrEqual(p.minTimeInGear - DT);
      }
    }
  });

  it('holds a gear at least minTimeInGear before reversing a shift at a steady pedal', () => {
    // Road speed scripted: high enough in first to upshift at 0.3 pedal, then, 1 s later, low
    // enough in second to ask for a downshift at 0.3 pedal but above the closed-throttle point.
    const throttle = 0.3;
    const upSpeed = (rpmToRadiansPerSecond(upshiftRpm(p, throttle) + 30) / overallRatio(p, 1)) * R;
    const between = 0.5 * (downshiftRpm(p, throttle) + p.shiftDownRpm);
    const downSpeed = (rpmToRadiansPerSecond(between) / overallRatio(p, 2)) * R;
    for (const pedalStep of [0, 2 * SHIFT_HOLD_PEDAL_CHANGE]) {
      const car = new StraightLineCar(dry, kmhToMetresPerSecond(10));
      let t = 0;
      let upAt = -1;
      let downAt = -1;
      const input = { throttle, brake: 0, torqueCut: 0 };
      car.run(10, input, (c) => {
        t += DT;
        const speed = t < 1 ? upSpeed : downSpeed;
        if (t >= 1) input.throttle = throttle + pedalStep;
        c.speed = speed;
        c.drivetrain.spinRate[2] = speed / R;
        c.drivetrain.spinRate[3] = speed / R;
        const g = c.drivetrain.state.gear;
        if (g === 2 && upAt < 0) upAt = t;
        if (g === 1 && upAt >= 0 && downAt < 0) downAt = t;
      });
      expect(upAt).toBeGreaterThan(0);
      expect(upAt).toBeLessThan(0.01);
      if (pedalStep === 0) {
        // Waits out the hold (counted from the start of the upshift), then shifts down.
        expect(downAt - upAt).toBeGreaterThanOrEqual(p.minTimeInGear - DT);
        expect(downAt - upAt).toBeLessThan(p.minTimeInGear + 0.01);
      } else {
        // A pedal pressed further lifts the hold: the kickdown answers at once.
        expect(downAt).toBeGreaterThanOrEqual(1);
        expect(downAt).toBeLessThan(1.01);
      }
    }
  });

  for (const grade of [0.07, 0.08]) {
    it(`climbs a ${Math.round(grade * 100)} % grade for 60 s at a steady pedal without shifting back down`, () => {
      for (const surfaces of [dry, snow]) {
        for (const throttle of [0.2, 0.3, 0.4, 0.5, 0.7]) {
          const car = new StraightLineCar(surfaces, 0, p, grade);
          let gear = car.drivetrain.state.gear;
          let downshifts = 0;
          let shifts = 0;
          car.run(60, { throttle, brake: 0, torqueCut: 0 }, (c) => {
            const g = c.drivetrain.state.gear;
            if (g < gear) downshifts++;
            if (g !== gear) shifts++;
            gear = g;
          });
          const label = `${surfaces[0]}, throttle ${throttle}`;
          expect(downshifts, label).toBe(0);
          expect(shifts, label).toBeLessThanOrEqual(p.gearRatios.length - 1);
          expect(car.speed, label).toBeGreaterThan(kmhToMetresPerSecond(15));
        }
      }
    });
  }

  it('never hunts at a constant speed: at most one shift, at the start, over 60 s', () => {
    for (const speedKmh of [8, 15, 25, 35, 45, 50, 60, 75, 90, 100, 110, 130]) {
      for (const throttle of [0, 0.1, 0.2, 0.3, 0.5, 0.7, 1]) {
        const car = new StraightLineCar(dry, kmhToMetresPerSecond(speedKmh));
        const speed = car.speed;
        let shifts = 0;
        let lastShift = 0;
        let gear = car.drivetrain.state.gear;
        let t = 0;
        car.run(60, { throttle, brake: 0, torqueCut: 0 }, (c) => {
          t += DT;
          // Hold the road speed: the car and its free wheels move at a constant speed.
          c.speed = speed;
          c.drivetrain.spinRate[2] = speed / R;
          c.drivetrain.spinRate[3] = speed / R;
          if (c.drivetrain.state.gear !== gear) {
            shifts++;
            lastShift = t;
            gear = c.drivetrain.state.gear;
          }
        });
        expect(shifts, `${speedKmh} km/h, throttle ${throttle}`).toBeLessThanOrEqual(1);
        expect(lastShift, `${speedKmh} km/h, throttle ${throttle}`).toBeLessThan(0.01);
      }
    }
  }, 60_000); // 84 runs of 60 s at the 1 ms step

  for (const throttle of [0.2, 0.35, 0.5]) {
    it(`accelerates at a steady throttle of ${throttle} to its top speed with upshifts only`, () => {
      const car = new StraightLineCar(dry);
      let gear = 1;
      let downshifts = 0;
      let shiftsInLastMinute = 0;
      let t = 0;
      car.run(180, { throttle, brake: 0, torqueCut: 0 }, (c) => {
        t += DT;
        const g = c.drivetrain.state.gear;
        if (g < gear) downshifts++;
        if (g !== gear && t > 120) shiftsInLastMinute++;
        gear = g;
      });
      expect(downshifts).toBe(0);
      expect(shiftsInLastMinute).toBe(0);
      expect(gear).toBeGreaterThanOrEqual(3);
    });
  }

  it('sends no drive torque to the wheels during the 0.3 s of a shift', () => {
    const car = new StraightLineCar(dry);
    let shiftStart = -1;
    let t = 0;
    let gear = 1;
    car.run(6, { throttle: 1, brake: 0, torqueCut: 0 }, (c) => {
      t += DT;
      const s = c.drivetrain.state;
      if (s.gear !== gear && shiftStart < 0) shiftStart = t;
      gear = s.gear;
      // The shift's steps run from shiftStart to shiftStart + shiftTime - DT; on the last one the
      // clutch is locked again.
      if (shiftStart >= 0 && t < shiftStart + p.shiftTime - DT / 2) {
        expect(c.drivetrain.driveTorque).toEqual([0, 0, 0, 0]);
      }
      if (shiftStart >= 0 && t < shiftStart + p.shiftTime - 1.5 * DT) expect(s.clutch).toBe(0);
      if (shiftStart >= 0 && t > shiftStart + p.shiftTime - DT / 2 && t < shiftStart + 0.4) {
        expect(c.drivetrain.driveTorque[0]).toBeGreaterThan(0);
      }
    });
    expect(shiftStart).toBeGreaterThan(0);
    expect(car.drivetrain.state.clutch).toBe(1);
  });
});

describe('open differential', () => {
  // Left front on snow, right front on dry asphalt; full throttle from rest. Uses the straight-line
  // harness of ./testing/straightLineCar (transient slip of #11).
  const split: readonly [SurfaceId, SurfaceId, SurfaceId, SurfaceId] = [
    'packedSnow',
    'dryAsphalt',
    'dryAsphalt',
    'dryAsphalt',
  ];

  it('splits the torque equally and lets the wheel on snow spin', () => {
    const car = new StraightLineCar(split);
    let sawDrive = false;
    car.run(1.5, { throttle: 1, brake: 0, torqueCut: 0 }, (c) => {
      const [l, r] = c.drivetrain.driveTorque;
      expect(l).toBe(r);
      if ((l ?? 0) > 0) sawDrive = true;
    });
    expect(sawDrive).toBe(true);
    const [kl, kr] = car.slip;
    expect(kl).toBeGreaterThan(0.5); // spinning on snow
    expect(kr).toBeLessThan(0.05); // gripping on dry
    // The dry wheel only gets what the snow wheel can take: the car pulls away slowly.
    const both = new StraightLineCar(dry);
    both.run(1.5, { throttle: 1, brake: 0, torqueCut: 0 });
    expect(car.speed).toBeLessThan(0.75 * both.speed);
  });

  it('lets one driven wheel turn while the other is held by its brake', () => {
    const car = new StraightLineCar(snow, kmhToMetresPerSecond(20));
    // An aid brakes the right front wheel hard; the left one, unbraked, keeps turning.
    car.run(1, { throttle: 0.3, brake: 0, torqueCut: 0 }, (c) => {
      c.brakes.clearOverrides();
      c.brakes.setOverride(1, 1);
    });
    const [fl, fr] = car.drivetrain.spinRate;
    expect(fr).toBe(0);
    expect(fl).toBeGreaterThan(spinAt(10));
  });
});

describe('low-speed tire damping on the wheel spin', () => {
  // A free rear wheel on a car at rest, set spinning at 1 rad/s, with no brake and no rolling
  // resistance: only the tire acts on it. At the 2 ms fallback step (spec 5) the explicit damper's
  // decay factor is about 1.9 for the rear wheel, so it flips its spin every step (PR #85 review);
  // passing the damping rate to the drivetrain integrates it implicitly.
  const run = (dt: number, implicit: boolean) => {
    const d = new Drivetrain(p);
    const surface = SURFACES.dryAsphalt;
    const Fz = (p.mass * (1 - p.frontLoadShare) * 9.81) / 2;
    const Cx = p.tireCarcassStiffnessLong;
    const Cy = p.tireCarcassStiffnessLat;
    const tau = p.lowSpeedSlipDampingTime;
    const slip = createTransientSlip();
    const damped = createTransientSlip();
    const L = createRelaxationLengths();
    const tire = createTireForces();
    const fx = [0, 0, 0, 0];
    const zero = [0, 0, 0, 0];
    const rates = [0, 0, 0, 0];
    d.spinRate[2] = 1;
    let flips = 0;
    for (let k = 0; k < Math.round(2 / dt); k++) {
      const omega = d.spinRate[2] ?? 0;
      stepTireSlip(slip, 0, 0, omega, R, surface, Fz, Fz, Cx, Cy, dt, L);
      lowSpeedSlip(slip, 0, 0, omega, R, surface, L, tau, damped);
      computeTireForces(surface, Fz, Fz, damped.kappa, 0, tire);
      fx[2] = tire.fx;
      rates[2] = lowSpeedSpinDampingRate(0, R, Cx, tau, Fz);
      d.step(0, 0, fx, zero, zero, dt, implicit ? rates : undefined);
      const next = d.spinRate[2] ?? NaN;
      if (next * omega < 0 && Math.abs(omega) > 1e-4) flips++;
    }
    return { flips, spin: Math.abs(d.spinRate[2] ?? NaN) };
  };

  it('settles a free wheel without chatter at the 1 ms and 2 ms steps', () => {
    for (const dt of [0.001, 0.002]) {
      const r = run(dt, true);
      expect(r.flips, `dt ${dt}`).toBeLessThanOrEqual(2);
      expect(r.spin, `dt ${dt}`).toBeLessThan(1e-6);
    }
  });

  it('chatters at 2 ms when the damping is integrated explicitly', () => {
    expect(run(0.002, false).flips).toBeGreaterThan(100);
  });
});

describe('integration', () => {
  /** A scripted 20 s run: launch, shifts, a torque cut, a hard stop on snow. */
  function scripted(): number[] {
    const car = new StraightLineCar(snow);
    const input: StraightLineInput = { throttle: 0, brake: 0, torqueCut: 0 };
    const trace: number[] = [];
    for (let k = 0; k < 20000; k++) {
      const t = k * DT;
      input.throttle = t < 12 ? Math.min(1, t / 2) : 0;
      input.torqueCut = t > 5 && t < 7 ? 0.6 : 0;
      input.brake = t >= 12 ? 1 : 0;
      car.step(input);
      if (k % 100 === 0) {
        const s = car.drivetrain.state;
        trace.push(car.speed, s.engineRpm, s.gear, s.clutch, ...car.drivetrain.spinRate);
      }
    }
    return trace;
  }

  it('is deterministic: the same inputs give bit-identical results', () => {
    expect(scripted()).toEqual(scripted());
  });

  it('stays finite and bounded at the production step through launch, shifts and lock-up', () => {
    const trace = scripted();
    expect(trace.every(Number.isFinite)).toBe(true);
    expect(Math.max(...trace)).toBeLessThan(p.revLimitRpm + 1);
  });

  it('reuses its state objects every step (no allocation in the step)', () => {
    const car = new StraightLineCar(dry);
    const d = car.drivetrain;
    const objects = () => [
      d.spinRate,
      d.driveTorque,
      d.state,
      car.brakes.pressure,
      car.brakes.torque,
    ];
    const before = objects();
    car.run(5, { throttle: 1, brake: 0, torqueCut: 0 });
    car.run(2, { throttle: 0, brake: 1, torqueCut: 0 });
    objects().forEach((o, i) => expect(o).toBe(before[i]));
  });
});
