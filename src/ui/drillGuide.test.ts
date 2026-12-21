import { describe, expect, it } from 'vitest';
import { markerPromptText } from '../coach/feedback';
import { DRILL_FAILED_TOTAL_CAP, SCORE_COMPONENT_IDS } from '../coach/score';
import { createDrillRegistry, DRILL_SOURCES, DRILLS, type DrillEntry } from '../scenarios/drills';
import { drillBrief, drillInfo, drillScoreSummary, drillWeights, failReasons } from './drillGuide';
import { STRINGS } from './strings';

const drill = (id: string) => DRILLS.get(id) as DrillEntry;
const PLANNED_KEYS = Object.keys(STRINGS.drills.planned).sort();

/** Every string under `value`, by path (function values left out). */
function strings(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([k, v]) => strings(v, path === '' ? k : `${path}.${k}`));
}

describe('drill guide: what each drill asks (issue #163)', () => {
  it('has a goal and a speed-limit zone for every planned drill, and no em dash', () => {
    expect(Object.keys(STRINGS.drillGuide.goals).sort()).toEqual(PLANNED_KEYS);
    expect(Object.keys(STRINGS.drillGuide.zones).sort()).toEqual(PLANNED_KEYS);
    for (const [path, text] of strings(STRINGS.drillGuide))
      expect(text, path).not.toMatch(/\u2014/);
    for (const key of PLANNED_KEYS) {
      const steps = STRINGS.coach.drills[key as keyof typeof STRINGS.coach.drills].steps;
      expect(steps, key).not.toMatch(/\u2014/);
    }
  });

  it('gives every drill a brief: its goal, the aids it switches off, the speed to hold, its steps', () => {
    for (const d of DRILLS.drills) {
      const b = drillBrief(d, 0, 'kmh');
      expect(b, d.id).not.toBeNull();
      expect(b?.goal).toBe(STRINGS.drillGuide.goals[d.titleKey]);
      expect(b?.text.endsWith(STRINGS.coach.drills[d.titleKey].steps), d.id).toBe(true);
      const { aids, speed } = d.parts[0]?.start ?? d.scenario.start;
      expect(b?.text.includes(STRINGS.drillGuide.aidOff.abs), d.id).toBe(!aids.abs);
      expect(b?.text.includes(STRINGS.drillGuide.aidOff.esc), d.id).toBe(!aids.esc);
      // The speed held is the start speed, in the unit chosen; a drill from rest holds none.
      const kmh = Math.round(speed * 3.6);
      expect(b?.text.includes(`Hold about ${kmh} km/h`), d.id).toBe(speed > 0);
      expect(drillBrief(d, d.parts.length, 'kmh')).toBeNull();
    }
    expect(drillBrief(drill('drill-1-feel-the-grip'), 0, 'mph')?.text).toMatch(
      /^Hold about 31 mph, no faster\. At the stop line, /,
    );
  });

  it('names the part in a drill of several parts, and no part in a drill of one', () => {
    const grip = drill('drill-1-feel-the-grip');
    expect(drillBrief(grip, 0, 'kmh')?.part).toBe('Part 1 of 2: dry road');
    expect(drillBrief(grip, 1, 'kmh')?.part).toBe('Part 2 of 2: packed snow');
    for (const d of DRILLS.drills) {
      if (d.parts.length === 1) expect(drillBrief(d, 0, 'kmh')?.part, d.id).toBeNull();
    }
  });

  it('marks the action point of every drill that starts moving with a cue that says the action', () => {
    for (const d of DRILLS.drills) {
      const cues = d.scenario.markers.filter((m) => m.prompt !== null);
      if (d.scenario.start.speed === 0) {
        // Drill 4 starts at rest: its action is at the start, in the brief's steps.
        expect(cues, d.id).toEqual([]);
        continue;
      }
      expect(cues.length, d.id).toBeGreaterThan(0);
      for (const m of cues) expect(markerPromptText(m.prompt as string), m.id).not.toBeNull();
    }
    const cue = (id: string, marker: string) =>
      markerPromptText(drill(id).scenario.markers.find((m) => m.id === marker)?.prompt ?? '');
    // The stops: brake at the line, on both of drill 1's lanes.
    expect(cue('drill-1-feel-the-grip', 'pad-brake-dry')).toMatch(
      /^Brake now: press hard and hold/,
    );
    expect(cue('drill-1-feel-the-grip', 'pad-brake-snow')).toMatch(
      /^Brake now: press hard and hold/,
    );
    expect(cue('drill-2-abs-stop', 'lane-brake')).toMatch(/^Brake now: press hard and hold/);
    expect(cue('drill-3-abs-off', 'lane-brake')).toMatch(/^Brake now: firm, but not hard enough/);
    expect(cue('drill-5-understeer', 'curve-entry')).toMatch(/^Ease off\./);
    expect(cue('drill-6-lift-off', 'lift-off-brake')).toMatch(/brake now/i);
    expect(cue('drill-6-lift-off', 'lift-off-recover')).toMatch(/^Ease off\. Do not brake\./);
    expect(cue('drill-7-overcorrection', 'lane-brake')).toMatch(/^Change lanes now\./);
  });
});

describe('drill guide: what the score rewards, from the drill scoring (issue #163)', () => {
  it("says drill 1's scoring as the code has it", () => {
    expect(drillScoreSummary(drill('drill-1-feel-the-grip'), 'kmh')).toBe(
      'Score out of 100. Correct technique 30: progressive braking. ' +
        'Prevention (speed) 25: 50 km/h or less before the stop line. ' +
        'Reaction time, smoothness and overcorrection 40: smooth steering and pedals, and any skid caught quickly without swinging the other way (with no skid, reaction time and overcorrection score in full). ' +
        'Outcome 5: finish the drill, and stop within 12 m (dry road) and 33 m (packed snow), measured from where you start braking. ' +
        'Each part is scored, and the drill score is their mean. ' +
        'A failed run (off the road, a hit or out of time) scores 60 at most.',
    );
  });

  it("says drill 2's weighted check, its scaled stop and its clear line", () => {
    const text = drillScoreSummary(drill('drill-2-abs-stop'), 'kmh');
    expect(text).toContain(
      'Correct technique 30: press and hold with ABS, no pumping with ABS (counts twice) and steer around the obstacle.',
    );
    expect(text).toContain('stop within 33 m from 50 km/h');
    expect(text).toContain('not stopped before the clear line');
  });

  it("follows every drill's weights, checks, safe speed, parts and cap", () => {
    for (const d of DRILLS.drills) {
      const text = drillScoreSummary(d, 'kmh');
      const w = drillWeights(d);
      expect(SCORE_COMPONENT_IDS.reduce((sum, id) => sum + w[id], 0)).toBe(100);
      expect(text, d.id).toContain(`Correct technique ${w.technique}:`);
      expect(text, d.id).toContain(`Prevention (speed) ${w.prevention}:`);
      expect(text, d.id).toContain(
        `overcorrection ${w.reactionTime + w.smoothness + w.overcorrection}:`,
      );
      expect(text, d.id).toContain(`Outcome ${w.outcome}:`);
      for (const id of d.successCriteria.techniqueChecks) {
        const label = STRINGS.postRun.checks[id];
        expect(text.toLowerCase(), `${d.id} ${id}`).toContain(label.toLowerCase());
        const weight = d.scoreOptions.techniqueWeights?.[id] ?? 1;
        if (weight === 2)
          expect(text, `${d.id} ${id}`).toContain(`${label.slice(1)} (counts twice)`);
      }
      expect(text, d.id).toContain(`${Math.round(d.successCriteria.safeSpeed * 3.6)} km/h or less`);
      expect(text, d.id).toContain(`${STRINGS.drillGuide.zones[d.titleKey]}.`);
      expect(text.includes(STRINGS.drillGuide.score.meanOfParts), d.id).toBe(d.parts.length > 1);
      expect(text, d.id).toContain(`scores ${DRILL_FAILED_TOTAL_CAP} at most.`);
      expect(failReasons(d).length, d.id).toBeGreaterThan(0);
    }
    // Drill 7 moves 10 points from prevention to overcorrection (owner-review R44).
    const seven = drillScoreSummary(drill('drill-7-overcorrection'), 'kmh');
    expect(seven).toContain('Prevention (speed) 15:');
    expect(seven).toContain('overcorrection 50:');
  });

  it('changes when the drill scoring changes', () => {
    const source = DRILL_SOURCES.find((s) => s.titleKey === 'absStop');
    if (source === undefined) throw new Error('no drill 2');
    const [changed] = createDrillRegistry([
      {
        ...source,
        scoreOptions: {
          ...source.scoreOptions,
          weights: {
            technique: 40,
            prevention: 20,
            reactionTime: 10,
            smoothness: 10,
            overcorrection: 10,
            outcome: 10,
          },
          techniqueWeights: { steerAroundObstacle: 3 },
          failedTotalCap: 50,
        },
      },
    ]).drills;
    const text = drillScoreSummary(changed as DrillEntry, 'mph');
    expect(text).toContain('Correct technique 40:');
    expect(text).toContain('steer around the obstacle (counts 3 times)');
    expect(text).toContain('Prevention (speed) 20: 31 mph or less');
    expect(text).toContain('overcorrection 30:');
    expect(text).toContain('Outcome 10:');
    expect(text).toContain('scores 50 at most.');
  });

  it('gives the drill list its goal, steps, score line and cited technique', () => {
    for (const d of DRILLS.drills) {
      const info = drillInfo(d, 'kmh');
      expect(info?.goal, d.id).toBe(drillBrief(d, 0, 'kmh')?.goal);
      expect(info?.steps, d.id).toBe(drillBrief(d, 0, 'kmh')?.text);
      expect(info?.score, d.id).toBe(drillScoreSummary(d, 'kmh'));
      expect(info?.technique, d.id).toBe(STRINGS.coach.drills[d.titleKey].brief);
    }
  });
});
