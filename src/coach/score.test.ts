import { describe, expect, it } from 'vitest';
import { keyboardSteerRange } from '../input/mapping';
import { INPUT_TUNING } from '../input/tuning';
import type { DriverInput, VehicleState } from '../physics/types';
import { degreesToRadians } from '../physics/units';
import { createVehicleState } from '../physics/vehicle';
import { tinyScenario } from '../scenarios/examples/tiny';
import type { Scenario, ScoringHooks, TechniqueCheckId } from '../scenarios/types';
import { isSnapshotStep } from '../worker/recorder';
import type { CoachEvent } from './events';
import { appendInput, type InputRun, type ReplayRecord } from './replay';
import {
  SCORE_COMPONENT_IDS,
  SCORE_WEIGHTS,
  outcomeForEnd,
  scoreRun,
  validateWeights,
  type ScoreBreakdown,
  type ScoreOptions,
} from './score';

const DT = 0.001;
const DEG = degreesToRadians(1);

/** What a synthetic trace sets at time t. */
interface Frame {
  steer?: number;
  throttle?: number;
  brake?: number;
  abs?: boolean;
  /** m/s, default 14 */
  speed?: number;
  slip?: number;
  /** Slip ratio of every wheel in contact (default 0). */
  wheelSlip?: number;
  /** Slip ratio of the front wheels (overrides `wheelSlip` there). */
  frontSlip?: number;
  /** Front axle friction use, 0..1 (default 0). */
  frontUse?: number;
  collision?: boolean;
  /** TCS switched on and acting (cutting torque or braking a wheel). */
  tcsActive?: boolean;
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

/**
 * A record of `duration` s on the tiny scenario's straight (world -Z from the origin, station =
 * distance travelled): input every step, snapshots on the 60 Hz grid and at the end.
 */
function synth(duration: number, at: (t: number) => Frame): ReplayRecord {
  const steps = Math.round(duration / DT);
  const inputs: InputRun[] = [];
  let z = 0;
  const stateOf = (step: number, f: Frame): VehicleState => {
    const s = createVehicleState();
    s.step = step;
    s.time = step * DT;
    s.speed = f.speed ?? 14;
    s.velocity = { x: s.speed, y: 0, z: 0 };
    s.position = { x: 0, y: 0.5, z };
    s.bodySlipAngle = f.slip ?? 0;
    s.wheels.forEach((w, i) => {
      w.inContact = true;
      w.surface = 'packedSnow';
      w.slipRatio = i < 2 ? (f.frontSlip ?? f.wheelSlip ?? 0) : (f.wheelSlip ?? 0);
    });
    s.frontFrictionUse = f.frontUse ?? 0;
    s.collision = f.collision ?? false;
    s.aids.tcs.enabled = f.tcsActive ?? false;
    s.aids.tcs.active = f.tcsActive ?? false;
    s.input = inputOf(f);
    return s;
  };
  const snapshots: VehicleState[] = [stateOf(0, at(0))];
  for (let k = 1; k <= steps; k++) {
    const f = at((k - 1) * DT);
    appendInput(inputs, inputOf(f));
    z -= (f.speed ?? 14) * DT;
    if (isSnapshotStep(k) || k === steps) snapshots.push(stateOf(k, at(k * DT)));
  }
  return {
    header: {
      scenarioId: 'synthetic',
      scenarioFormatVersion: tinyScenario.formatVersion,
      physicsStep: DT,
      start: { ...tinyScenario.start, station: 0, offset: 0 },
    },
    inputs,
    snapshots,
    events: [],
    end: { reason: 'timeLimit', time: steps * DT, step: steps },
  };
}

/** The tiny scenario as a drill scoring `checks`, safe speed 15 m/s over stations 0 to 100. */
function drill(checks: TechniqueCheckId[], hooks: Partial<ScoringHooks> = {}): Scenario {
  return {
    ...tinyScenario,
    scoring: {
      safeSpeed: 15,
      safeSpeedZone: { road: 'main', stationStart: 0, stationEnd: 100 },
      techniqueChecks: checks,
      referenceTraceId: null,
      ...hooks,
    },
  };
}

/** Writes a breakdown to the test output, as the validation tests do. */
function print(name: string, score: ScoreBreakdown | null): void {
  const parts = score?.components.map((c) => `${c.id} ${c.points.toFixed(1)}/${c.weight}`);
  process.stdout.write(`score, ${name}: ${score?.total.toFixed(1)} (${parts?.join(', ')})\n`);
}

const step = (t: number) => Math.round(t / DT);
const component = (score: ScoreBreakdown | null, id: (typeof SCORE_COMPONENT_IDS)[number]) =>
  score?.components.find((c) => c.id === id)?.fraction;
const check = (score: ScoreBreakdown | null, id: TechniqueCheckId) =>
  score?.techniqueChecks.find((c) => c.id === id);

function onset(t: number, skid: number, type: 'front' | 'rear', direction: 1 | -1): CoachEvent {
  return { kind: 'skidOnset', time: t, step: step(t), skid, type, direction };
}
function recovery(t: number, skid: number, since: number, peakDeg: number): CoachEvent {
  return {
    kind: 'recovery',
    time: t,
    step: step(t),
    skid,
    duration: t - since,
    peakBodySlipAngle: peakDeg * DEG,
  };
}
function reaction(
  t: number,
  skid: number,
  since: number,
  correct: boolean,
  changes: { channel: 'steer' | 'throttle' | 'brake'; delta: number }[],
  first = true,
): CoachEvent {
  return {
    kind: 'reaction',
    time: t,
    step: step(t),
    skid,
    reactionTime: t - since,
    first,
    changes,
    correct,
  };
}

const REAR_SKID_CHECKS: TechniqueCheckId[] = [
  'easeOffInSkid',
  'brakeReleasedInRearSkid',
  'steerTowardIntendedPath',
  'straightenAsCarRecovers',
];

describe('weights (W12, spec 8.4)', () => {
  it('are those of W12 and sum to 100, technique first and outcome last', () => {
    expect(SCORE_WEIGHTS).toEqual({
      technique: 30,
      prevention: 25,
      reactionTime: 15,
      smoothness: 15,
      overcorrection: 10,
      outcome: 5,
    });
    expect(() => validateWeights(SCORE_WEIGHTS)).not.toThrow();
    const sorted = [...SCORE_COMPONENT_IDS].sort((a, b) => SCORE_WEIGHTS[b] - SCORE_WEIGHTS[a]);
    expect(sorted[0]).toBe('technique');
    expect(sorted[sorted.length - 1]).toBe('outcome');
  });

  it('refuses drill weights that do not sum to 100 or are negative', () => {
    expect(() => validateWeights({ ...SCORE_WEIGHTS, outcome: 10 })).toThrow(RangeError);
    expect(() => validateWeights({ ...SCORE_WEIGHTS, outcome: -5, technique: 40 })).toThrow(
      RangeError,
    );
    const record = synth(1, () => ({}));
    expect(() =>
      scoreRun(drill(['noAbsPumping']), record, 'completed', {
        weights: { ...SCORE_WEIGHTS, outcome: 6 },
      }),
    ).toThrow(RangeError);
  });

  it('applies a drill’s own weights', () => {
    const record = synth(1, () => ({}));
    const weights = { ...SCORE_WEIGHTS, outcome: 0, technique: 35 };
    const score = scoreRun(drill(['noAbsPumping']), record, 'failed', { weights, events: [] });
    expect(score?.total).toBeCloseTo(100, 9);
  });
});

describe('scoreRun basics', () => {
  it('returns null in free drive (no scoring hooks)', () => {
    const record = synth(1, () => ({}));
    expect(scoreRun({ ...tinyScenario, scoring: null }, record, 'completed')).toBeNull();
  });

  it('gives 100 to a quiet run at the safe speed that completes, with no skid', () => {
    const record = synth(3, () => ({}));
    const score = scoreRun(drill(['easeOffInSkid', 'noAbsPumping']), record, 'completed');
    expect(score?.total).toBeCloseTo(100, 9);
    expect(score?.techniqueChecks.map((c) => c.exercised)).toEqual([false, false]);
    expect(score?.components.map((c) => c.points)).toEqual(
      SCORE_COMPONENT_IDS.map((id) => SCORE_WEIGHTS[id]),
    );
  });

  it('maps an end reason to the drill’s outcome', () => {
    const rules = tinyScenario.run;
    expect(outcomeForEnd(rules, 'stopped')).toBe('completed');
    expect(outcomeForEnd(rules, 'leftRoad')).toBe('failed');
    expect(outcomeForEnd(rules, 'collision')).toBe('failed');
    expect(outcomeForEnd(rules, 'timeLimit')).toBe('failed');
    expect(outcomeForEnd(rules, 'recordLimit')).toBe('failed');
    expect(outcomeForEnd(rules, 'somethingElse')).toBeNull();
    const twoLines = {
      ...rules,
      endConditions: [
        { kind: 'crossedLine' as const, marker: 'a', outcome: 'completed' as const },
        { kind: 'crossedLine' as const, marker: 'b', outcome: 'failed' as const },
      ],
    };
    expect(outcomeForEnd(twoLines, 'crossedLine')).toBeNull();
  });
});

describe('technique outranks survival (issue #46, Done when)', () => {
  // A rear-wheel skid to the left at 1 s (tail out to the right, nose swinging left).
  const correctRun = synth(4, (t) => ({
    steer: t < 1.4 ? 0.1 : t < 2.2 ? -0.05 : 0,
    throttle: t < 1.4 ? 0.3 : 0,
    slip: t >= 1 && t < 2.2 ? -6 * DEG : 0,
  }));
  const correctEvents: CoachEvent[] = [
    onset(1, 0, 'rear', 1),
    reaction(1.4, 0, 1, true, [
      { channel: 'steer', delta: -0.15 },
      { channel: 'throttle', delta: -0.3 },
    ]),
    recovery(2.2, 0, 1, 7),
  ];

  // Panic: brake slammed and more steering into the swing, then sawing at the wheel and stabbing
  // the brake; the car fishtails the other way and, by luck, stays on the road.
  const saw = (t: number) => (Math.floor((t - 1.2) / 0.3) % 2 === 0 ? 0.3 : -0.3);
  const panicRun = synth(4, (t) => ({
    steer: t < 1.2 ? 0.1 : saw(t),
    throttle: t < 1.2 ? 0.3 : 0,
    brake: t < 1.2 ? 0 : Math.floor((t - 1.2) / 0.4) % 2 === 0 ? 1 : 0,
    slip: t >= 1 && t < 2.5 ? -6 * DEG : t >= 2.5 && t < 3.5 ? 12 * DEG : 0,
  }));
  const panicEvents: CoachEvent[] = [
    onset(1, 0, 'rear', 1),
    reaction(1.2, 0, 1, false, [
      { channel: 'steer', delta: 0.2 },
      { channel: 'throttle', delta: -0.3 },
      { channel: 'brake', delta: 1 },
    ]),
    onset(2.5, 1, 'rear', -1),
    {
      kind: 'overcorrection',
      time: 2.5,
      step: step(2.5),
      skid: 1,
      previousSkid: 0,
      sinceRecovery: 0,
    },
    recovery(3.5, 1, 2.5, 12),
  ];

  const scenario = drill(REAR_SKID_CHECKS);

  it('a run with correct technique that leaves the road outscores a lucky panic run that stays on', () => {
    const correct = scoreRun(scenario, correctRun, 'failed', { events: correctEvents });
    const panic = scoreRun(scenario, panicRun, 'completed', { events: panicEvents });
    expect(correct).not.toBeNull();
    expect(panic).not.toBeNull();
    print('correct technique, left the road', correct);
    print('lucky panic, stayed on', panic);
    expect(component(correct, 'technique')).toBe(1);
    expect(component(correct, 'outcome')).toBe(0);
    expect(component(panic, 'technique')).toBeLessThan(0.5);
    expect(component(panic, 'outcome')).toBe(1);
    expect(component(panic, 'reactionTime')).toBe(0);
    expect(component(panic, 'overcorrection')).toBeLessThan(0.5);
    expect(component(panic, 'smoothness')).toBeLessThan(component(correct, 'smoothness') as number);
    expect(correct?.total).toBeCloseTo(95, 6);
    expect(panic?.total).toBeLessThan(50);
    expect(correct?.total).toBeGreaterThan((panic?.total ?? 0) + 40);
  });

  it('reports each skid for the post-run screen', () => {
    const panic = scoreRun(scenario, panicRun, 'completed', { events: panicEvents });
    expect(panic?.skids).toEqual([
      { skid: 0, type: 'rear', reactionTime: null, recovered: false, overcorrection: false },
      { skid: 1, type: 'rear', reactionTime: null, recovered: true, overcorrection: true },
    ]);
    expect(panic?.outcome).toBe('completed');
  });

  it('finds the same events itself when none are given (coach detectors on the record)', () => {
    const score = scoreRun(scenario, correctRun, 'failed');
    expect(score).not.toBeNull();
    expect(score?.total).toBeGreaterThanOrEqual(0);
    expect(score?.total).toBeLessThanOrEqual(100);
  });
});

describe('skid technique checks', () => {
  const quiet = synth(4, (t) => ({ steer: t < 1.4 ? 0.1 : -0.05 }));

  it('wrong first move put right earns half the credit', () => {
    const events: CoachEvent[] = [
      onset(1, 0, 'front', 1),
      reaction(1.2, 0, 1, false, [{ channel: 'steer', delta: 0.1 }]),
      reaction(1.6, 0, 1, true, [{ channel: 'steer', delta: -0.1 }], false),
      recovery(2, 0, 1, 1),
    ];
    const score = scoreRun(drill(['noAddedLockInUndersteer']), quiet, 'completed', { events });
    expect(check(score, 'noAddedLockInUndersteer')).toMatchObject({ score: 0.5, exercised: true });
    // Reaction time counts from onset to the first correct input: 0.6 s, under 0.75 s.
    expect(score?.skids[0]?.reactionTime).toBeCloseTo(0.6, 9);
    expect(component(score, 'reactionTime')).toBe(1);
  });

  it('added lock never unwound earns nothing; unwinding first earns full marks', () => {
    const wrong: CoachEvent[] = [
      onset(1, 0, 'front', -1),
      reaction(1.2, 0, 1, false, [{ channel: 'steer', delta: -0.1 }]),
    ];
    const right: CoachEvent[] = [
      onset(1, 0, 'front', -1),
      reaction(1.2, 0, 1, true, [{ channel: 'steer', delta: 0.1 }]),
    ];
    const s = drill(['noAddedLockInUndersteer']);
    expect(
      check(scoreRun(s, quiet, 'completed', { events: wrong }), 'noAddedLockInUndersteer')?.score,
    ).toBe(0);
    expect(
      check(scoreRun(s, quiet, 'completed', { events: right }), 'noAddedLockInUndersteer')?.score,
    ).toBe(1);
  });

  it('lock added later in a front skid, after a correct first reaction, earns half (R42)', () => {
    // Front skid to the left at 1 s, recovered at 3 s; the first reaction (1.2 s) lifts off.
    const events: CoachEvent[] = [
      onset(1, 0, 'front', 1),
      reaction(1.2, 0, 1, true, [{ channel: 'throttle', delta: -0.3 }]),
      recovery(3, 0, 1, 2),
    ];
    const s = drill(['noAddedLockInUndersteer']);
    const score = (steer: (t: number) => number) =>
      check(
        scoreRun(
          s,
          synth(4, (t) => ({ steer: steer(t), throttle: t < 1.2 ? 0.3 : 0 })),
          'completed',
          {
            events,
          },
        ),
        'noAddedLockInUndersteer',
      )?.score;
    // Wheel held where it was: full marks.
    expect(score(() => 0.1)).toBe(1);
    // Still turning in within the reaction grace (0.7 s), then held: what was under way, not added.
    expect(score((t) => 0.1 + 0.1 * Math.min(1, Math.max(0, (t - 1) / 0.5)))).toBe(1);
    // A small correction toward the turn (under `addedLockSteer`, 0.05) later: not added lock.
    expect(score((t) => (t < 2 ? 0.1 : 0.13))).toBe(1);
    // More lock wound on 1 s into the skid: half credit.
    expect(score((t) => (t < 2 ? 0.1 : 0.2))).toBe(0.5);
    // After the skid recovered, steering into the curve is driving, not added lock.
    expect(score((t) => (t < 3.1 ? 0.1 : 0.3))).toBe(1);
    // Unwinding (away from the turn) is never added lock.
    expect(score((t) => (t < 2 ? 0.1 : 0))).toBe(1);
  });

  it('a steering key held as the keyboard range widens with the car slowing adds no lock (R42)', () => {
    // Front skid to the left at 1 s, recovered at 3.5 s; the first reaction (1.2 s) lifts off and
    // the car slows from 75 to 55 km/h, so the keyboard range widens from about 0.48 to 0.67.
    const events: CoachEvent[] = [
      onset(1, 0, 'front', 1),
      reaction(1.2, 0, 1, true, [{ channel: 'throttle', delta: -0.3 }]),
      recovery(3.5, 0, 1, 2.5),
    ];
    const s = drill(['noAddedLockInUndersteer']);
    const speed = (t: number) => (75 - 20 * Math.min(1, Math.max(0, (t - 1.2) / 2))) / 3.6;
    const range = (t: number) => keyboardSteerRange(speed(t), INPUT_TUNING);
    expect(range(3.5) - range(1)).toBeGreaterThan(0.15);
    const score = (steer: (t: number) => number) =>
      check(
        scoreRun(
          s,
          synth(4, (t) => ({ steer: steer(t), throttle: t < 1.2 ? 0.3 : 0, speed: speed(t) })),
          'completed',
          { events },
        ),
        'noAddedLockInUndersteer',
      )?.score;
    // The left key held from before the skid: the steering follows the widening range.
    expect(score(range)).toBe(1);
    // The same widening with the wheel short of the keyboard range (a gamepad): added lock.
    expect(score((t) => range(t) - 0.1)).toBe(0.5);
    // The key held, then the wheel turned past the keyboard range (the gamepad took over): added.
    expect(score((t) => (t < 2 ? range(t) : range(t) + 0.1))).toBe(0.5);
  });

  it('brake released in a rear skid: released earns 1, held or applied earns 0', () => {
    const events = [onset(1, 0, 'rear', 1), recovery(2, 0, 1, 6)];
    const s = drill(['brakeReleasedInRearSkid']);
    const released = synth(3, (t) => ({ brake: t < 1.3 ? 0.6 : 0 }));
    const held = synth(3, (t) => ({ brake: t < 0.5 ? 0 : 0.6 }));
    const applied = synth(3, (t) => ({ brake: t < 1.3 ? 0 : 0.6 }));
    const score = (r: ReplayRecord) =>
      check(scoreRun(s, r, 'completed', { events }), 'brakeReleasedInRearSkid')?.score;
    expect(score(released)).toBe(1);
    expect(score(held)).toBe(0);
    expect(score(applied)).toBe(0);
  });

  it('steer toward the intended path: counter-steer 1, none 0, a quick recovery needs none', () => {
    const s = drill(['steerTowardIntendedPath']);
    const counter = synth(3, (t) => ({ steer: t < 1.3 ? 0.1 : 0 }));
    const none = synth(3, () => ({ steer: 0.1 }));
    const slow = [onset(1, 0, 'rear', 1), recovery(2.5, 0, 1, 6)];
    const quick = [onset(1, 0, 'rear', 1), recovery(1.5, 0, 1, 5)];
    const score = (r: ReplayRecord, events: CoachEvent[]) =>
      check(scoreRun(s, r, 'completed', { events }), 'steerTowardIntendedPath')?.score;
    expect(score(counter, slow)).toBe(1);
    expect(score(none, slow)).toBe(0);
    expect(score(none, quick)).toBe(1);
  });

  it('steer toward the intended path: taking back a counter-steer is not a wrong first move (R44)', () => {
    const s = drill(['steerTowardIntendedPath']);
    // Nose swinging left: counter-steered right before onset, then straightened as the car did
    // (the wheel still right of straight), against turned past straight toward the swing.
    const straightened = synth(3, (t) => ({ steer: t < 1.3 ? -0.15 : -0.02 }));
    const intoSwing = synth(3, (t) => ({ steer: t < 1.3 ? -0.15 : 0.1 }));
    const events = (delta: number): CoachEvent[] => [
      onset(1, 0, 'rear', 1),
      reaction(1.35, 0, 1, delta < 0.2, [{ channel: 'steer', delta }]),
      recovery(1.5, 0, 1, 5),
    ];
    const score = (r: ReplayRecord, e: CoachEvent[]) =>
      check(scoreRun(s, r, 'completed', { events: e }), 'steerTowardIntendedPath')?.score;
    expect(score(straightened, events(0.13))).toBe(1);
    expect(score(intoSwing, events(0.25))).toBe(0);
    // The same counter-steer held from before onset, and a skid that outlasts `quickRecovery`:
    // held, then straightened, the wheel never turned toward the swing.
    const slow = (delta: number): CoachEvent[] => [
      onset(1, 0, 'rear', 1),
      reaction(1.35, 0, 1, true, [{ channel: 'steer', delta }]),
      recovery(2.5, 0, 1, 6),
    ];
    expect(score(straightened, slow(0.13))).toBe(1);
    // A counter-steer at onset that the driver then turns past straight into the swing earns no
    // credit for it.
    const intoSwingSlow = synth(3, (t) => ({ steer: t < 1.2 ? -0.15 : 0.2 }));
    expect(score(intoSwingSlow, slow(0.35))).toBe(0);
  });

  it('steer toward the intended path: letting go of a counter-steer while the slide grows is half', () => {
    const s = drill(['steerTowardIntendedPath']);
    // Body slip still growing (tail out to the right) when the counter-steer is taken back.
    const growing = synth(3, (t) => ({
      steer: t < 1.3 ? -0.15 : -0.02,
      slip: t < 1 ? 0 : -Math.min(8, (t - 1) * 8) * DEG,
    }));
    const events: CoachEvent[] = [
      onset(1, 0, 'rear', 1),
      reaction(1.35, 0, 1, false, [{ channel: 'steer', delta: 0.13 }]),
      recovery(2.5, 0, 1, 8),
    ];
    const score = check(scoreRun(s, growing, 'completed', { events }), 'steerTowardIntendedPath');
    // A wrong first move, after a counter-steer held from before onset: `correctedCredit`, where
    // the same move once the slide eases earns full marks (the test above).
    expect(score?.score).toBe(0.5);
  });

  it('ease off: easing the throttle earns 1, holding it half, pressing harder 0', () => {
    const s = drill(['easeOffInSkid']);
    const events = [onset(1, 0, 'rear', 1), recovery(2, 0, 1, 6)];
    const eased = synth(3, (t) => ({ throttle: t < 1.3 ? 0.5 : 0 }));
    const held = synth(3, () => ({ throttle: 0.5 }));
    const harder: CoachEvent[] = [
      onset(1, 0, 'rear', 1),
      reaction(1.2, 0, 1, false, [{ channel: 'throttle', delta: 0.3 }]),
    ];
    const score = (r: ReplayRecord, e: CoachEvent[]) =>
      check(scoreRun(s, r, 'completed', { events: e }), 'easeOffInSkid')?.score;
    expect(score(eased, events)).toBe(1);
    expect(score(held, events)).toBe(0.5);
    expect(
      score(
        synth(3, () => ({ throttle: 0.8 })),
        harder,
      ),
    ).toBe(0);
  });

  it('ease off: skips a skid under an ABS stop only in a press-and-hold drill', () => {
    const events = [onset(1, 0, 'front', 1), recovery(2, 0, 1, 3)];
    const held = (abs: boolean) => synth(3, () => ({ brake: 1, steer: 0.3, abs }));
    const absStop = drill(['easeOffInSkid', 'pressAndHoldWithAbs']);
    const withAbs = check(scoreRun(absStop, held(true), 'completed', { events }), 'easeOffInSkid');
    expect(withAbs?.exercised).toBe(false);
    expect(withAbs?.score).toBe(1);
    const withoutAbs = check(
      scoreRun(absStop, held(false), 'completed', { events }),
      'easeOffInSkid',
    );
    expect(withoutAbs?.exercised).toBe(true);
    expect(withoutAbs?.score).toBe(0.5);
  });

  it('reaction time: skips a skid under an ABS stop only in a press-and-hold drill', () => {
    // The driver keeps pressing and steering around (no correct input by easing off or unwinding).
    const events = [onset(1, 0, 'front', 1), recovery(2.5, 0, 1, 3)];
    const held = (abs: boolean) => synth(3, () => ({ brake: 1, steer: 0.3, abs }));
    const absStop = drill(['pressAndHoldWithAbs', 'noAbsPumping']);
    const reactionOf = (abs: boolean, d = absStop) =>
      component(scoreRun(d, held(abs), 'completed', { events }), 'reactionTime');
    expect(reactionOf(true)).toBe(1);
    // Without ABS, or in another drill, the skid is judged and the missing correction costs marks.
    expect(reactionOf(false)).toBe(0);
    expect(reactionOf(true, drill(['easeOffInSkid']))).toBe(0);
  });

  it('ease off: a curve skid with ABS on and the brake held still loses marks', () => {
    const curve = drill(['easeOffInSkid', 'noAddedLockInUndersteer']);
    const events = [onset(1, 0, 'front', 1), recovery(2, 0, 1, 3)];
    const held = synth(3, () => ({ brake: 1, steer: 0.3, abs: true }));
    const result = check(scoreRun(curve, held, 'completed', { events }), 'easeOffInSkid');
    expect(result?.exercised).toBe(true);
    expect(result?.score).toBeLessThan(1);
    const eased = synth(3, (t) => ({ brake: t < 1.3 ? 1 : 0, steer: 0.3, abs: true }));
    expect(check(scoreRun(curve, eased, 'completed', { events }), 'easeOffInSkid')?.score).toBe(1);
  });

  it('straighten as the car recovers: an overcorrection after the skid earns 0', () => {
    const s = drill(['straightenAsCarRecovers']);
    const good = [onset(1, 0, 'rear', 1), recovery(2, 0, 1, 6)];
    const over: CoachEvent[] = [
      ...good,
      onset(3, 1, 'rear', -1),
      {
        kind: 'overcorrection',
        time: 3,
        step: step(3),
        skid: 1,
        previousSkid: 0,
        sinceRecovery: 1,
      },
      recovery(3.5, 1, 3, 5),
    ];
    const score = (e: CoachEvent[]) =>
      check(scoreRun(s, quiet, 'completed', { events: e }), 'straightenAsCarRecovers')?.score;
    expect(score(good)).toBe(1);
    // Skid 0 straightened late (0), skid 1 recovered with nothing after (1).
    expect(score(over)).toBe(0.5);
  });
});

describe('action technique checks', () => {
  it('press and hold with ABS beats pumping it', () => {
    const s = drill(['pressAndHoldWithAbs', 'noAbsPumping']);
    const hold = synth(4, (t) => ({ brake: t < 0.5 ? 0 : 1, speed: t < 3.5 ? 14 : 0 }));
    const pump = synth(4, (t) => ({
      brake: t < 0.5 ? 0 : Math.floor((t - 0.5) / 0.3) % 2 === 0 ? 1 : 0,
      speed: t < 3.5 ? 14 : 0,
    }));
    const pumping: CoachEvent[] = [{ kind: 'pumping', time: 1.4, step: step(1.4), reapplies: 2 }];
    const held = scoreRun(s, hold, 'completed', { events: [] });
    const pumped = scoreRun(s, pump, 'completed', { events: pumping });
    expect(check(held, 'pressAndHoldWithAbs')?.score).toBe(1);
    expect(check(held, 'noAbsPumping')?.score).toBe(1);
    expect(check(pumped, 'pressAndHoldWithAbs')?.score).toBeCloseTo(0.5, 1);
    expect(check(pumped, 'noAbsPumping')?.score).toBe(0);
    expect(component(pumped, 'smoothness')).toBeLessThan(1);
    expect(held?.total).toBeGreaterThan((pumped?.total ?? 0) + 20);
  });

  it('an action the driver never did earns nothing', () => {
    const score = scoreRun(
      drill(['pressAndHoldWithAbs', 'progressiveBraking']),
      synth(2, () => ({})),
      'completed',
      { events: [] },
    );
    expect(score?.techniqueChecks.map((c) => [c.exercised, c.score])).toEqual([
      [false, 0],
      [false, 0],
    ]);
  });

  it('progressive braking: share of the braking time with no wheel locked', () => {
    const s = drill(['progressiveBraking']);
    const locked = synth(3, (t) => ({ brake: t < 1 ? 0 : 1, wheelSlip: t < 2 ? 0 : -1 }));
    const score = check(scoreRun(s, locked, 'completed', { events: [] }), 'progressiveBraking');
    expect(score?.score).toBeGreaterThan(0.4);
    expect(score?.score).toBeLessThan(0.6);
  });

  it('threshold braking: with thresholdBrakingUse set, a light pedal does not count', () => {
    const s = drill(['progressiveBraking']);
    // Braking from 1 s: light (front use 0.6) for 1 s, then near the peak (0.9) for 1 s.
    const run = synth(3, (t) => ({ brake: t < 1 ? 0 : 0.3, frontUse: t < 2 ? 0.6 : 0.9 }));
    const at = (use: number) =>
      check(
        scoreRun(s, run, 'completed', { events: [], calibration: { thresholdBrakingUse: use } }),
        'progressiveBraking',
      )?.score;
    // The default (0) keeps the drill 1 measure: no wheel locked is enough.
    expect(check(scoreRun(s, run, 'completed', { events: [] }), 'progressiveBraking')?.score).toBe(
      1,
    );
    expect(at(0.8)).toBeGreaterThan(0.4);
    expect(at(0.8)).toBeLessThan(0.6);
    expect(at(0.95)).toBe(0);
    // A locked wheel never counts, whatever its friction use.
    const locked = synth(2, (t) => ({ brake: t < 1 ? 0 : 1, frontUse: 1, frontSlip: -1 }));
    expect(
      check(
        scoreRun(s, locked, 'completed', { events: [], calibration: { thresholdBrakingUse: 0.8 } }),
        'progressiveBraking',
      )?.score,
    ).toBe(0);
  });

  it('failedTotalCap caps a failed run only, and refuses a cap outside 0..100', () => {
    const s = drill(['progressiveBraking']);
    const run = synth(3, (t) => ({ brake: t < 1 ? 0 : 0.3 }));
    const total = (outcome: 'completed' | 'failed', failedTotalCap?: number) =>
      scoreRun(s, run, outcome, {
        events: [],
        ...(failedTotalCap === undefined ? {} : { failedTotalCap }),
      })?.total ?? NaN;
    expect(total('failed')).toBeGreaterThan(50);
    expect(total('failed', 50)).toBe(50);
    expect(total('completed', 50)).toBe(total('completed'));
    // The components keep their points: only the total is capped.
    const capped = scoreRun(s, run, 'failed', { events: [], failedTotalCap: 50 });
    expect(capped?.components.reduce((a, c) => a + c.points, 0)).toBe(total('failed'));
    expect(() => scoreRun(s, run, 'failed', { events: [], failedTotalCap: 101 })).toThrow(
      RangeError,
    );
  });

  it('failedTotalCapLightBrakingAbove caps only a failed run that braked lightly or not at all', () => {
    const s = drill(['progressiveBraking']);
    // Rolling at the threshold, locked, rolling under the threshold (light), and never braking.
    const threshold = synth(3, (t) => ({ brake: t < 1 ? 0 : 0.3, frontUse: 0.9 }));
    const locked = synth(3, (t) => ({ brake: t < 1 ? 0 : 1, frontUse: 1, frontSlip: -1 }));
    const light = synth(3, (t) => ({ brake: t < 1 ? 0 : 0.2, frontUse: 0.6 }));
    const coasting = synth(3, () => ({}));
    const options = {
      events: [],
      calibration: { thresholdBrakingUse: 0.8 },
      failedTotalCap: 50,
      failedTotalCapLightBrakingAbove: 0.5,
    };
    const sum = (b: ReturnType<typeof scoreRun>) =>
      b?.components.reduce((a, c) => a + c.points, 0) ?? NaN;
    // Threshold braking and a locked brake are not light braking: their totals stand.
    for (const run of [threshold, locked]) {
      const b = scoreRun(s, run, 'failed', options);
      expect(b?.total).toBe(sum(b));
      expect(b?.failedTotalCap).toBeNull();
    }
    expect(sum(scoreRun(s, locked, 'failed', options))).toBeGreaterThan(50);
    // A light pedal and no braking at all are capped, and the breakdown says so.
    for (const run of [light, coasting]) {
      const b = scoreRun(s, run, 'failed', options);
      expect(sum(b)).toBeGreaterThan(50);
      expect(b?.total).toBe(50);
      expect(b?.failedTotalCap).toEqual({ cap: 50, uncappedTotal: sum(b) });
    }
    // A completed run is never capped.
    expect(scoreRun(s, light, 'completed', options)?.failedTotalCap).toBeNull();
    expect(() =>
      scoreRun(s, light, 'failed', { ...options, failedTotalCapLightBrakingAbove: 1.5 }),
    ).toThrow(RangeError);
  });

  it('gentle throttle: wheel spin costs marks, distance or climb time earns none (W17)', () => {
    const s = drill(['gentleThrottle']);
    const gentle = synth(3, () => ({ throttle: 0.3, wheelSlip: 0.1, speed: 3 }));
    const spinning = synth(3, () => ({ throttle: 1, wheelSlip: 0.6, speed: 6 }));
    const score = (r: ReplayRecord) =>
      check(scoreRun(s, r, 'completed', { events: [] }), 'gentleThrottle')?.score;
    expect(score(gentle)).toBe(1);
    expect(score(spinning)).toBe(0);
    // Twice as far, same technique: same score.
    const further = synth(3, () => ({ throttle: 0.3, wheelSlip: 0.1, speed: 6 }));
    expect(score(further)).toBe(score(gentle));
  });

  it('gentle throttle: TCS acting costs marks too, so it cannot hide a floored pedal (#115)', () => {
    const s = drill(['gentleThrottle']);
    const score = (r: ReplayRecord) =>
      check(scoreRun(s, r, 'completed', { events: [] }), 'gentleThrottle')?.score;
    // TCS holds the slip under the spin threshold, but acted for the last two of three seconds.
    const floored = synth(3, (t) => ({
      throttle: 1,
      wheelSlip: 0.15,
      speed: 4,
      tcsActive: t >= 1,
    }));
    expect(score(floored)).toBeGreaterThan(0.3);
    expect(score(floored)).toBeLessThan(0.36);
    // TCS on but idle under a gentle pedal: full marks.
    expect(score(synth(3, () => ({ throttle: 0.3, wheelSlip: 0.1, speed: 3 })))).toBe(1);
  });

  it('steer around the obstacle: steering while braking, half credit after a hit', () => {
    const s = drill(['steerAroundObstacle']);
    const around = synth(3, (t) => ({ brake: t < 0.5 ? 0 : 1, steer: t < 1 ? 0 : 0.1 }));
    const hit = synth(3, (t) => ({
      brake: t < 0.5 ? 0 : 1,
      steer: t < 1 ? 0 : 0.1,
      collision: t > 2,
    }));
    const straight = synth(3, (t) => ({ brake: t < 0.5 ? 0 : 1 }));
    const score = (r: ReplayRecord) =>
      check(scoreRun(s, r, 'completed', { events: [] }), 'steerAroundObstacle')?.score;
    expect(score(around)).toBe(1);
    expect(score(hit)).toBe(0.5);
    expect(score(straight)).toBe(0);
  });

  it('steer around the obstacle: with an obstacle zone, only braking, steering and hits there count', () => {
    const s = drill(['steerAroundObstacle']);
    // 14 m/s from station 0: the zone (20 to 40 m) spans about 1.43 s to 2.86 s.
    const obstacleZone = { road: 'main', stationStart: 20, stationEnd: 40 };
    const score = (r: ReplayRecord) =>
      check(scoreRun(s, r, 'completed', { events: [], obstacleZone }), 'steerAroundObstacle')
        ?.score;
    // Steering while braking before the zone only, then straight through it: not steering around.
    const early = synth(3, (t) => ({ brake: t < 0.2 ? 0 : 1, steer: t > 0.5 && t < 1 ? 0.1 : 0 }));
    expect(score(early)).toBe(0);
    // Braked only before the zone: nothing to judge (not exercised scores 0 as an action check).
    const brakedBefore = synth(3, (t) => ({ brake: t < 1 ? 1 : 0, steer: 0.1 }));
    expect(
      check(
        scoreRun(s, brakedBefore, 'completed', { events: [], obstacleZone }),
        'steerAroundObstacle',
      )?.exercised,
    ).toBe(false);
    // Steering while braking in the zone, a hit after it: full credit; a hit in it: half.
    const around = synth(3, (t) => ({ brake: 1, steer: t > 1.6 ? 0.1 : 0, collision: t > 2.9 }));
    expect(score(around)).toBe(1);
    const hitInZone = synth(3, (t) => ({ brake: 1, steer: t > 1.6 ? 0.1 : 0, collision: t > 2.5 }));
    expect(score(hitInZone)).toBe(0.5);
    // A tap of the steering in the zone (0.1 s, under steerAroundTime) is not steering around.
    const tap = synth(3, (t) => ({ brake: 1, steer: t > 1.6 && t < 1.7 ? 0.1 : 0 }));
    expect(score(tap)).toBe(0);
  });

  it('stopping distance: a long release starts a new stop, pumping does not', () => {
    const s = drill(['pressAndHoldWithAbs']);
    // 14 m/s, stopped (speed 0) from 2.5 s on.
    const speed = (t: number) => (t < 2.5 ? 14 : 0);
    const distance = (brake: (t: number) => number) =>
      scoreRun(
        s,
        synth(3, (t) => ({ brake: brake(t), speed: speed(t) })),
        'completed',
        { events: [] },
      )?.stoppingDistance;
    const held = distance((t) => (t >= 1.5 ? 1 : 0));
    // A touch from 0 to 0.2 s, released 1.3 s (under the 2 s pumping window): one stop from 0.
    const touched = distance((t) => (t < 0.2 || t >= 1.5 ? 1 : 0));
    expect(held).toBeCloseTo(14, 0);
    expect(touched).toBeCloseTo(14 * 2.5, 0);
    // The same touch with the run 3 s longer before the stop: a new stop at the last application.
    const long = scoreRun(
      s,
      synth(6, (t) => ({ brake: t < 0.2 || t >= 4.5 ? 1 : 0, speed: t < 5.5 ? 14 : 0 })),
      'completed',
      { events: [] },
    )?.stoppingDistance;
    expect(long).toBeCloseTo(14, 0);
  });

  it('release locked brakes to steer: quick release 1, slow less, never 0, no lock 1', () => {
    const s = drill(['releaseLockedBrakesToSteer']);
    const lockFor = (seconds: number | null) =>
      synth(5, (t) => ({
        brake: 1,
        frontSlip: t >= 1 && (seconds === null || t < 1 + seconds) ? -1 : 0,
        speed: seconds === null && t > 4 ? 0 : 14,
      }));
    const score = (r: ReplayRecord) =>
      check(scoreRun(s, r, 'completed', { events: [] }), 'releaseLockedBrakesToSteer');
    expect(score(lockFor(0.5))?.score).toBe(1);
    const slow = score(lockFor(1.6))?.score ?? -1;
    expect(slow).toBeGreaterThan(0);
    expect(slow).toBeLessThan(1);
    expect(score(lockFor(null))?.score).toBe(0);
    expect(score(synth(3, () => ({ brake: 0.3 })))).toMatchObject({ score: 1, exercised: false });
  });
});

describe('other components', () => {
  const s = drill(['noAbsPumping']);
  const score = (r: ReplayRecord, events: CoachEvent[] = [], options: ScoreOptions = {}) =>
    scoreRun(s, r, 'completed', { events, ...options });

  it('prevention: full at the safe speed, nothing at 25 % over, linear between', () => {
    expect(component(score(synth(2, () => ({ speed: 15 }))), 'prevention')).toBe(1);
    expect(component(score(synth(2, () => ({ speed: 18.75 }))), 'prevention')).toBe(0);
    expect(component(score(synth(2, () => ({ speed: 16.875 }))), 'prevention')).toBeCloseTo(0.5, 9);
  });

  it('prevention reads the speed only inside the drill’s zone', () => {
    const zoned = drill(['noAbsPumping'], {
      safeSpeedZone: { road: 'main', stationStart: 30, stationEnd: 60 },
    });
    // 25 m/s for the first second (25 m), 14 m/s after: the zone sees only 14 m/s.
    const r = synth(4, (t) => ({ speed: t < 1 ? 25 : 14 }));
    const result = scoreRun(zoned, r, 'completed', { events: [] });
    expect(result?.zoneSpeed).toBe(14);
    expect(component(result, 'prevention')).toBe(1);
    // A run that never reaches the zone earns no prevention marks.
    const short = scoreRun(
      zoned,
      synth(1, () => ({ speed: 10 })),
      'completed',
      { events: [] },
    );
    expect(short?.zoneSpeed).toBeNull();
    expect(component(short, 'prevention')).toBe(0);
  });

  it('reaction time: full at 0.75 s, nothing at 2.5 s or with no correct input', () => {
    const r = synth(4, () => ({}));
    const at = (time: number) => [
      onset(1, 0, 'rear', 1),
      reaction(1 + time, 0, 1, true, [{ channel: 'steer', delta: -0.1 }]),
    ];
    expect(component(score(r, at(0.75)), 'reactionTime')).toBe(1);
    expect(component(score(r, at(1.625)), 'reactionTime')).toBeCloseTo(0.5, 9);
    expect(component(score(r, at(2.6)), 'reactionTime')).toBe(0);
    expect(component(score(r, [onset(1, 0, 'rear', 1)]), 'reactionTime')).toBe(0);
  });

  it('overcorrection: the size of the secondary skid', () => {
    const r = synth(5, () => ({}));
    const over = (peakDeg: number): CoachEvent[] => [
      onset(1, 0, 'rear', 1),
      recovery(2, 0, 1, 6),
      onset(3, 1, 'rear', -1),
      {
        kind: 'overcorrection',
        time: 3,
        step: step(3),
        skid: 1,
        previousSkid: 0,
        sinceRecovery: 1,
      },
      recovery(4, 1, 3, peakDeg),
    ];
    expect(component(score(r, over(5)), 'overcorrection')).toBeCloseTo(2 / 3, 9);
    expect(component(score(r, over(15)), 'overcorrection')).toBe(0);
    expect(component(score(r, over(15).slice(0, 2)), 'overcorrection')).toBe(1);
  });

  it('smoothness: sawing at the wheel costs marks, one steady correction does not', () => {
    const steady = synth(4, (t) => ({ steer: t < 1 ? 0 : 0.1 }));
    const sawing = synth(4, (t) => ({ steer: Math.floor(t / 0.25) % 2 === 0 ? 0.2 : -0.2 }));
    expect(component(score(steady), 'smoothness')).toBe(1);
    // 15 reversals, 2 allowed: 13 × 0.1 over, floored at 0.
    expect(component(score(sawing), 'smoothness')).toBe(0);
  });

  it('outcome: stopping distance against the drill’s reference', () => {
    // Brake at 1 s, 14 m/s until 3 s: 28 m, then stopped.
    const r = synth(4, (t) => ({ brake: t < 1 ? 0 : 1, speed: t < 3 ? 14 : 0 }));
    const result = score(r, [], { stoppingDistanceReference: 28 });
    expect(result?.stoppingDistance).toBeCloseTo(28, 0);
    expect(component(result, 'outcome')).toBeGreaterThan(0.95);
    const long = score(r, [], { stoppingDistanceReference: 14 });
    expect(component(long, 'outcome')).toBeCloseTo(0.5, 2);
    const failed = scoreRun(s, r, 'failed', { events: [], stoppingDistanceReference: 28 });
    expect(component(failed, 'outcome')).toBeCloseTo(0.5, 1);
  });

  it('outcome: a reference with its speed scales with the square of the braking speed', () => {
    // Braking from 14 m/s: a 28 m reference for 7 m/s becomes 112 m, so 28 m is well inside it.
    const r = synth(4, (t) => ({ brake: t < 1 ? 0 : 1, speed: t < 3 ? 14 : 0 }));
    const faster = score(r, [], {
      stoppingDistanceReference: 28,
      stoppingDistanceReferenceSpeed: 7,
    });
    expect(faster?.stoppingStartSpeed).toBeCloseTo(14, 6);
    expect(faster?.stoppingReference).toBeCloseTo(112, 6);
    expect(component(faster, 'outcome')).toBe(1);
    // A reference for 28 m/s becomes 7 m: 28 m is four times it, past the tolerance.
    const slower = score(r, [], {
      stoppingDistanceReference: 28,
      stoppingDistanceReferenceSpeed: 28,
    });
    expect(slower?.stoppingReference).toBeCloseTo(7, 6);
    expect(component(slower, 'outcome')).toBeCloseTo(0.5, 6);
    // Without a speed the reference is the fixed distance.
    expect(score(r, [], { stoppingDistanceReference: 28 })?.stoppingReference).toBe(28);
    expect(() =>
      score(r, [], { stoppingDistanceReference: 28, stoppingDistanceReferenceSpeed: 0 }),
    ).toThrow(RangeError);
  });
});
