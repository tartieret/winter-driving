import { describe, expect, it } from 'vitest';
import { LIFT_OFF_BRAKE_MARKER, LIFT_OFF_RECOVER_MARKER } from '../scenarios/drill6LiftOff';
import { DRILLS, type DrillEntry } from '../scenarios/drills';
import { RUN_EVENT } from '../scenarios/run';
import { trainingAreaScenario, TRAINING_STARTS } from '../scenarios/trainingArea';
import { drillBrief } from './drillGuide';
import { DrillPromptModel, PROMPT_HOLD } from './drillPrompts';
import { STRINGS } from './strings';

const drill = (id: string) => DRILLS.get(id) as DrillEntry;
const feelTheGrip = drill('drill-1-feel-the-grip');
const absStop = drill('drill-2-abs-stop');
const liftOff = drill('drill-6-lift-off');
const indexOf = (d: DrillEntry, id: string) => d.scenario.markers.findIndex((m) => m.id === id);
const crossed = RUN_EVENT.markerCrossed;
const brief = (d: DrillEntry, part = 0) => drillBrief(d, part, 'kmh');

describe('drill instruction bar', () => {
  it("shows the part's brief when the drill starts: goal, then what to do", () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, brief(liftOff));
    expect(model.current).toEqual({
      kind: 'brief',
      part: null,
      goal: STRINGS.drillGuide.goals['liftOff'],
      text: `${STRINGS.drillGuide.aidOff.esc} For this drill, hold about 62 km/h, no faster. ${STRINGS.coach.drills.liftOff.steps}`,
    });
  });

  it('shows nothing in free drive, even with a brief', () => {
    const model = new DrillPromptModel();
    const free = { ...trainingAreaScenario(TRAINING_STARTS.drill6), kind: 'freeDrive' as const };
    model.startRun(free, brief(liftOff));
    expect(model.current).toBeNull();
    model.runEvent(crossed, 1, 0);
    expect(model.current).toBeNull();
  });

  it('a drill of several parts names the part, in the brief and under the cue', () => {
    const model = new DrillPromptModel();
    model.startRun(feelTheGrip.scenario, brief(feelTheGrip, 0));
    expect(model.current?.part).toBe('Part 1 of 2: dry road');
    model.runEvent(crossed, 4, indexOf(feelTheGrip, 'pad-brake-dry'));
    expect(model.current).toEqual({
      kind: 'cue',
      part: 'Part 1 of 2: dry road',
      goal: null,
      text: 'Brake now: press hard and hold.',
    });
    model.startRun(feelTheGrip.scenario, brief(feelTheGrip, 1));
    expect(model.current?.kind).toBe('brief');
    expect(model.current?.part).toBe('Part 2 of 2: packed snow');
    model.runEvent(crossed, 4, indexOf(feelTheGrip, 'pad-brake-snow'));
    expect(model.current?.text).toBe(STRINGS.coach.drills.feelTheGrip.cue);
    expect(model.current?.part).toBe('Part 2 of 2: packed snow');
  });

  it('without a brief, a run starts with an empty bar', () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, null);
    expect(model.current).toBeNull();
  });

  it("shows drill 6's brake cue, then its drill cue, one at a time", () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, brief(liftOff));
    model.runEvent(crossed, 7, indexOf(liftOff, LIFT_OFF_BRAKE_MARKER));
    expect(model.current?.kind).toBe('cue');
    expect(model.current?.text).toBe(STRINGS.coach.drills.liftOff.brakeCue);
    model.update(8);
    expect(model.current?.text).toBe(STRINGS.coach.drills.liftOff.brakeCue);
    model.runEvent(crossed, 8.5, indexOf(liftOff, LIFT_OFF_RECOVER_MARKER));
    expect(model.current?.text).toBe(STRINGS.coach.drills.liftOff.cue);
  });

  it("shows drill 2's cue at its braking line", () => {
    const model = new DrillPromptModel();
    model.startRun(absStop.scenario, brief(absStop));
    const line = absStop.scenario.markers.findIndex((m) => m.prompt !== null);
    expect(line).toBeGreaterThanOrEqual(0);
    model.runEvent(crossed, 2.2, line);
    expect(model.current).toEqual({
      kind: 'cue',
      part: null,
      goal: null,
      text: STRINGS.coach.drills.absStop.cue,
    });
  });

  it('ignores markers without a prompt, other events and unknown indices', () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, brief(liftOff));
    const exit = indexOf(liftOff, 'curve-exit');
    expect(liftOff.scenario.markers[exit]?.prompt).toBeNull();
    model.runEvent(crossed, 1, exit);
    model.runEvent(RUN_EVENT.collision, 1, indexOf(liftOff, LIFT_OFF_BRAKE_MARKER));
    model.runEvent(crossed, 1, 999);
    model.runEvent(crossed, 1, undefined);
    expect(model.current?.kind).toBe('brief');
  });

  it('keeps the brief through the ready hold, with the start line until the run starts', () => {
    const model = new DrillPromptModel();
    model.startRun(absStop.scenario, brief(absStop));
    model.setReady(true);
    expect(model.ready).toBe(true);
    // The clock stands at 0 while the car waits: the brief stays however long the driver reads.
    model.update(0);
    expect(model.current?.kind).toBe('brief');
    model.setReady(false);
    expect(model.ready).toBe(false);
    expect(model.current?.kind).toBe('brief');
    model.setReady(true);
    model.clear();
    expect(model.ready).toBe(false);
    expect(STRINGS.drillRun.pressToStart).toBe('Press Space (or A on a gamepad) to start.');
  });

  it('a line goes after its hold time in simulation time, and on clear', () => {
    const model = new DrillPromptModel();
    model.startRun(liftOff.scenario, brief(liftOff));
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
    for (const d of DRILLS.drills) {
      const model = new DrillPromptModel();
      model.startRun(d.scenario, null);
      d.scenario.markers.forEach((m, i) => {
        model.runEvent(crossed, 0, i);
        if (m.prompt !== null) expect(model.current?.kind, m.id).toBe('cue');
      });
    }
  });
});
