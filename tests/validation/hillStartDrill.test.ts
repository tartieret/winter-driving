/**
 * Drill 4, gentle start on a hill (issue #40; src/scenarios/drill4HillStart.ts), driven through the
 * training area's Rapier world and run rules as the worker drives it (./harness/scenarioDrive.ts),
 * recorded as the worker records it (quantised input every step, 60 Hz snapshots, run events), then
 * judged from the encoded record alone as the app judges it (`drillRunReport`,
 * src/coach/drillReport.ts). Not a new validation target: these tests check that the drill
 * reproduces spec 11's V10 on the training area's grade and teaches what the official technique
 * asks, with the physics, not the drill, producing the spin.
 *
 * - **V10 in the drill** (spec 11, as restated by W17): gentle throttle (0.3) with TCS on moves off
 *   and reaches the top; full throttle with TCS off spins the front wheels past 0.3 slip, and with
 *   the road wheels at 5° from 3 s (ESC off) turns the car per metre travelled by under 85 % of
 *   what it does at gentle throttle with TCS on and at full throttle with TCS on.
 * - **Correct technique** (ICBC Learn to Drive Smart p. 122: "Accelerate gently. Sudden starts can
 *   send a vehicle into a skid or cause the wheels to spin."): a gentle pedal scores clearly higher
 *   than the classic wrong technique, flooring it, with TCS off (the wheels spin) and with TCS on
 *   (TCS acts the whole climb; issue #115, item 2).
 * - **W17**: the model climbs a little faster with the wheels spinning; the score never reads the
 *   time or distance of the climb, so the faster, spinning climb still scores lower.
 * - **The physics produces the spin across driver inputs** (W18): over a range of pedal levels the
 *   spin, and TCS's response with it on, grow with the pedal; nothing in the drill acts on the car.
 */

import { describe, expect, it } from 'vitest';
import { drillRunReport } from '../../src/coach/drillReport';
import type { FeedbackLine } from '../../src/coach/feedback';
import { quantiseInput } from '../../src/coach/replay';
import { DRILL_FAILED_TOTAL_CAP, type ScoreBreakdown } from '../../src/coach/score';
import type { AidSwitches, DriverInput, VehicleState } from '../../src/physics/types';
import { VEHICLE_STEP } from '../../src/physics/vehicle';
import { HILL_START_ID, HILL_START_TOP_MARKER } from '../../src/scenarios/drill4HillStart';
import { DRILLS, SINGLE_PART_ID, type DrillEntry } from '../../src/scenarios/drills';
import type { RunResult } from '../../src/scenarios/run';
import { encodeInto, isSnapshotStep, ReplayRecorder } from '../../src/worker/recorder';
import { STATE_SLOT_COUNT } from '../../src/worker/stateCodec';
import { driveScenario, steerForRoadWheelAngle, type InputSource } from './harness';
import { WRITE_REFERENCE_TRACES, writeReferenceTrace } from './harness/referenceTrace';
import { runRecordedDrill } from './harness/drillRun';

const drill = DRILLS.get(HILL_START_ID) as DrillEntry;
const scenario = drill.scenario;

/** The drill's start aids: TCS on (the driver may switch it). */
const TCS_ON: AidSwitches = { ...scenario.start.aids };
const TCS_OFF: AidSwitches = { ...scenario.start.aids, tcs: false };

/** Road-wheel angle of V10's steering check, rad: 5°. */
const STEER_ANGLE = (5 * Math.PI) / 180;
/** When V10's steering goes in, s. */
const STEER_AT = 3;

/**
 * A steady pedal from the start, with `aids`; with `steer`, the road wheels go to 5° (left) from
 * `STEER_AT` over 0.2 s, as in V10's steering check.
 */
function pedal(throttle: number, aids: AidSwitches, steer = false): InputSource {
  const full = steerForRoadWheelAngle(STEER_ANGLE);
  return {
    reset() {},
    sample(state, out) {
      out.throttle = throttle;
      out.brake = 0;
      out.handbrake = false;
      out.steer = steer ? full * Math.min(1, Math.max(0, (state.time - STEER_AT) / 0.2)) : 0;
      Object.assign(out.aids, aids);
    },
  };
}

interface DrillRun {
  result: RunResult;
  score: ScoreBreakdown;
  feedback: FeedbackLine[];
  states: VehicleState[];
}

/** Drives the drill with `input`, records it as the worker does, and judges the record. */
async function runDrill(input: InputSource, duration?: number): Promise<DrillRun> {
  const recorder = new ReplayRecorder({
    scenarioId: scenario.id,
    scenarioFormatVersion: scenario.formatVersion,
    physicsStep: VEHICLE_STEP,
    start: scenario.start,
  });
  const slots = new Float64Array(STATE_SLOT_COUNT);
  const states: VehicleState[] = [];
  let lastSnapshot = -1;
  const recorded: InputSource = {
    reset: () => input.reset(),
    sample(state, out: DriverInput) {
      if (state.step === 0 && lastSnapshot < 0) {
        recorder.recordSnapshot(encodeInto(state, slots));
        lastSnapshot = 0;
      }
      input.sample(state, out);
      const q = quantiseInput(out);
      Object.assign(out, q, { aids: { ...q.aids } });
      recorder.recordInput(q);
    },
  };
  const run = await driveScenario({
    scenario,
    input: recorded,
    duration: duration ?? (scenario.run.timeLimit as number) + 1,
    onEvent: (event) => recorder.recordEvent({ ...event }),
    onStep: (state) => {
      states.push(structuredClone(state));
      if (isSnapshotStep(state.step)) {
        recorder.recordSnapshot(encodeInto(state, slots));
        lastSnapshot = state.step;
      }
    },
  });
  const end = run.vehicle.state;
  if (end.step !== lastSnapshot) recorder.recordSnapshot(encodeInto(end, slots));
  const reason = run.endReason ?? 'timeLimit';
  const built = drillRunReport(drill, recorder.finish(reason, end.time));
  if (!built.ok) throw new Error(built.message);
  const { result, score, feedback } = built.report;
  return { result, score, feedback, states };
}

/** Largest front slip ratio after the first second. */
const maxFrontSlip = (run: DrillRun) =>
  Math.max(
    0,
    ...run.states
      .filter((s) => s.time > 1)
      .map((s) => Math.max(s.wheels[0].slipRatio, s.wheels[1].slipRatio)),
  );

/** Share of the steps with TCS acting. */
const tcsShare = (run: DrillRun) =>
  run.states.filter((s) => s.aids.tcs.active).length / run.states.length;

const check = (run: DrillRun, id: string) =>
  run.score.techniqueChecks.find((c) => c.id === id)?.score ?? NaN;

const endTime = (run: DrillRun) => (run.states[run.states.length - 1] as VehicleState).time;

/** Heading change per metre travelled from `STEER_AT` to the end, rad/m (V10's measure). */
function turnPerMetre(run: DrillRun): { turn: number; distance: number; perMetre: number } {
  const window = run.states.filter((s) => s.time >= STEER_AT);
  let distance = 0;
  let turn = 0;
  for (let i = 1; i < window.length; i++) {
    const a = window[i - 1] as VehicleState;
    const b = window[i] as VehicleState;
    distance += Math.hypot(b.position.x - a.position.x, b.position.z - a.position.z);
    let d = b.heading - a.heading;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    turn += d;
  }
  return { turn, distance, perMetre: turn / distance };
}

function print(name: string, run: DrillRun): void {
  const s = run.score;
  const parts = s.components.map((c) => `${c.id} ${c.points.toFixed(1)}/${c.weight}`);
  process.stdout.write(
    `drill 4, ${name}: ${s.total.toFixed(1)} (${run.result.outcome}, ${run.result.reason}, ` +
      `${endTime(run).toFixed(1)} s, front slip ${maxFrontSlip(run).toFixed(2)}, TCS ` +
      `${(100 * tcsShare(run)).toFixed(0)} %)\n  ${parts.join(', ')}\n`,
  );
}

describe('drill 4, gentle start on a hill, scored on recorded runs of the model', () => {
  it('reproduces V10 on the drill: gentle moves off, full throttle with TCS off spins and steers less', async () => {
    const gentle = await runDrill(pedal(0.3, TCS_ON));
    const spin = await runDrill(pedal(1, TCS_OFF));
    expect(gentle.result.outcome).toBe('completed');
    expect(gentle.result.reason).toBe('crossedLine');
    expect(gentle.result.markersCrossed.map((m) => m.marker)).toContain(HILL_START_TOP_MARKER);
    expect(tcsShare(gentle)).toBe(0);
    expect(maxFrontSlip(gentle)).toBeLessThan(0.3);
    expect(maxFrontSlip(spin)).toBeGreaterThan(0.3);
    expect(tcsShare(spin)).toBe(0);

    // V10's steering half, ESC off as V10 runs it (the driver may switch aids in this drill).
    const noEsc = (aids: AidSwitches): AidSwitches => ({ ...aids, esc: false });
    const steerGentle = turnPerMetre(await runDrill(pedal(0.3, noEsc(TCS_ON), true), 6));
    const steerSpin = turnPerMetre(await runDrill(pedal(1, noEsc(TCS_OFF), true), 6));
    const steerFullTcs = turnPerMetre(await runDrill(pedal(1, noEsc(TCS_ON), true), 6));
    const fmt = (c: { turn: number; distance: number; perMetre: number }) =>
      `${((c.turn * 180) / Math.PI).toFixed(1)}° over ${c.distance.toFixed(1)} m ` +
      `(${((c.perMetre * 180) / Math.PI).toFixed(3)}°/m)`;
    process.stdout.write(
      `drill 4, V10 steering from ${STEER_AT} s: gentle TCS on ${fmt(steerGentle)}, full TCS off ` +
        `${fmt(steerSpin)}, full TCS on ${fmt(steerFullTcs)}\n`,
    );
    expect(steerGentle.turn).toBeGreaterThan(0);
    expect(steerSpin.perMetre).toBeLessThan(0.85 * steerGentle.perMetre);
    expect(steerSpin.perMetre).toBeLessThan(0.85 * steerFullTcs.perMetre);
  }, 240_000);

  it('a gentle start scores clearly higher than flooring it, with TCS off or on, though it climbs slower (W17)', async () => {
    const gentle = await runDrill(pedal(0.3, TCS_ON));
    const gentleOff = await runDrill(pedal(0.3, TCS_OFF));
    const floorOff = await runDrill(pedal(1, TCS_OFF));
    const floorOn = await runDrill(pedal(1, TCS_ON));
    print('gentle 0.3, TCS on', gentle);
    print('gentle 0.3, TCS off', gentleOff);
    print('full throttle, TCS off', floorOff);
    print('full throttle, TCS on', floorOn);

    for (const good of [gentle, gentleOff]) {
      expect(good.result.outcome).toBe('completed');
      expect(check(good, 'gentleThrottle')).toBe(1);
      expect(good.score.total).toBeGreaterThan(95);
    }
    for (const floored of [floorOff, floorOn]) {
      // Flooring it still reaches the top: the outcome does not separate them, the technique does.
      expect(floored.result.outcome).toBe('completed');
      expect(check(floored, 'gentleThrottle')).toBeLessThan(0.2);
      // Clearly higher: by more than the whole outcome and smoothness components together.
      expect(gentle.score.total - floored.score.total).toBeGreaterThan(20);
      // The feedback asks to accelerate gently.
      expect(floored.feedback.map((l) => l.key)).toContain('checks.gentleThrottle');
      // W17: the floored climb is no slower here (a spinning tire on packed snow still pulls),
      // yet it scores lower: the score never reads the time of the climb.
      expect(endTime(floored)).toBeLessThanOrEqual(endTime(gentle));
    }
    expect(gentle.feedback.map((l) => l.key)).not.toContain('checks.gentleThrottle');
    // Prevention does not judge the climb (R41): full marks for every run.
    for (const run of [gentle, floorOff, floorOn]) {
      expect(run.score.components.find((c) => c.id === 'prevention')?.fraction).toBe(1);
    }
  }, 240_000);

  it('the physics produces the spin across pedal levels; TCS answers it (W18)', async () => {
    const levels = [0.2, 0.3, 0.4, 0.6, 0.8, 1];
    const off: { level: number; slip: number; gentle: number }[] = [];
    const on: { level: number; slip: number; tcs: number; gentle: number }[] = [];
    for (const level of levels) {
      const runOff = await runDrill(pedal(level, TCS_OFF));
      const runOn = await runDrill(pedal(level, TCS_ON));
      off.push({
        level,
        slip: maxFrontSlip(runOff),
        gentle: check(runOff, 'gentleThrottle'),
      });
      on.push({
        level,
        slip: maxFrontSlip(runOn),
        tcs: tcsShare(runOn),
        gentle: check(runOn, 'gentleThrottle'),
      });
      expect(runOff.result.outcome, `TCS off at ${level}`).toBe('completed');
      expect(runOn.result.outcome, `TCS on at ${level}`).toBe('completed');
    }
    process.stdout.write(
      `drill 4, pedal sweep: TCS off ${off.map((r) => `${r.level}: slip ${r.slip.toFixed(2)} check ${r.gentle.toFixed(2)}`).join('; ')}\n` +
        `  TCS on ${on.map((r) => `${r.level}: slip ${r.slip.toFixed(2)} TCS ${(100 * r.tcs).toFixed(0)} % check ${r.gentle.toFixed(2)}`).join('; ')}\n`,
    );
    // TCS off: the spin grows with the pedal (never less for more pedal), from gripping at a
    // gentle pedal to well past V10's 0.3 at full throttle.
    for (let i = 1; i < off.length; i++) {
      const a = off[i - 1] as (typeof off)[number];
      const b = off[i] as (typeof off)[number];
      expect(b.slip, `slip ${a.level} to ${b.level}`).toBeGreaterThanOrEqual(a.slip - 0.01);
      expect(b.gentle, `check ${a.level} to ${b.level}`).toBeLessThanOrEqual(a.gentle + 0.01);
    }
    expect((off[0] as (typeof off)[number]).slip).toBeLessThan(0.3);
    expect((off[off.length - 1] as (typeof off)[number]).slip).toBeGreaterThan(0.3);
    // TCS on: it holds the slip under 0.25 at every level, and acts more as the pedal rises, so
    // the check reads the pedal through the tires, not a pedal threshold of its own.
    for (const r of on) expect(r.slip, `TCS on at ${r.level}`).toBeLessThan(0.25);
    for (let i = 1; i < on.length; i++) {
      const a = on[i - 1] as (typeof on)[number];
      const b = on[i] as (typeof on)[number];
      expect(b.tcs, `TCS ${a.level} to ${b.level}`).toBeGreaterThanOrEqual(a.tcs - 0.01);
    }
    expect((on[0] as (typeof on)[number]).tcs).toBe(0);
    expect((on[on.length - 1] as (typeof on)[number]).tcs).toBeGreaterThan(0.5);
  }, 600_000);

  it('the drill sets the place, start and rules only: without a pedal the car does not climb', async () => {
    const still = await runDrill(pedal(0, TCS_ON));
    expect(still.result.outcome).toBe('failed');
    expect(still.result.reason).toBe('timeLimit');
    // A run that never pulls away still earns most components (about 65 before the cap): every
    // failed run is capped (owner-review R51).
    expect(still.score.total).toBe(DRILL_FAILED_TOTAL_CAP);
    expect(still.score.failedTotalCap?.uncappedTotal).toBeGreaterThan(DRILL_FAILED_TOTAL_CAP);
    expect(still.states.every((s) => s.input.throttle === 0 && s.input.steer === 0)).toBe(true);
    // It rolls back down the grade: nothing holds it for the driver.
    const last = still.states[still.states.length - 1] as VehicleState;
    expect(last.position.y).toBeLessThan((still.states[0] as VehicleState).position.y);
  }, 240_000);
});

/**
 * The drill's reference input trace (issue #51), from the gentle start (throttle 0.3, TCS on): written to
 * src/scenarios/referenceTraces/ only with WRITE_REFERENCE_TRACES=1
 * (scripts/generate-reference-traces.sh); referenceTraces.test.ts drives it again and scores it.
 */
describe.runIf(WRITE_REFERENCE_TRACES)('drill 4, reference trace', () => {
  it('writes the correct technique', async () => {
    const run = await runRecordedDrill(drill, pedal(0.3, TCS_ON));
    expect(run.result.outcome).toBe('completed');
    writeReferenceTrace(drill.id, SINGLE_PART_ID, run.record);
  }, 120_000);
});
