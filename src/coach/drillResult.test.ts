import { describe, expect, it } from 'vitest';
import { createDrillRegistry, type DrillEntry } from '../scenarios/drills';
import { tinyScenario } from '../scenarios/examples/tiny';
import type { RunOutcome } from '../scenarios/types';
import { drillResult, nextDrillPart, scoreDrillPart, type DrillPartResult } from './drillResult';
import type { ReplayRecord } from './replay';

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

/** A scored part with only what the drill result reads. */
function part(partId: string, outcome: RunOutcome, total: number): DrillPartResult {
  return {
    partId,
    result: { outcome } as DrillPartResult['result'],
    score: { total } as DrillPartResult['score'],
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
    const abandoned = drillResult(twoParts, [part('dry', 'failed', 70)]);
    expect(abandoned).toMatchObject({ finished: false, outcome: 'failed', total: 35 });
  });

  it('refuses a part the drill does not have and a record of another scenario', () => {
    const record = { header: { scenarioId: 'other' } } as ReplayRecord;
    expect(scoreDrillPart(twoParts, 2, record)).toEqual({
      ok: false,
      message: 'drill "tiny" has no part 2',
    });
    const built = scoreDrillPart(twoParts, 0, record);
    expect(built.ok).toBe(false);
  });
});
