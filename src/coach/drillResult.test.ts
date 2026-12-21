import { describe, expect, it } from 'vitest';
import { createDrillRegistry, type DrillEntry } from '../scenarios/drills';
import { tinyScenario } from '../scenarios/examples/tiny';
import type { RunOutcome } from '../scenarios/types';
import {
  drillResult,
  nextDrillPart,
  reportDrillPart,
  stoppingDistancesLine,
  stopComparison,
  type DrillPartResult,
} from './drillResult';
import type { ReplayRecord } from './replay';
import { DRILL_FAILED_TOTAL_CAP } from './score';

const twoParts = createDrillRegistry([
  {
    scenario: structuredClone(tinyScenario),
    titleKey: 'feelTheGrip',
    parts: [
      { id: 'dry', start: tinyScenario.start },
      { id: 'snow', start: { ...tinyScenario.start, offset: 1 } },
    ],
  },
]).get('tiny') as DrillEntry;

/** A reported part with only what the drill result reads. */
function part(
  partId: string,
  outcome: RunOutcome,
  total: number,
  stoppingDistance: number | null = null,
  uncappedTotal: number | null = null,
): DrillPartResult {
  const failedTotalCap =
    uncappedTotal === null ? null : { cap: DRILL_FAILED_TOTAL_CAP, uncappedTotal };
  return {
    partId,
    report: {
      result: { outcome },
      score: { total, stoppingDistance, failedTotalCap },
    } as DrillPartResult['report'],
  };
}

describe('drill result (owner-review R38)', () => {
  it('runs the parts in order, and stops after a failed part', () => {
    expect(nextDrillPart(twoParts, [])?.id).toBe('dry');
    expect(nextDrillPart(twoParts, [part('dry', 'completed', 90)])?.id).toBe('snow');
    expect(nextDrillPart(twoParts, [part('dry', 'failed', 40)])).toBeNull();
    expect(
      nextDrillPart(twoParts, [part('dry', 'completed', 90), part('snow', 'completed', 80)]),
    ).toBeNull();
  });

  it('scores the mean of the parts, a part not run counting 0', () => {
    const done = drillResult(twoParts, [
      part('dry', 'completed', 90),
      part('snow', 'completed', 80),
    ]);
    expect(done).toMatchObject({
      drillId: 'tiny',
      finished: true,
      outcome: 'completed',
      total: 85,
    });
    const failedSecond = drillResult(twoParts, [
      part('dry', 'completed', 90),
      part('snow', 'failed', 30),
    ]);
    expect(failedSecond).toMatchObject({ finished: true, outcome: 'failed', total: 60 });
    expect(failedSecond.failedTotalCap).toBeNull();
    expect(done.failedTotalCap).toBeNull();
    const abandoned = drillResult(twoParts, [part('dry', 'failed', 70)]);
    expect(abandoned).toMatchObject({ finished: false, outcome: 'failed', total: 35 });
  });

  it('holds a failed drill to the failed-run cap, as a failed run (owner-review R51)', () => {
    expect(twoParts.scoreOptions.failedTotalCap).toBe(DRILL_FAILED_TOTAL_CAP);
    // A good dry stop, then a snow part that failed and was capped from 90 to 60: the mean of the
    // parts is 77.5, above what any failed run may score.
    const failedSnow = drillResult(twoParts, [
      part('dry', 'completed', 95),
      part('snow', 'failed', 60, null, 90),
    ]);
    expect(failedSnow).toMatchObject({ finished: true, outcome: 'failed', total: 60 });
    // The note gives what the drill would have scored with no cap: (95 + 90) / 2.
    expect(failedSnow.failedTotalCap).toEqual({ cap: DRILL_FAILED_TOTAL_CAP, uncappedTotal: 92.5 });
    // A failed first part already scores at most 30 (60 and a part not run at 0): no drill cap.
    const failedDry = drillResult(twoParts, [part('dry', 'failed', 60, null, 90)]);
    expect(failedDry).toMatchObject({ finished: false, outcome: 'failed', total: 30 });
    expect(failedDry.failedTotalCap).toBeNull();
    // The cap holds a failed drill only: a completed drill above it keeps its mean.
    const completed = drillResult(twoParts, [
      part('dry', 'completed', 95),
      part('snow', 'completed', 90),
    ]);
    expect(completed).toMatchObject({ outcome: 'completed', total: 92.5, failedTotalCap: null });
    // Exactly at the cap: nothing lowered, no note.
    const atCap = drillResult(twoParts, [
      part('dry', 'completed', 60),
      part('snow', 'failed', 60, null, 75),
    ]);
    expect(atCap).toMatchObject({ outcome: 'failed', total: 60, failedTotalCap: null });
  });

  it('refuses a part the drill does not have and a record of another scenario', () => {
    const record = { header: { scenarioId: 'other' } } as ReplayRecord;
    expect(reportDrillPart(twoParts, 2, record)).toEqual({
      ok: false,
      message: 'drill "tiny" has no part 2',
    });
    const built = reportDrillPart(twoParts, 0, record);
    expect(built.ok).toBe(false);
  });

  it('shows the stopping distances of a finished drill side by side, in whole metres', () => {
    const both = drillResult(twoParts, [
      part('dry', 'completed', 99, 12.01),
      part('snow', 'completed', 100, 26.6),
    ]);
    expect(stoppingDistancesLine(both)).toBe('Stopping distance: dry 12 m, packed snow 27 m.');
    // Not before the drill is over, nor without a stop on every part.
    expect(stoppingDistancesLine(drillResult(twoParts, [part('dry', 'failed', 40, 20)]))).toBe(
      null,
    );
    const noStop = drillResult(twoParts, [
      part('dry', 'completed', 99, 12),
      part('snow', 'failed', 30, null),
    ]);
    expect(stoppingDistancesLine(noStop)).toBeNull();
  });

  it('compares the stops of a finished drill: distances, references and the ratio (issue #167)', () => {
    const withReference = (p: DrillPartResult, reference: number): DrillPartResult => ({
      ...p,
      report: { ...p.report, score: { ...p.report.score, stoppingReference: reference } },
    });
    const both = drillResult(twoParts, [
      withReference(part('dry', 'completed', 99, 12), 12),
      withReference(part('snow', 'completed', 100, 28.8), 33),
    ]);
    const comparison = stopComparison(both);
    expect(comparison?.stops).toEqual([
      { partId: 'dry', metres: 12, reference: 12, startSpeed: null },
      { partId: 'snow', metres: 28.8, reference: 33, startSpeed: null },
    ]);
    expect(comparison?.ratio).toBeCloseTo(2.4, 10);
    // No speed at braking: no same-speed ratio.
    expect(comparison?.sameSpeedRatio).toBeNull();
    // No reference given: null, not undefined.
    const bare = stopComparison(
      drillResult(twoParts, [part('dry', 'completed', 99, 10), part('snow', 'completed', 90, 25)]),
    );
    expect(bare?.stops.map((s) => s.reference)).toEqual([null, null]);
    // Braked at 44 km/h on dry and 39 km/h on snow: the snow stop is brought to 44 km/h with the
    // square of the speeds, so 1.7 times becomes about 2.2 times.
    const withSpeed = (p: DrillPartResult, kmh: number): DrillPartResult => ({
      ...p,
      report: { ...p.report, score: { ...p.report.score, stoppingStartSpeed: kmh / 3.6 } },
    });
    const unequal = stopComparison(
      drillResult(twoParts, [
        withSpeed(part('dry', 'completed', 99, 10), 44),
        withSpeed(part('snow', 'completed', 90, 17), 39),
      ]),
    );
    expect(unequal?.ratio).toBeCloseTo(1.7, 10);
    expect(unequal?.sameSpeedRatio).toBeCloseTo(1.7 * (44 / 39) ** 2, 10);
    expect(unequal?.stops.map((s) => s.startSpeed)).toEqual([44 / 3.6, 39 / 3.6]);
    // Nothing to compare: the drill not finished, or a part without a stop.
    expect(stopComparison(drillResult(twoParts, [part('dry', 'failed', 40, 20)]))).toBeNull();
    expect(
      stopComparison(
        drillResult(twoParts, [part('dry', 'completed', 99, 12), part('snow', 'failed', 30, null)]),
      ),
    ).toBeNull();
  });
});
