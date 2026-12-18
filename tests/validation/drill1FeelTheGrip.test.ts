/**
 * Drill 1, feel the grip (issue #37; concept, drill 1; owner-review R38), run end to end through
 * the physics worker's loop (src/worker/loop.ts, on a fake clock: ./harness/workerRun.ts) with a
 * scripted driver, then scored from its replay records alone, as the app scores it
 * (src/coach/drillResult.ts, one shared run report per part: src/coach/drillReport.ts).
 *
 * - **The distances the drill reports are the validation stops** (spec 11, V1 to V3): each part's
 *   stopping distance is within 5 % of the validation stop (braking.test.ts, R17: ABS on, full
 *   brake from the step the pedal goes down to a stop, on the flat validation pad) from the speed
 *   the car had when the driver braked, on the same surface. And the snow stop takes 2 to 3.5
 *   times the dry one (V3; ICBC Learn to Drive Smart, p. 122: allow extra space).
 * - **Correct technique outranks the classic mistake:** keeping the drill's speed and braking hard
 *   and steadily at the line (with ABS, press and hold: ICBC Learn to Drive Smart, p. 116) scores
 *   clearly higher than driving the snow like a dry road: speeding up to the line and stabbing at
 *   the brake (on, off, on), which stops later and longer. And from the same speed, pumping the
 *   brake with ABS scores clearly lower than pressing and holding it: the gap is the braking alone.
 * - **The physics makes the difference, whatever the input:** over a range of brake pedals and
 *   speeds at the line, the snow stop is always longer than the dry one, and longer still the
 *   faster the car goes (stopping distance grows with speed), with no wheel locked under ABS. No
 *   input value is special; the difference is the tire model's grip on each surface.
 */

import { describe, expect, it } from 'vitest';
import { drillResult, reportDrillPart, type DrillPartResult } from '../../src/coach/drillResult';
import { createDriverAids } from '../../src/physics/aids/driverAids';
import type { DriverInput, SurfaceId } from '../../src/physics/types';
import { SEDAN } from '../../src/physics/vehicles/sedan';
import { FEEL_THE_GRIP, FEEL_THE_GRIP_ID } from '../../src/scenarios/drill1FeelTheGrip';
import { createDrillRegistry, type DrillEntry } from '../../src/scenarios/drills';
import {
  AIDS_ON,
  flatPad,
  replayRecordOf,
  runManoeuvre,
  runThroughLoop,
  speedAtMost,
  stoppingDistance,
  timeline,
} from './harness';
import { WRITE_REFERENCE_TRACES, writeReferenceTrace } from './harness/referenceTrace';

const drill = createDrillRegistry([FEEL_THE_GRIP]).get(FEEL_THE_GRIP_ID) as DrillEntry;

/** A scripted driver: a function of the time since the part's start, s. */
type Script = (t: number, out: DriverInput) => DriverInput;

/** Runs part `index` of drill 1 through the worker loop with `script`, and scores it. */
async function runPart(index: number, script: Script): Promise<DrillPartResult> {
  const part = drill.parts[index];
  if (part === undefined) throw new Error(`no part ${index}`);
  const { messages } = await runThroughLoop({
    // As the app's reset to the part's start (src/app/session.ts).
    scenario: { ...drill.scenario, start: part.start },
    seconds: 35,
    fps: 60,
    driver: script,
  });
  const built = reportDrillPart(drill, index, replayRecordOf(messages));
  if (!built.ok) throw new Error(built.message);
  return built.part;
}

/** Time the car at 50 km/h reaches the stop line, 60 m from the start, s. */
const AT_LINE = 60 / (50 / 3.6);

/**
 * Correct: a light throttle that about holds the speed, then the brake pressed hard at the line and
 * held to the stop (ABS on: press and hold).
 */
function correct(brake = 1, throttle = 0.12, brakeAt = AT_LINE): Script {
  return (t, out) => {
    const braking = t >= brakeAt;
    out.throttle = braking ? 0 : throttle;
    out.brake = braking ? brake : 0;
    out.steer = 0;
    out.handbrake = false;
    Object.assign(out.aids, AIDS_ON);
    return out;
  };
}

/**
 * The classic mistake: the snow driven like a dry road. Half throttle to the line (faster than the
 * drill's speed), then stabs at the brake: on, off, on, off, then held.
 */
const speedingAndStabbing: Script = (t, out) => {
  const brakeAt = AT_LINE - 0.3;
  out.throttle = t < brakeAt ? 0.5 : 0;
  const b = t - brakeAt;
  out.brake = b < 0 ? 0 : b < 0.4 || (b >= 0.8 && b < 1.2) || b >= 1.6 ? 1 : 0;
  out.steer = 0;
  out.handbrake = false;
  Object.assign(out.aids, AIDS_ON);
  return out;
};

/**
 * Pumping with ABS (the old advice for cars without it): the drill's speed kept to the line, as
 * `correct`, then the brake pumped, 0.4 s on and 0.4 s off, to the stop. ICBC Learn to Drive
 * Smart, p. 116: with ABS, press and hold, do not pump.
 */
const holdSpeedAndPump: Script = (t, out) => {
  correct()(t, out);
  const b = t - AT_LINE;
  out.brake = b >= 0 && b % 0.8 < 0.4 ? 1 : 0;
  return out;
};

/**
 * The validation stop (braking.test.ts; R17): ABS on, TCS and ESC off, full brake from `speed`
 * (m/s) on the flat validation pad, measured from the pedal going down to the stop.
 */
function validationStop(surface: SurfaceId, speed: number) {
  const run = runManoeuvre({
    world: flatPad(surface),
    input: timeline([{ label: 'brake', when: speedAtMost(speed), set: { brake: 1 } }], {
      abs: true,
      tcs: false,
      esc: false,
    }),
    aids: createDriverAids(SEDAN),
    speed: speed * 1.01,
    duration: 20,
    until: speedAtMost(0.01),
  });
  const stop = stoppingDistance(run.trace);
  if (!stop) throw new Error(`no validation stop on ${surface}`);
  return stop.distance;
}

function report(label: string, p: DrillPartResult): void {
  const s = p.report.score;
  process.stdout.write(
    `drill 1 ${label}, ${p.partId}: ${p.report.result.outcome} (${p.report.result.reason}), ` +
      `braked at ${((s.stoppingStartSpeed ?? NaN) * 3.6).toFixed(1)} km/h, ` +
      `stopped in ${(s.stoppingDistance ?? NaN).toFixed(2)} m, score ${s.total.toFixed(1)} ` +
      `(${s.components.map((c) => `${c.id} ${c.points.toFixed(1)}`).join(', ')})\n`,
  );
}

describe('drill 1, feel the grip (issue #37)', () => {
  it('reports the validation stopping distances for the same speed, within 5 % (V1 to V3)', async () => {
    const dry = await runPart(0, correct());
    const snow = await runPart(1, correct());
    report('correct', dry);
    report('correct', snow);
    for (const [part, surface] of [
      [dry, 'dryAsphalt'],
      [snow, 'packedSnow'],
    ] as const) {
      expect(part.report.result.outcome).toBe('completed');
      expect(part.report.result.reason).toBe('stopped');
      const speed = part.report.score.stoppingStartSpeed as number;
      const distance = part.report.score.stoppingDistance as number;
      // The same speed: within 2 km/h of the drill's 50 km/h at the line.
      expect(Math.abs(speed * 3.6 - 50)).toBeLessThan(2);
      const reference = validationStop(surface, speed);
      process.stdout.write(
        `drill 1 ${part.partId}: ${distance.toFixed(2)} m, validation from the same speed ` +
          `${reference.toFixed(2)} m (${((distance / reference - 1) * 100).toFixed(1)} %)\n`,
      );
      expect(Math.abs(distance / reference - 1)).toBeLessThan(0.05);
    }
    const ratio =
      (snow.report.score.stoppingDistance as number) /
      (dry.report.score.stoppingDistance as number);
    expect(ratio).toBeGreaterThanOrEqual(2);
    expect(ratio).toBeLessThanOrEqual(3.5);
    const result = drillResult(drill, [dry, snow]);
    expect(result.finished).toBe(true);
    expect(result.outcome).toBe('completed');
    expect(result.total).toBeCloseTo((dry.report.score.total + snow.report.score.total) / 2, 9);
  }, 60_000);

  it('scores the correct technique clearly higher than speeding and stabbing at the brake', async () => {
    const good = [await runPart(0, correct()), await runPart(1, correct())];
    const bad = [await runPart(0, speedingAndStabbing), await runPart(1, speedingAndStabbing)];
    for (const p of good) report('correct', p);
    for (const p of bad) report('speeding and stabbing', p);
    const goodTotal = drillResult(drill, good).total;
    const badTotal = drillResult(drill, bad).total;
    process.stdout.write(
      `drill 1 score: correct ${goodTotal.toFixed(1)}, mistake ${badTotal.toFixed(1)}\n`,
    );
    expect(goodTotal).toBeGreaterThan(90);
    expect(goodTotal - badTotal).toBeGreaterThan(20);
    // The mistake also stops longer on each surface.
    for (let i = 0; i < 2; i++) {
      expect(bad[i]?.report.score.stoppingDistance as number).toBeGreaterThan(
        good[i]?.report.score.stoppingDistance as number,
      );
    }
  }, 120_000);

  it('scores pumping the brake from the same speed clearly lower than press and hold', async () => {
    // The speed is the drill's on both runs, so the gap is the braking alone (no prevention loss).
    const good = [await runPart(0, correct()), await runPart(1, correct())];
    const pumped = [await runPart(0, holdSpeedAndPump), await runPart(1, holdSpeedAndPump)];
    for (const p of pumped) report('held speed, pumped', p);
    const goodTotal = drillResult(drill, good).total;
    const pumpedTotal = drillResult(drill, pumped).total;
    process.stdout.write(
      `drill 1 score: press and hold ${goodTotal.toFixed(1)}, pumped ${pumpedTotal.toFixed(1)}\n`,
    );
    for (let i = 0; i < 2; i++) {
      expect(pumped[i]?.report.result.outcome).toBe('completed');
      const speed = pumped[i]?.report.score.stoppingStartSpeed as number;
      expect(Math.abs(speed * 3.6 - 50)).toBeLessThan(2);
      // Pumping throws away braking time: the stop is longer on each surface.
      expect(pumped[i]?.report.score.stoppingDistance as number).toBeGreaterThan(
        (good[i]?.report.score.stoppingDistance as number) * 1.2,
      );
    }
    expect(goodTotal - pumpedTotal).toBeGreaterThan(8);
  }, 120_000);

  it('makes the snow stop longer than the dry one whatever the pedal and the speed', async () => {
    const rows: string[] = [];
    for (const brake of [0.6, 0.8, 1]) {
      let last: { dry: number; snow: number } | null = null;
      for (const throttle of [0, 0.25, 0.6]) {
        const dry = await runPart(0, correct(brake, throttle));
        const snow = await runPart(1, correct(brake, throttle));
        const d = {
          dry: dry.report.score.stoppingDistance as number,
          snow: snow.report.score.stoppingDistance as number,
        };
        rows.push(
          `brake ${brake}, throttle ${throttle}: dry ${d.dry.toFixed(1)} m from ` +
            `${((dry.report.score.stoppingStartSpeed as number) * 3.6).toFixed(1)} km/h, snow ${d.snow.toFixed(1)} m from ` +
            `${((snow.report.score.stoppingStartSpeed as number) * 3.6).toFixed(1)} km/h`,
        );
        expect(d.snow).toBeGreaterThan(d.dry);
        // No wheel locked under ABS: progressive braking in full.
        for (const p of [dry, snow]) expect(p.report.score.techniqueChecks[0]?.score).toBe(1);
        if (last !== null) {
          expect(d.dry).toBeGreaterThan(last.dry);
          expect(d.snow).toBeGreaterThan(last.snow);
        }
        last = d;
      }
    }
    process.stdout.write(`drill 1 across inputs:\n  ${rows.join('\n  ')}\n`);
  }, 300_000);
});

/**
 * The drill's reference input trace (issue #51), from the correct driver of each part (`correct()`: hold the speed, brake hard at the line and hold): written to
 * src/scenarios/referenceTraces/ only with WRITE_REFERENCE_TRACES=1
 * (scripts/generate-reference-traces.sh); referenceTraces.test.ts drives it again and scores it.
 */
describe.runIf(WRITE_REFERENCE_TRACES)('drill 1, reference trace', () => {
  it('writes the correct technique of each part', async () => {
    for (const part of drill.parts) {
      const { messages } = await runThroughLoop({
        scenario: { ...drill.scenario, start: part.start },
        seconds: 35,
        fps: 60,
        driver: correct(),
      });
      writeReferenceTrace(drill.id, part.id, replayRecordOf(messages));
    }
  }, 120_000);
});
