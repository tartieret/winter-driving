import { describe, expect, it } from 'vitest';
import { PLANNED_DRILLS } from '../app/drills';
import { drillRunReport } from '../coach/drillReport';
import { drillPrompt } from '../coach/feedback';
import { DRILL_FAILED_TOTAL_CAP, SCORING_CALIBRATION } from '../coach/score';
import { COACH_MESSAGE_SOURCES } from '../coach/sources';
import { STRINGS } from '../ui/strings';
import { ABS_OFF_DRILL_ID, ABS_OFF_SCORE_OPTIONS, absOffDrillScenario } from './absOffDrill';
import { DRILLS } from './drills';
import { SNOWBANK_PROFILE } from './terrain';
import { TRAINING_STARTS } from './trainingArea';
import { validateScenario } from './validate';

describe('drill 3: braking without ABS (issue #39)', () => {
  it('is registered under its planned id and title (R28)', () => {
    const planned = PLANNED_DRILLS[2];
    expect(planned).toEqual({ id: ABS_OFF_DRILL_ID, titleKey: 'absOff' });
    const entry = DRILLS.get(ABS_OFF_DRILL_ID);
    expect(entry?.titleKey).toBe('absOff');
    expect(entry?.scenario).toEqual(absOffDrillScenario());
    // Its scoring options travel with the registry entry (the shared report, drillReport.ts), with
    // the failed-run cap of every drill (owner-review R51).
    expect(entry?.scoreOptions).toEqual({
      failedTotalCap: DRILL_FAILED_TOTAL_CAP,
      ...ABS_OFF_SCORE_OPTIONS,
    });
  });

  it('is a valid drill on the training area, ABS off and fixed', () => {
    const scenario = absOffDrillScenario();
    expect(validateScenario(scenario).ok).toBe(true);
    expect(scenario.kind).toBe('drill');
    expect(scenario.start).toEqual(TRAINING_STARTS.drill3);
    expect(scenario.start.aids.abs).toBe(false);
    expect(scenario.start.driverMayChangeAids).toBe(false);
    // A fresh copy each call.
    expect(absOffDrillScenario()).not.toBe(scenario);
  });

  it('fails on a cone or a wheel on the snowbank, completes on a stop, never on a line (R29)', () => {
    const entry = DRILLS.get(ABS_OFF_DRILL_ID);
    const criteria = entry?.successCriteria;
    expect(criteria?.failWhen.map((c) => c.kind)).toEqual(['collision', 'leftRoad']);
    // One wheel past the edge by the snowbank's rise fails the run, as drill 5 (R42).
    expect(entry?.scenario.run?.endConditions[1]).toEqual({
      kind: 'leftRoad',
      outcome: 'failed',
      wheels: 'any',
      edgeMargin: SNOWBANK_PROFILE.riseStart,
    });
    expect(criteria?.completeWhen.map((c) => c.kind)).toEqual(['stopped']);
    expect(criteria?.timeLimit).toBeGreaterThan(10);
    // The cones closing the right lane are in the scenario.
    const brakeLine = entry?.scenario.markers.find((m) => m.id === 'lane-brake');
    const cones = entry?.scenario.objects.filter(
      (o) => o.kind === 'cone' && o.station > (brakeLine?.station ?? Infinity),
    );
    expect(cones?.length).toBeGreaterThan(0);
  });

  it('scores threshold braking and easing off a locked brake, not ABS techniques', () => {
    const criteria = DRILLS.get(ABS_OFF_DRILL_ID)?.successCriteria;
    expect(criteria?.techniqueChecks).toEqual(['progressiveBraking', 'releaseLockedBrakesToSteer']);
    // The safe speed covers the approach, up to the braking line, at or above the start speed.
    const scenario = absOffDrillScenario();
    expect(criteria?.safeSpeedZone).toEqual({
      road: scenario.start.road,
      stationStart: scenario.start.station,
      stationEnd: scenario.markers.find((m) => m.id === 'lane-brake')?.station,
    });
    expect(criteria?.safeSpeed).toBeGreaterThanOrEqual(scenario.start.speed);
    // Threshold braking: the drill raises the friction use a braking sample needs.
    expect(SCORING_CALIBRATION.thresholdBrakingUse).toBe(0);
    expect(ABS_OFF_SCORE_OPTIONS.calibration?.thresholdBrakingUse).toBeGreaterThan(0.5);
    // Pulsing the brake key is the keyboard's threshold braking: a larger pedal-cycle allowance.
    expect(ABS_OFF_SCORE_OPTIONS.calibration?.pedalCycleAllowance).toBeGreaterThan(
      SCORING_CALIBRATION.pedalCycleAllowance * 10,
    );
    // No cap of its own: the registry gives every drill the same one (owner-review R51).
    expect(ABS_OFF_SCORE_OPTIONS.failedTotalCap).toBeUndefined();
  });

  it('prompts with the merged absOff coaching text, every line citing its source', () => {
    const prompt = drillPrompt('drill', 'absOff');
    expect(prompt).toEqual({
      brief: STRINGS.coach.drills.absOff.brief,
      steps: STRINGS.coach.drills.absOff.steps,
      cue: STRINGS.coach.drills.absOff.cue,
    });
    const keys = [
      'drills.absOff.brief',
      'drills.absOff.steps',
      'drills.absOff.cue',
      'checks.progressiveBraking',
      'checks.releaseLockedBrakesToSteer',
    ];
    for (const key of keys) {
      expect(COACH_MESSAGE_SOURCES[key]?.cites.length, key).toBeGreaterThan(0);
    }
    expect(COACH_MESSAGE_SOURCES['drills.absOff.brief']?.topics).toContain('absOff');
  });

  it('refuses the replay of another scenario', () => {
    const drill = DRILLS.get(ABS_OFF_DRILL_ID);
    if (drill === undefined) throw new Error('drill 3 is not registered');
    const report = drillRunReport(drill, {
      header: {
        scenarioId: 'drill-2-abs-stop',
        scenarioFormatVersion: 1,
        physicsStep: 0.001,
        start: TRAINING_STARTS.drill2,
      },
      inputs: [],
      snapshots: [],
      events: [],
      end: { reason: 'stopped', time: 0, step: 0 },
    });
    expect(report.ok).toBe(false);
  });
});
