import { describe, expect, it } from 'vitest';
import { LIFT_OFF_BRAKE_MARKER, LIFT_OFF_RECOVER_MARKER } from '../scenarios/drill6LiftOff';
import { DRILLS, type DrillEntry } from '../scenarios/drills';
import { RUN_EVENT } from '../scenarios/run';
import { trainingAreaScenario, TRAINING_STARTS } from '../scenarios/trainingArea';
import { DrillPromptModel, PROMPT_HOLD } from './drillPrompts';
import { STRINGS } from './strings';

const liftOff = DRILLS.get('drill-6-lift-off') as DrillEntry;
const absStop = DRILLS.get('drill-2-abs-stop') as DrillEntry;
const indexOf = (drill: DrillEntry, id: string) =>
  drill.scenario.markers.findIndex((m) => m.id === id);
const crossed = RUN_EVENT.markerCrossed;

describe('drill prompts on the road', () => {
  it("shows the drill's brief when the drill starts, and nothing in free drive", () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, liftOff.titleKey, true);
    expect(model.current).toEqual({ kind: 'brief', text: STRINGS.coach.drills.liftOff.brief });
    const free = { ...trainingAreaScenario(TRAINING_STARTS.drill6), kind: 'freeDrive' as const };
    model.startRun(free, null, true);
    expect(model.current).toBeNull();
  });

  it('a later part of a drill does not show the brief again', () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, liftOff.titleKey, false);
    expect(model.current).toBeNull();
  });

  it("shows drill 6's brake cue, then its drill cue, one at a time", () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, liftOff.titleKey, true);
    model.runEvent(crossed, 7, indexOf(liftOff, LIFT_OFF_BRAKE_MARKER));
    expect(model.current).toEqual({ kind: 'cue', text: STRINGS.coach.drills.liftOff.brakeCue });
    model.update(8);
    expect(model.current?.text).toBe(STRINGS.coach.drills.liftOff.brakeCue);
    model.runEvent(crossed, 8.5, indexOf(liftOff, LIFT_OFF_RECOVER_MARKER));
    expect(model.current).toEqual({ kind: 'cue', text: STRINGS.coach.drills.liftOff.cue });
  });

  it("shows drill 2's cue at its braking line", () => {
    const model = new DrillPromptModel();
    model.startRun(absStop.scenario, absStop.titleKey, true);
    const line = absStop.scenario.markers.findIndex((m) => m.prompt !== null);
    expect(line).toBeGreaterThanOrEqual(0);
    model.runEvent(crossed, 2.2, line);
    expect(model.current).toEqual({ kind: 'cue', text: STRINGS.coach.drills.absStop.cue });
  });

  it('ignores markers without a prompt, other events and unknown indices', () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, liftOff.titleKey, true);
    const exit = indexOf(liftOff, 'curve-exit');
    expect(liftOff.scenario.markers[exit]?.prompt).toBeNull();
    model.runEvent(crossed, 1, exit);
    model.runEvent(RUN_EVENT.collision, 1, indexOf(liftOff, LIFT_OFF_BRAKE_MARKER));
    model.runEvent(crossed, 1, 999);
    model.runEvent(crossed, 1, undefined);
    expect(model.current?.kind).toBe('brief');
  });

  it('a line goes after its hold time in simulation time, and on clear', () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, liftOff.titleKey, true);
    model.update(PROMPT_HOLD.brief - 0.01);
    expect(model.current?.kind).toBe('brief');
    model.update(PROMPT_HOLD.brief);
    expect(model.current).toBeNull();
    model.runEvent(crossed, 20, indexOf(liftOff, LIFT_OFF_BRAKE_MARKER));
    model.update(20 + PROMPT_HOLD.cue - 0.01);
    expect(model.current?.kind).toBe('cue');
    model.update(20 + PROMPT_HOLD.cue);
    expect(model.current).toBeNull();
    model.runEvent(crossed, 30, indexOf(liftOff, LIFT_OFF_BRAKE_MARKER));
    model.clear();
    expect(model.current).toBeNull();
  });

  it('every marker prompt of every registered drill shows a text', () => {
    for (const drill of DRILLS.drills) {
      const model = new DrillPromptModel();
      model.startRun(drill.scenario, drill.titleKey, false);
      drill.scenario.markers.forEach((m, i) => {
        model.runEvent(crossed, 0, i);
        if (m.prompt !== null) expect(model.current?.kind, m.id).toBe('cue');
      });
    }
  });
});
