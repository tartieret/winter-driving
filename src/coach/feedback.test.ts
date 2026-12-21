import { describe, expect, it } from 'vitest';
import { PLANNED_DRILLS } from '../app/drills';
import { TECHNIQUE_CHECK_IDS, type TechniqueCheckId } from '../scenarios/types';
import { STRINGS } from '../ui/strings';
import type { CoachEvent } from './events';
import {
  drillPrompt,
  endOfSessionMessage,
  feedbackLines,
  markerPromptText,
  type FeedbackLine,
} from './feedback';
import {
  SCORE_COMPONENT_IDS,
  SCORE_WEIGHTS,
  type ScoreBreakdown,
  type ScoreComponentId,
} from './score';

const onset = (skid: number, type: 'front' | 'rear', time = 1): CoachEvent => ({
  kind: 'skidOnset',
  time,
  step: time * 1000,
  skid,
  type,
  direction: 1,
});
const recovery = (skid: number, time = 2): CoachEvent => ({
  kind: 'recovery',
  time,
  step: time * 1000,
  skid,
  duration: 1,
  peakBodySlipAngle: 0.1,
});
const overcorrection = (skid: number, time = 3): CoachEvent => ({
  kind: 'overcorrection',
  time,
  step: time * 1000,
  skid,
  previousSkid: skid - 1,
  sinceRecovery: 0.5,
});
const pumping = (time = 1): CoachEvent => ({
  kind: 'pumping',
  time,
  step: time * 1000,
  reapplies: 2,
});

/** A breakdown with the given fractions (default 1) and check scores (default 1). */
function breakdown(
  fractions: Partial<Record<ScoreComponentId, number>> = {},
  checks: Partial<Record<TechniqueCheckId, number>> = {},
  extra: Partial<ScoreBreakdown> = {},
): ScoreBreakdown {
  const ids = Object.keys(checks) as TechniqueCheckId[];
  return {
    total: 0,
    failedTotalCap: null,
    components: SCORE_COMPONENT_IDS.map((id) => {
      const fraction = fractions[id] ?? 1;
      return { id, weight: SCORE_WEIGHTS[id], fraction, points: fraction * SCORE_WEIGHTS[id] };
    }),
    techniqueChecks: ids.map((id) => ({ id, score: checks[id] ?? 1, weight: 1, exercised: true })),
    skids: [],
    zoneSpeed: 10,
    stoppingDistance: null,
    stoppingStartSpeed: null,
    stoppingReference: null,
    outcome: 'completed',
    ...extra,
  };
}

const keys = (lines: FeedbackLine[]) => lines.map((l) => l.key);

describe('drill prompts (spec 8.1)', () => {
  it('has a brief and a cue for each planned drill, and none in free drive', () => {
    for (const { titleKey } of PLANNED_DRILLS) {
      const prompt = drillPrompt('drill', titleKey);
      expect(prompt?.brief.length).toBeGreaterThan(20);
      expect(prompt?.cue.length).toBeGreaterThan(5);
      expect(drillPrompt('freeDrive', titleKey)).toBeNull();
    }
    expect(drillPrompt('drill', null)).toBeNull();
    expect(Object.keys(STRINGS.coach.drills).sort()).toEqual(
      Object.keys(STRINGS.drills.planned).sort(),
    );
  });
});

describe('marker prompts (spec 8.1)', () => {
  it("gives a drill's cue for its key, another string of its prompt for <key>-<field>", () => {
    expect(markerPromptText('absStop')).toBe(STRINGS.coach.drills.absStop.cue);
    expect(markerPromptText('liftOff')).toBe(STRINGS.coach.drills.liftOff.cue);
    expect(markerPromptText('liftOff-brakeCue')).toBe(STRINGS.coach.drills.liftOff.brakeCue);
    expect(markerPromptText('liftOff-cue')).toBe(STRINGS.coach.drills.liftOff.cue);
  });

  it('gives null for an unknown key, a missing field, the brief, or an inherited name', () => {
    for (const key of [
      'nope',
      'absStop-brakeCue',
      'liftOff-brief',
      'liftOff-brakeCue-x',
      'toString',
      'liftOff-toString',
    ]) {
      expect(markerPromptText(key), key).toBeNull();
    }
  });
});

describe('feedback lines', () => {
  it('has a message for every technique check', () => {
    for (const id of TECHNIQUE_CHECK_IDS) expect(STRINGS.coach.checks[id]).toBeTruthy();
  });

  it('says nothing is to fix on a clean scored run', () => {
    const lines = feedbackLines([], breakdown({}, { easeOffInSkid: 1 }));
    expect(keys(lines)).toEqual(['allGood']);
    expect(lines[0]?.text).toBe(STRINGS.coach.allGood);
  });

  it('describes each kind of skid once, in the order found', () => {
    const events = [onset(0, 'rear', 1), recovery(0, 2), onset(1, 'front', 4), onset(2, 'rear', 6)];
    const lines = feedbackLines(events, null);
    expect(keys(lines).slice(0, 2)).toEqual(['events.rearSkid', 'events.frontSkid']);
    expect(lines[0]?.tone).toBe('info');
    expect(keys(lines)).toContain('events.recovered');
  });

  it('lists the checks that lost points, most points lost first, with their instruction', () => {
    const lines = feedbackLines(
      [onset(0, 'rear')],
      breakdown(
        {},
        {
          easeOffInSkid: 0.5,
          brakeReleasedInRearSkid: 0,
          steerTowardIntendedPath: 1,
          straightenAsCarRecovers: 1,
        },
      ),
    );
    expect(keys(lines)).toEqual([
      'events.rearSkid',
      'checks.brakeReleasedInRearSkid',
      'checks.easeOffInSkid',
    ]);
    expect(lines[1]?.text).toBe(STRINGS.coach.checks.brakeReleasedInRearSkid);
    expect(lines[1]?.tone).toBe('fix');
  });

  it('leaves out a check that lost less than the minimum', () => {
    // 30 points over 4 checks: 0.99 loses 0.075 points.
    const b = breakdown(
      {},
      { easeOffInSkid: 0.99, gentleThrottle: 1, noAbsPumping: 1, steerAroundObstacle: 1 },
    );
    expect(keys(feedbackLines([], b))).toEqual(['allGood']);
    expect(keys(feedbackLines([], b, { minLostPoints: 0.01 }))).toEqual(['checks.easeOffInSkid']);
  });

  it('shows an action the driver never did as its instruction', () => {
    const lines = feedbackLines([], breakdown({}, { pressAndHoldWithAbs: 0, noAbsPumping: 1 }));
    expect(keys(lines)).toEqual(['checks.pressAndHoldWithAbs']);
  });

  it('says pumping once, from the check when the drill scores it, from the event otherwise', () => {
    const scored = feedbackLines([pumping()], breakdown({}, { noAbsPumping: 0 }));
    expect(keys(scored)).toEqual(['checks.noAbsPumping']);
    const freeDrive = feedbackLines([pumping()], null);
    expect(keys(freeDrive)).toEqual(['events.pumping']);
    expect(freeDrive[0]?.text).toMatch(/do not pump/i);
  });

  it('says overcorrection once, and no recovery praise after it', () => {
    const events = [
      onset(0, 'rear', 1),
      recovery(0, 2),
      onset(1, 'rear', 2.5),
      overcorrection(1, 2.5),
    ];
    const checked = feedbackLines(
      events,
      breakdown({ overcorrection: 0.4 }, { straightenAsCarRecovers: 0.5 }),
    );
    expect(keys(checked)).toEqual(['events.rearSkid', 'checks.straightenAsCarRecovers']);
    const unchecked = feedbackLines(
      events,
      breakdown({ overcorrection: 0.4 }, { easeOffInSkid: 1 }),
    );
    expect(keys(unchecked)).toEqual(['events.rearSkid', 'events.overcorrection']);
  });

  it('adds the score components that lost points, prevention only when the zone was reached', () => {
    const lines = feedbackLines(
      [],
      breakdown({ prevention: 0.2, reactionTime: 0.5, smoothness: 0.9 }, { easeOffInSkid: 1 }),
    );
    expect(keys(lines)).toEqual([
      'components.prevention',
      'components.reactionTime',
      'components.smoothness',
    ]);
    const noZone = feedbackLines(
      [],
      breakdown({ prevention: 0 }, { easeOffInSkid: 1 }, { zoneSpeed: null }),
    );
    expect(keys(noZone)).toEqual(['allGood']);
  });

  it('names a failed run, and a long stop on a completed one', () => {
    const failed = feedbackLines(
      [],
      breakdown({ outcome: 0 }, { easeOffInSkid: 1 }, { outcome: 'failed' }),
    );
    expect(keys(failed)).toEqual(['components.failed']);
    const longStop = feedbackLines(
      [],
      breakdown({ outcome: 0.6 }, { easeOffInSkid: 1 }, { stoppingDistance: 40 }),
    );
    expect(keys(longStop)).toEqual(['components.stoppingDistance']);
  });

  it('does not blame curve speed for a front skid in a braking run without ABS (drill 3)', () => {
    // A steered locked front wheel trips the front-skid detector with no curve and no safe-speed
    // loss: the line must name braking while steering, not tell the driver to slow down for curves.
    const lines = feedbackLines(
      [onset(0, 'front'), recovery(0)],
      breakdown({}, { progressiveBraking: 1, releaseLockedBrakesToSteer: 1 }),
    );
    expect(keys(lines)).toContain('events.frontSkid');
    expect(keys(lines)).not.toContain('components.prevention');
    const front = lines.find((l) => l.key === 'events.frontSkid')?.text;
    expect(front).not.toMatch(/slow down|curve was taken too fast/i);
    expect(front).toMatch(/braking hard while steering/i);
  });

  it('words the no-locked-wheel check as press and hold with ABS on (drill 1), not as threshold braking', () => {
    const lost = breakdown({}, { progressiveBraking: 0 });
    // ABS on (drill 1): press hard and hold, never "not hard enough to lock".
    const withAbs = feedbackLines([], lost, { abs: true });
    expect(keys(withAbs)).toEqual(['checksWithAbs.progressiveBraking']);
    expect(withAbs[0]?.text).toMatch(/press down hard on the brake pedal, and hold it down/i);
    expect(withAbs[0]?.text).not.toMatch(/not hard enough|progressively/i);
    // ABS off (drill 3) and the default: the technique without ABS.
    for (const lines of [feedbackLines([], lost, { abs: false }), feedbackLines([], lost)]) {
      expect(keys(lines)).toEqual(['checks.progressiveBraking']);
      expect(lines[0]?.text).toMatch(/not hard enough to lock the wheels/);
    }
    // A check with no ABS wording keeps its own with ABS on.
    expect(keys(feedbackLines([], breakdown({}, { gentleThrottle: 0 }), { abs: true }))).toEqual([
      'checks.gentleThrottle',
    ]);
  });

  it('gives the ABS stop drill (2) a front-skid line that does not blame braking and steering', () => {
    const lines = feedbackLines(
      [onset(0, 'front'), recovery(0)],
      breakdown({}, { pressAndHoldWithAbs: 1, steerAroundObstacle: 1, noAbsPumping: 1 }),
    );
    expect(keys(lines)).toContain('events.frontSkidAbsStop');
    expect(keys(lines)).not.toContain('events.frontSkid');
    const front = lines.find((l) => l.key === 'events.frontSkidAbsStop')?.text ?? '';
    expect(front).not.toMatch(/braking hard while steering|uses up the grip|slow down/i);
    expect(front).toMatch(/hold it down/i);
    expect(front).toMatch(/brake and steer at the same time/i);
  });

  it('gives no ease-off reaction-time line in the ABS stop drill (2), where the technique is to hold', () => {
    const absStop = feedbackLines(
      [onset(0, 'front'), recovery(0)],
      breakdown(
        { reactionTime: 0 },
        { pressAndHoldWithAbs: 1, steerAroundObstacle: 1, noAbsPumping: 1 },
      ),
    );
    expect(keys(absStop)).not.toContain('components.reactionTime');
    expect(absStop.map((l) => l.text).join(' ')).not.toMatch(/ease off/i);
    // Elsewhere a late correction still gets it.
    const curve = feedbackLines(
      [onset(0, 'front'), recovery(0)],
      breakdown({ reactionTime: 0 }, { noAddedLockInUndersteer: 1 }),
    );
    expect(keys(curve)).toContain('components.reactionTime');
  });

  it('keeps the plain front-skid line in free drive and in a curve drill', () => {
    const events = [onset(0, 'front')];
    expect(keys(feedbackLines(events, null))).toContain('events.frontSkid');
    const curve = feedbackLines(events, breakdown({}, { noAddedLockInUndersteer: 1 }));
    expect(keys(curve)).toContain('events.frontSkid');
  });

  it('gives every line the text of its key', () => {
    const lines = feedbackLines(
      [onset(0, 'front'), pumping()],
      breakdown({ smoothness: 0 }, { noAddedLockInUndersteer: 0 }),
    );
    for (const line of lines) {
      const [group, name] = line.key.split('.') as [string, string];
      const table = (STRINGS.coach as unknown as Record<string, Record<string, string>>)[group];
      expect(line.text).toBe(table?.[name]);
    }
  });
});

describe('end of session', () => {
  it('points to ICBC guidance and DriveBC', () => {
    const end = endOfSessionMessage();
    expect(end.icbcUrl).toContain('icbc.com');
    expect(end.driveBcUrl).toContain('drivebc.ca');
  });

  it('says the app is a practice aid and points to a real skid-control course (Product Rule 6)', () => {
    const text = endOfSessionMessage().lines.join(' ');
    expect(text).toMatch(/practice aid, not driving instruction/i);
    expect(text).toMatch(/skid-control course/i);
  });
});
