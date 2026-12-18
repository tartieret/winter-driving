import { describe, expect, it } from 'vitest';
import { createVehicleState } from '../physics/vehicle';
import type { DriverInput, VehicleState } from '../physics/types';
import { degreesToRadians } from '../physics/units';
import { SCENARIO_FORMAT_VERSION } from '../scenarios/types';
import { isSnapshotStep } from '../worker/recorder';
import { understeerGradient } from '../physics/vehicle';
import { SEDAN, SEDAN_CHASSIS } from '../physics/vehicles/sedan';
import {
  COACH_EVENT_THRESHOLDS,
  CoachEventDetector,
  bicycleYawRate,
  classifyReaction,
  slipStillGrowing,
  detectEvents,
  type CoachEvent,
  type CoachEventOptions,
} from './events';
import {
  appendInput,
  decodeReplay,
  encodeReplay,
  type InputRun,
  type ReplayRecord,
} from './replay';

const DT = 0.001;
const DEG = degreesToRadians(1);

/** What a synthetic trace sets at time t; everything else stays at a quiet straight run. */
interface Frame {
  steer?: number;
  throttle?: number;
  brake?: number;
  abs?: boolean;
  speed?: number;
  /** Forward velocity, m/s (default: the speed). */
  vx?: number;
  slip?: number;
  yawRate?: number;
  /** Yaw rate as a share of the bicycle-model target (overrides `yawRate`). */
  yawShare?: number;
  /** `VehicleState.yawRateTarget`, the ESC-capped sensor the coach must not read (default 0). */
  sensorTarget?: number;
  /** Slip ratio of both front wheels (default 0). */
  frontSlipRatio?: number;
  front?: number;
  rear?: number;
  absActive?: boolean;
}

function inputOf(f: Frame): DriverInput {
  return {
    steer: f.steer ?? 0,
    throttle: f.throttle ?? 0,
    brake: f.brake ?? 0,
    handbrake: false,
    aids: { abs: f.abs ?? true, tcs: false, esc: false },
  };
}

const K = understeerGradient(SEDAN_CHASSIS);

/** The coach's yaw rate target for a frame. */
function targetOf(f: Frame): number {
  const speed = f.speed ?? 20;
  return bicycleYawRate(
    f.vx ?? speed,
    (f.steer ?? 0) * SEDAN.maxRoadWheelAngle,
    SEDAN.wheelbase,
    K,
  );
}

function stateOf(step: number, f: Frame): VehicleState {
  const s = createVehicleState();
  const speed = f.speed ?? 20;
  s.step = step;
  // Rounded as a single-precision replay would: the detector must not read it.
  s.time = Math.fround(step * DT);
  s.speed = speed;
  s.velocity = { x: f.vx ?? speed, y: 0, z: 0 };
  s.bodySlipAngle = f.slip ?? 0;
  const yawRate = f.yawShare === undefined ? (f.yawRate ?? 0) : f.yawShare * targetOf(f);
  s.angularVelocity = { x: 0, y: 0, z: yawRate };
  s.yawRateTarget = f.sensorTarget ?? 0;
  s.roadWheelAngle = (f.steer ?? 0) * SEDAN.maxRoadWheelAngle;
  for (const i of [0, 1]) {
    const w = s.wheels[i];
    if (w === undefined) continue;
    w.surface = 'dryAsphalt';
    w.inContact = true;
    w.slipRatio = f.frontSlipRatio ?? 0;
  }
  s.frontFrictionUse = f.front ?? 0.2;
  s.rearFrictionUse = f.rear ?? 0.1;
  s.aids.abs.enabled = f.abs ?? true;
  s.aids.abs.active = f.absActive ?? false;
  s.input = inputOf(f);
  return s;
}

/** A record of `duration` s: input every step, snapshots on the 60 Hz grid and at the end. */
function synth(duration: number, at: (t: number) => Frame): ReplayRecord {
  const steps = Math.round(duration / DT);
  const inputs: InputRun[] = [];
  const snapshots: VehicleState[] = [stateOf(0, at(0))];
  for (let k = 1; k <= steps; k++) {
    // The input of step k is held from (k - 1)·dt; the state it produces is at k·dt.
    appendInput(inputs, inputOf(at((k - 1) * DT)));
    if (isSnapshotStep(k) || k === steps) snapshots.push(stateOf(k, at(k * DT)));
  }
  return {
    header: {
      scenarioId: 'synthetic',
      scenarioFormatVersion: SCENARIO_FORMAT_VERSION,
      physicsStep: DT,
      start: {
        road: 'pad',
        station: 0,
        offset: 0,
        relativeHeading: 0,
        speed: 20,
        gear: 3,
        aids: { abs: true, tcs: false, esc: false },
        driverMayChangeAids: false,
      },
    },
    inputs,
    snapshots,
    events: [],
    end: { reason: 'timeLimit', time: steps * DT, step: steps },
  };
}

function events(duration: number, at: (t: number) => Frame, options?: CoachEventOptions) {
  return detectEvents(synth(duration, at), options);
}

const kinds = (list: readonly CoachEvent[]) => list.map((e) => e.kind);
const ofKind = <K extends CoachEvent['kind']>(list: readonly CoachEvent[], kind: K) =>
  list.filter((e): e is Extract<CoachEvent, { kind: K }> => e.kind === kind);

/** A left turn whose rear lets go at 1 s: body slip grows to -8° by 1.5 s (tail out right). */
function rearSkidLeft(t: number): Frame {
  const slip = t < 1 ? 0 : -Math.min(8, ((t - 1) / 0.5) * 8) * DEG;
  return { steer: 0.1, slip, yawRate: 0.5, front: 0.9, rear: 1 };
}

describe('skid onset (spec 8.2)', () => {
  const frontSkid = (f: Frame) => (): Frame => ({
    steer: 0.2,
    yawShare: 0.5,
    front: 0.97,
    ...f,
  });

  it('finds a front-wheel skid: front axle saturated, yaw rate 50 % short of the target', () => {
    const found = events(0.5, frontSkid({}));
    expect(kinds(found)).toEqual(['skidOnset']);
    expect(found[0]).toMatchObject({ type: 'front', direction: 1, skid: 0 });
    // The first snapshot after the start.
    expect(found[0]?.step).toBe(17);
  });

  it('gives a front-wheel skid in a right turn the direction -1', () => {
    const found = events(0.5, frontSkid({ steer: -0.2 }));
    expect(found[0]).toMatchObject({ type: 'front', direction: -1 });
  });

  it('uses its own uncapped yaw rate target, not the ESC-capped sensor', () => {
    // With ESC on, the sensor target is capped near the yaw rate the car manages.
    const found = events(0.5, frontSkid({ sensorTarget: 0.5 * targetOf({ steer: 0.2 }) }));
    expect(found[0]).toMatchObject({ type: 'front', direction: 1 });
  });

  it('finds a front-wheel skid on a locked front wheel whose friction use has fallen to 0.91', () => {
    const found = events(0.5, frontSkid({ front: 0.91, frontSlipRatio: -1 }));
    expect(found[0]).toMatchObject({ type: 'front', direction: 1 });
  });

  it.each<[string, Frame]>([
    ['the front axle is at 0.94 friction use', { front: 0.94 }],
    ['the front wheels are just under their peak slip', { front: 0.94, frontSlipRatio: -0.09 }],
    ['the yaw rate is only 12.5 % short', { yawShare: 0.875 }],
    ['the yaw rate is above the target', { yawShare: 1.25 }],
    ['the driver asks for no yaw (a straight-line stop)', { steer: 0.005, yawShare: 0 }],
    ['the driver asks for no yaw on locked wheels', { steer: 0, frontSlipRatio: -1 }],
    ['the car is slower than 3 m/s', { speed: 2 }],
  ])('finds no front-wheel skid when %s', (_, f) => {
    expect(events(0.5, frontSkid(f))).toEqual([]);
  });

  it('finds a rear-wheel skid once the body slip passes 4° and grows', () => {
    const found = events(2, rearSkidLeft);
    expect(kinds(found)).toEqual(['skidOnset']);
    const onset = found[0];
    expect(onset).toMatchObject({ type: 'rear', direction: 1 });
    // 4° is reached at 1.25 s; the first snapshot past it.
    expect(onset?.time).toBeGreaterThan(1.25);
    expect(onset?.time).toBeLessThan(1.25 + 1 / 60 + DT);
  });

  it('gives a rear-wheel skid with the tail out to the left the direction -1', () => {
    const found = events(2, (t) => ({ ...rearSkidLeft(t), slip: -(rearSkidLeft(t).slip ?? 0) }));
    expect(found[0]).toMatchObject({ type: 'rear', direction: -1 });
  });

  it.each<[string, (t: number) => Frame]>([
    ['the body slip stays at 3.9°', (t) => ({ ...rearSkidLeft(t), slip: -Math.min(3.9, t) * DEG })],
    ['the body slip is 5° but not growing', () => ({ slip: -5 * DEG, rear: 1 })],
    ['the car slides backwards', (t) => ({ ...rearSkidLeft(t), vx: -20 })],
    ['the car is slower than 3 m/s', (t) => ({ ...rearSkidLeft(t), speed: 2 })],
  ])('finds no rear-wheel skid when %s', (_, at) => {
    expect(events(2, at)).toEqual([]);
  });
});

describe('recovery (spec 8.2)', () => {
  /** The rear skid of `rearSkidLeft`, then body slip and both axles back down from 2 s. */
  const recovering =
    (slipDeg: number, front: number, rear: number) =>
    (t: number): Frame =>
      t < 2 ? rearSkidLeft(t) : { steer: 0, slip: -slipDeg * DEG, front, rear, yawRate: 0.1 };

  it('ends the skid when the body slip is under 2° and both axles under 0.9', () => {
    const found = events(2.5, recovering(1.5, 0.85, 0.85));
    // The state recovers at the 2 s snapshot, before the input of the next step changes.
    expect(kinds(found)).toEqual(['skidOnset', 'recovery']);
    const recovery = ofKind(found, 'recovery')[0];
    expect(recovery?.skid).toBe(0);
    expect(recovery?.peakBodySlipAngle).toBeCloseTo(8 * DEG, 6);
    expect(recovery?.duration).toBeCloseTo((recovery?.time ?? 0) - (found[0]?.time ?? 0), 9);
  });

  it.each<[string, number, number, number]>([
    ['the body slip is still 2.5°', 2.5, 0.85, 0.85],
    ['the rear axle is still at 0.95', 1.5, 0.85, 0.95],
    ['the front axle is still at 0.95', 1.5, 0.95, 0.85],
  ])('does not end the skid while %s', (_, slip, front, rear) => {
    expect(kinds(events(2.5, recovering(slip, front, rear)))).not.toContain('recovery');
  });
});

describe('overcorrection (spec 8.2)', () => {
  /** Rear skid left (tail right) from 1 s, recovered at 2 s, then a skid from `second` on. */
  const twoSkids =
    (second: number, sign: 1 | -1) =>
    (t: number): Frame => {
      if (t < 2) return rearSkidLeft(t);
      if (t < second) return { slip: 0, front: 0.5, rear: 0.5 };
      const slip = sign * Math.min(8, ((t - second) / 0.5) * 8) * DEG;
      return { slip, front: 0.9, rear: 1 };
    };

  it('finds an opposite skid within 3 s of recovery', () => {
    // Tail out right first (slip < 0), then out left (slip > 0): the other direction.
    const found = events(4.5, twoSkids(3.5, 1));
    const over = ofKind(found, 'overcorrection');
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({ skid: 1, previousSkid: 0 });
    const recovery = ofKind(found, 'recovery')[0];
    expect(over[0]?.sinceRecovery).toBeCloseTo((over[0]?.time ?? 0) - (recovery?.time ?? 0), 9);
    expect(ofKind(found, 'skidOnset')[1]).toMatchObject({ direction: -1, time: over[0]?.time });
  });

  it('ignores an opposite skid more than 3 s after recovery', () => {
    const found = events(6.5, twoSkids(5.5, 1));
    expect(ofKind(found, 'skidOnset')).toHaveLength(2);
    expect(kinds(found)).not.toContain('overcorrection');
  });

  it('ignores a second skid in the same direction', () => {
    const found = events(4.5, twoSkids(3.5, -1));
    expect(ofKind(found, 'skidOnset')).toHaveLength(2);
    expect(kinds(found)).not.toContain('overcorrection');
  });

  it('counts a fishtail that swings across without recovering', () => {
    // Slip -8° at 1.5 s, then swings straight to +8° by 2.5 s with the rear axle saturated.
    const found = events(3, (t) =>
      t < 1.5 ? rearSkidLeft(t) : { slip: (-8 + 16 * Math.min(1, t - 1.5)) * DEG, rear: 1 },
    );
    expect(kinds(found)).not.toContain('recovery');
    const over = ofKind(found, 'overcorrection');
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({ skid: 1, previousSkid: 0, sinceRecovery: 0 });
  });
});

describe('driver reaction (spec 8.2, 8.4)', () => {
  /** The rear skid of `rearSkidLeft` (onset just after 1.25 s) with the input from 1.5 s. */
  const reactAt =
    (input: Frame) =>
    (t: number): Frame =>
      t < 1.5 ? rearSkidLeft(t) : { ...rearSkidLeft(t), ...input };

  it('times the first input change after onset and calls a counter-steer correct', () => {
    const found = events(2, reactAt({ steer: -0.05 }));
    const onset = ofKind(found, 'skidOnset')[0];
    const reaction = ofKind(found, 'reaction')[0];
    expect(reaction).toMatchObject({ skid: 0, first: true, correct: true });
    expect(reaction?.changes).toEqual([{ channel: 'steer', delta: expect.closeTo(-0.15, 4) }]);
    // The input of step 1501 is the first one held from 1.5 s.
    expect(reaction?.step).toBe(1501);
    expect(reaction?.reactionTime).toBeCloseTo(1.501 - (onset?.time ?? 0), 9);
  });

  it.each<[string, Frame, boolean]>([
    ['steering further into the rotation', { steer: 0.2 }, false],
    ['braking', { brake: 0.5 }, false],
    ['adding throttle', { throttle: 0.6 }, false],
    ['counter-steering while braking', { steer: -0.05, brake: 0.5 }, false],
    ['easing off the throttle', { throttle: 0 }, true],
  ])('classifies %s in a rear-wheel skid', (_, input, correct) => {
    // The throttle is at 0.4 through the skid, so easing off is a change.
    const at = (t: number): Frame => ({
      ...rearSkidLeft(t),
      throttle: 0.4,
      ...(t < 1.5 ? {} : input),
    });
    expect(ofKind(events(2, at), 'reaction')[0]?.correct).toBe(correct);
  });

  it('calls unwinding correct and adding lock wrong in a front-wheel skid', () => {
    const front =
      (steer: number) =>
      (t: number): Frame => ({
        steer: t < 0.3 ? 0.2 : steer,
        yawShare: 0.5,
        front: 0.97,
      });
    expect(ofKind(events(0.5, front(0.1)), 'reaction')[0]?.correct).toBe(true);
    expect(ofKind(events(0.5, front(0.3)), 'reaction')[0]?.correct).toBe(false);
  });

  /**
   * A front-wheel skid (axle saturated from `from` s, yaw at 60 % of the target) under the given
   * steering.
   */
  const understeer =
    (steer: (t: number) => number, from = 0) =>
    (t: number): Frame => ({ steer: steer(t), yawShare: 0.6, front: t < from ? 0.5 : 0.97 });
  /** Keyboard steering: ramps at 1/0.75 per s toward `range`, released at `release` s. */
  const keyboard =
    (range: number, release: number, frames = false) =>
    (t: number) => {
      // The browser samples the keyboard once per 60 Hz frame; the worker holds it between frames.
      const at = frames ? Math.floor(t * 60) / 60 : t;
      const held = Math.min(range, at / 0.75);
      if (at < release) return held;
      const peak = Math.min(range, release / 0.75);
      return Math.max(0, peak - (at - release) / 0.25);
    };

  it.each([
    ['every step', false],
    ['once per 60 Hz frame', true],
  ])('ignores a keyboard ramp under way at onset and times the release (input %s)', (_, frames) => {
    const found = events(1, understeer(keyboard(0.3, 0.5, frames), 0.1));
    const onset = ofKind(found, 'skidOnset')[0];
    // The onset comes while the turn key is still ramping the steering (0.3 at 0.225 s).
    expect(onset?.time).toBeGreaterThanOrEqual(0.1);
    expect(onset?.time).toBeLessThan(0.12);
    const reactions = ofKind(found, 'reaction');
    expect(reactions).toHaveLength(1);
    expect(reactions[0]).toMatchObject({ first: true, correct: true });
    expect(reactions[0]?.changes[0]?.channel).toBe('steer');
    expect(reactions[0]?.changes[0]?.delta).toBeLessThan(0);
    // Released at 0.5 s; past 0.02 of unwinding 16 ms later (one more frame when sampled).
    expect(reactions[0]?.time).toBeGreaterThan(0.5);
    expect(reactions[0]?.time).toBeLessThan(0.5 + 0.02 * 0.25 + 1 / 60 + 2 * DT);
  });

  it('measures a key released mid-ramp from the steering it had reached', () => {
    const found = events(1, understeer(keyboard(1, 0.2), 0.1));
    const reaction = ofKind(found, 'reaction');
    expect(reaction).toHaveLength(1);
    expect(reaction[0]).toMatchObject({ first: true, correct: true });
    expect(reaction[0]?.time).toBeLessThanOrEqual(0.2 + 0.02 * 0.25 + 2 * DT);
  });

  it('reports no reaction for a ramp under way at onset that stops within the reaction time', () => {
    // The turn key stays held; the ramp reaches 0.3 at 0.225 s, inside the 0.7 s grace.
    expect(kinds(events(1, understeer(keyboard(0.3, Infinity), 0.1)))).toEqual(['skidOnset']);
  });

  it('calls a turn key held to full lock past the reaction time a wrong reaction', () => {
    // Skid from the start, full lock at 0.75 s (past the 0.7 s grace), released at 0.9 s.
    const found = events(1.2, understeer(keyboard(1, 0.9), 0));
    const onset = ofKind(found, 'skidOnset')[0]?.time ?? 0;
    const grace = COACH_EVENT_THRESHOLDS.reactionGrace;
    const reactions = ofKind(found, 'reaction');
    expect(reactions.map((r) => [r.first, r.correct])).toEqual([
      [true, false],
      [false, true],
    ]);
    // Added lock: 0.02 of travel past the grace, at 1/0.75 per s.
    expect(reactions[0]?.changes).toEqual([{ channel: 'steer', delta: expect.any(Number) }]);
    expect(reactions[0]?.changes[0]?.delta).toBeGreaterThan(0);
    expect(reactions[0]?.time).toBeGreaterThan(onset + grace);
    expect(reactions[0]?.time).toBeLessThan(onset + grace + 0.02 * 0.75 + 2 * DT);
    // The release is the first correct input, measured from full lock: 0.02 of unwinding at 4
    // per s takes 5 ms.
    expect(reactions[1]?.changes[0]?.delta).toBeLessThan(-0.02);
    expect(reactions[1]?.changes[0]?.delta).toBeGreaterThan(-0.03);
    expect(reactions[1]?.step).toBeGreaterThan(900);
    expect(reactions[1]?.step).toBeLessThanOrEqual(907);
  });

  it('calls a steady turn-in going on past the reaction time a wrong reaction', () => {
    // A wheel turned in at 0.5 per s from 0 s to 0.5 (1 s): 0.45 of travel after onset.
    const found = events(
      1.2,
      understeer((t) => Math.min(0.5, 0.5 * t), 0.1),
    );
    const onset = ofKind(found, 'skidOnset')[0]?.time ?? 0;
    const grace = COACH_EVENT_THRESHOLDS.reactionGrace;
    const reactions = ofKind(found, 'reaction');
    expect(reactions).toHaveLength(1);
    expect(reactions[0]).toMatchObject({ first: true, correct: false });
    expect(reactions[0]?.changes[0]?.delta).toBeGreaterThan(0);
    expect(reactions[0]?.time).toBeGreaterThan(onset + grace);
    expect(reactions[0]?.time).toBeLessThan(onset + grace + 0.02 / 0.5 + 2 * DT);
  });

  describe('a noisy gamepad stick through the onset', () => {
    /** Stick at `held`, jittering by 0.005 either way every 4 ms (under the 0.02 threshold). */
    const noisy = (held: (t: number) => number) => (t: number) =>
      held(t) + (Math.floor(t / 0.004) % 2 === 0 ? 0.005 : -0.005);

    it('reports no reaction while the stick only jitters', () => {
      expect(
        kinds(
          events(
            1,
            understeer(
              noisy(() => 0.2),
              0.1,
            ),
          ),
        ),
      ).toEqual(['skidOnset']);
    });

    it('does not excuse added lock within the reaction time', () => {
      // More lock at 0.3 s, inside the grace: the jitter's reversals already set the baseline.
      const found = events(
        1,
        understeer(
          noisy((t) => (t < 0.3 ? 0.2 : 0.3)),
          0.1,
        ),
      );
      const reactions = ofKind(found, 'reaction');
      expect(reactions[0]).toMatchObject({ first: true, correct: false });
      expect(reactions[0]?.time).toBeGreaterThan(0.3);
      expect(reactions[0]?.time).toBeLessThan(0.3 + 2 * DT);
    });

    it('times an unwind as the reaction', () => {
      const found = events(
        1,
        understeer(
          noisy((t) => (t < 0.7 ? 0.2 : 0.1)),
          0.1,
        ),
      );
      const reactions = ofKind(found, 'reaction');
      expect(reactions).toHaveLength(1);
      expect(reactions[0]).toMatchObject({ first: true, correct: true });
      expect(reactions[0]?.time).toBeGreaterThan(0.7);
      expect(reactions[0]?.time).toBeLessThan(0.7 + 2 * DT);
    });
  });

  it('reports the first correct input after a wrong first move', () => {
    // Steering 0.2, more lock at 0.3 s (wrong), unwound to 0.1 at 0.6 s (correct).
    const found = events(
      1,
      understeer((t) => (t < 0.3 ? 0.2 : t < 0.6 ? 0.3 : 0.1)),
    );
    const onset = ofKind(found, 'skidOnset')[0];
    const reactions = ofKind(found, 'reaction');
    expect(reactions.map((r) => [r.first, r.correct])).toEqual([
      [true, false],
      [false, true],
    ]);
    expect(reactions[0]?.step).toBe(301);
    expect(reactions[1]?.step).toBe(601);
    expect(reactions[1]?.reactionTime).toBeCloseTo(0.601 - (onset?.time ?? 0), 9);
    expect(reactions[1]?.changes).toEqual([{ channel: 'steer', delta: expect.closeTo(-0.2, 4) }]);
  });

  it('reports nothing more once a correct reaction is found', () => {
    const found = events(
      1,
      understeer((t) => (t < 0.3 ? 0.2 : t < 0.6 ? 0.1 : 0.4)),
    );
    expect(ofKind(found, 'reaction').map((r) => r.correct)).toEqual([true]);
  });

  it('ignores changes under the thresholds (steer 0.02, pedals 0.1)', () => {
    expect(kinds(events(2, reactAt({ steer: 0.1 - 0.019, brake: 0.09 })))).not.toContain(
      'reaction',
    );
  });

  it('reports only the first reaction of a skid', () => {
    const found = events(2, (t) =>
      t < 1.5 ? rearSkidLeft(t) : { ...rearSkidLeft(t), steer: t < 1.7 ? -0.05 : 0.3 },
    );
    expect(ofKind(found, 'reaction')).toHaveLength(1);
  });

  it('uses the drill rule when one is given', () => {
    const found = events(2, reactAt({ steer: -0.05 }), { reactionRule: () => false });
    expect(ofKind(found, 'reaction')[0]?.correct).toBe(false);
  });

  it('applies the official technique in the default rule', () => {
    const base = {
      type: 'rear' as const,
      direction: 1 as const,
      inputAtOnset: {
        steer: 0,
        throttle: 0,
        brake: 0,
        handbrake: false,
        aids: { abs: true, tcs: true, esc: true },
      },
    };
    expect(classifyReaction({ ...base, changes: [{ channel: 'steer', delta: -0.1 }] })).toBe(true);
    expect(classifyReaction({ ...base, changes: [{ channel: 'brake', delta: -0.5 }] })).toBe(true);
    expect(classifyReaction({ ...base, changes: [{ channel: 'steer', delta: 0.1 }] })).toBe(false);
    expect(classifyReaction({ ...base, changes: [{ channel: 'brake', delta: 0.5 }] })).toBe(false);
  });

  it('calls taking back a counter-steer in a rear skid right, not steering into it (R44)', () => {
    const base = {
      direction: 1 as const,
      inputAtOnset: {
        steer: -0.1,
        throttle: 0,
        brake: 0,
        handbrake: false,
        aids: { abs: true, tcs: true, esc: false },
      },
      changes: [{ channel: 'steer' as const, delta: 0.05 }],
    };
    const easing = { slipGrowing: false };
    // Nose swinging left, the slide no longer growing: unwinding a right-hand counter-steer, the
    // wheel still right or straight.
    expect(classifyReaction({ ...base, ...easing, type: 'rear', steer: -0.05 })).toBe(true);
    expect(classifyReaction({ ...base, ...easing, type: 'rear', steer: 0 })).toBe(true);
    // Past straight, toward the swing: steering into the skid.
    expect(classifyReaction({ ...base, ...easing, type: 'rear', steer: 0.01 })).toBe(false);
    // Letting go of the counter-steer while the slide still grows: wrong.
    expect(classifyReaction({ ...base, slipGrowing: true, type: 'rear', steer: -0.05 })).toBe(
      false,
    );
    // Without the steering or the slide's trend, every move toward the swing is wrong, as before.
    expect(classifyReaction({ ...base, type: 'rear' })).toBe(false);
    expect(classifyReaction({ ...base, type: 'rear', steer: -0.05 })).toBe(false);
    // A front skid: more lock toward the turn is wrong wherever the wheel is.
    expect(classifyReaction({ ...base, ...easing, type: 'front', steer: -0.05 })).toBe(false);
  });

  it('judges the slide growing over about 50 ms, so a one-sample plateau is not easing', () => {
    const d = DEG;
    expect(slipStillGrowing([-4 * d, -5 * d, -5.1 * d, -5.1 * d])).toBe(true);
    expect(slipStillGrowing([-6 * d, -5.5 * d, -5 * d, -4.5 * d])).toBe(false);
    expect(slipStillGrowing([-4 * d])).toBe(false);
  });

  it('finds a counter-steer held at onset and taken back as the car straightens correct', () => {
    // The driver counter-steers before the slip reaches 4°, then straightens the wheel as the
    // slip goes: the first change after onset is toward the swing, the wheel still turned right.
    const found = events(2, (t) => {
      const frame = rearSkidLeft(t);
      if (t < 1.2) return frame;
      return { ...frame, steer: t < 1.6 ? -0.15 : -0.05 };
    });
    const reaction = ofKind(found, 'reaction')[0];
    expect(reaction?.changes).toEqual([{ channel: 'steer', delta: expect.closeTo(0.1, 4) }]);
    expect(reaction).toMatchObject({ first: true, correct: true });
    // The same move while the slip still grows (until 1.5 s) lets go too early: wrong.
    const early = events(2, (t) => {
      const frame = rearSkidLeft(t);
      if (t < 1.2) return frame;
      return { ...frame, steer: t < 1.4 ? -0.15 : -0.05 };
    });
    expect(ofKind(early, 'reaction')[0]).toMatchObject({ first: true, correct: false });
  });
});

describe('a slide that grows again after a correct reaction (R44)', () => {
  /**
   * `rearSkidLeft` to -8° at 1.5 s, easing to -5° by 1.8 s, then growing again to `regrow`° by
   * 2.2 s (tail out right throughout: a skid to the left, direction +1).
   */
  const slideAt = (t: number, regrow: number): number => {
    if (t < 1.5) return rearSkidLeft(t).slip ?? 0;
    if (t < 1.8) return -(8 - ((t - 1.5) / 0.3) * 3) * DEG;
    if (t < 2.2) return -(5 + ((t - 1.8) / 0.4) * (regrow - 5)) * DEG;
    return -regrow * DEG;
  };
  /** Counter-steer at 1.5 s, steering into the swing at 2.0 s, counter-steer again at 2.3 s. */
  const steerAt = (t: number): number => (t < 1.5 ? 0.1 : t < 2.0 ? -0.05 : t < 2.3 ? 0.3 : -0.2);
  const run = (regrow: number) =>
    ofKind(
      events(2.6, (t) => ({ ...rearSkidLeft(t), slip: slideAt(t, regrow), steer: steerAt(t) })),
      'reaction',
    );

  it('opens a new reaction window: the next move is judged, then the first correct one', () => {
    const reactions = run(9);
    expect(reactions.map((r) => [r.first, r.correct])).toEqual([
      [true, true],
      [false, false],
      [false, true],
    ]);
    // Steering into the swing at 2.0 s, then counter-steering at 2.3 s; all one skid.
    expect(reactions[1]?.step).toBe(2001);
    expect(reactions[2]?.step).toBe(2301);
    expect(new Set(reactions.map((r) => r.skid))).toEqual(new Set([0]));
  });

  it('does not reopen for growth within 1°, so the steering after it is not judged again', () => {
    expect(run(5.9).map((r) => [r.first, r.correct])).toEqual([[true, true]]);
  });

  it('does not reopen for a slide that swings across: that is an overcorrection', () => {
    // From -5° the tail swings out the other way, to +6° by 2.2 s (a fishtail, a new skid).
    const found = events(2.6, (t) => ({
      ...rearSkidLeft(t),
      slip: slideAt(t, -6),
      steer: steerAt(t),
    }));
    const first = ofKind(found, 'reaction').filter((r) => r.skid === 0);
    expect(first.map((r) => [r.first, r.correct])).toEqual([[true, true]]);
    expect(ofKind(found, 'overcorrection')).toHaveLength(1);
  });
});

describe('pumping (spec 8.2)', () => {
  /**
   * Braking from 0.2 s with ABS active whenever the pedal is down; `pattern` gives the pedal as a
   * function of time.
   */
  const stop =
    (pattern: (t: number) => number, abs = true) =>
    (t: number): Frame => {
      const brake = pattern(t);
      return { brake, abs, absActive: abs && brake > 0.5, front: 0.9, rear: 0.9, speed: 15 };
    };
  /** Pedal down from 0.2 s, released for 0.2 s every `period` s, `count` times. */
  const pumps = (period: number, count: number) => (t: number) => {
    if (t < 0.2) return 0;
    const k = Math.floor((t - 0.2) / period);
    const phase = (t - 0.2) % period;
    return k < count && phase > period - 0.2 ? 0 : 1;
  };

  it('finds the brake released and reapplied twice within 2 s during an ABS stop', () => {
    const found = events(3, stop(pumps(0.6, 2)));
    expect(kinds(found)).toEqual(['pumping']);
    expect(found[0]).toMatchObject({ reapplies: 2 });
    // The second reapplication: 0.2 + 2 × 0.6 s.
    expect(found[0]?.time).toBeCloseTo(1.4, 2);
  });

  it('gives one event per two reapplications', () => {
    expect(kinds(events(4, stop(pumps(0.5, 5))))).toEqual(['pumping', 'pumping']);
  });

  it.each<[string, (t: number) => Frame]>([
    ['the driver presses and holds', stop(() => 1)],
    ['the brake is reapplied once', stop(pumps(0.6, 1))],
    ['the reapplications are 2.1 s apart', stop(pumps(2.1, 2))],
    ['ABS is switched off (pumping is the technique without ABS)', stop(pumps(0.6, 2), false)],
    ['ABS never acted (light pumping)', (t) => ({ ...stop(pumps(0.6, 2))(t), absActive: false })],
    ['the car is slower than 3 m/s', (t) => ({ ...stop(pumps(0.6, 2))(t), speed: 2 })],
    ['the pedal only dips to 0.2', stop((t) => Math.max(0.2, pumps(0.6, 2)(t)))],
  ])('finds no pumping when %s', (_, at) => {
    expect(events(5, at)).toEqual([]);
  });
});

describe('CoachEventDetector', () => {
  it('finds the same events fed live as from the encoded and decoded record', () => {
    const at = (t: number): Frame =>
      t < 1.5 ? rearSkidLeft(t) : { ...rearSkidLeft(t), steer: -0.05, brake: 0.3 };
    const record = synth(2, at);
    const live = new CoachEventDetector(DT);
    let k = 0;
    for (const run of record.inputs) {
      for (let i = 0; i < run.stepCount; i++) live.addInput(run.input);
      k += run.stepCount;
    }
    expect(k).toBe(record.end.step);
    // Fed out of order on purpose above: the detector refuses a snapshot it has no inputs for.
    expect(() => live.addSnapshot(record.snapshots[1] as VehicleState)).toThrow(RangeError);

    const stepwise = new CoachEventDetector(DT);
    const returned: CoachEvent[] = [];
    let s = 0;
    const feed = (step: number) => {
      while ((record.snapshots[s]?.step ?? -1) === step) {
        returned.push(...stepwise.addSnapshot(record.snapshots[s] as VehicleState));
        s++;
      }
    };
    feed(0);
    let step = 0;
    for (const run of record.inputs) {
      for (let i = 0; i < run.stepCount; i++) {
        returned.push(...stepwise.addInput(run.input));
        feed(++step);
      }
    }
    expect(returned).toEqual(stepwise.events);
    expect(kinds(returned)).toEqual(['skidOnset', 'reaction']);

    const decoded = decodeReplay(encodeReplay(record, { snapshotPrecision: 8 }));
    if (!decoded.ok) throw new Error(decoded.error.message);
    expect(detectEvents(decoded.record)).toEqual(stepwise.events);
  });

  it('takes threshold overrides', () => {
    const found = events(2, rearSkidLeft, {
      thresholds: { rearBodySlipAngle: 10 * DEG },
    });
    expect(found).toEqual([]);
    expect(COACH_EVENT_THRESHOLDS.rearBodySlipAngle).toBeCloseTo(4 * DEG, 12);
  });
});
