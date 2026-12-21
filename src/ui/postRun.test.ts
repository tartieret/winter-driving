import { describe, expect, it } from 'vitest';
import type { DrillPartResult, DrillResult } from '../coach/drillResult';
import type { CoachEvent, ReactionEvent } from '../coach/events';
import { feedbackLines, type FeedbackLine } from '../coach/feedback';
import type { ScoreBreakdown } from '../coach/score';
import { kmhToMetresPerSecond } from '../physics/units';
import type { RunResult } from '../scenarios/run';
import {
  comparisonView,
  describeInputs,
  eventText,
  MAX_EVENTS_PER_PART,
  mergeFeedback,
  postRunPrimary,
  postRunView,
  reactionKind,
  runEvents,
} from './postRun';
import { STRINGS } from './strings';

const S = STRINGS.postRun;

function breakdown(over: Partial<ScoreBreakdown> = {}): ScoreBreakdown {
  return {
    total: 80,
    components: [
      { id: 'technique', weight: 30, fraction: 1, points: 30 },
      { id: 'prevention', weight: 25, fraction: 1, points: 25 },
      { id: 'reactionTime', weight: 15, fraction: 0.5, points: 7.5 },
      { id: 'smoothness', weight: 15, fraction: 0.5, points: 7.5 },
      { id: 'overcorrection', weight: 10, fraction: 1, points: 10 },
      { id: 'outcome', weight: 5, fraction: 0, points: 0 },
    ],
    techniqueChecks: [{ id: 'progressiveBraking', score: 0.75, weight: 1, judged: true }],
    skids: [],
    zoneSpeed: null,
    stoppingDistance: null,
    stoppingStartSpeed: null,
    stoppingReference: null,
    outcome: 'completed',
    ...over,
  } as ScoreBreakdown;
}

function runResult(over: Partial<RunResult> = {}): RunResult {
  return {
    scenarioId: 'drill',
    reason: 'stopped',
    outcome: 'completed',
    endCondition: null,
    time: 9.04,
    step: 9040,
    markersCrossed: [],
    objectsHit: [],
    ...over,
  } as RunResult;
}

function part(
  partId: string,
  score: ScoreBreakdown,
  events: CoachEvent[] = [],
  result: RunResult = runResult(),
): DrillPartResult {
  return {
    partId,
    report: { result, events, score, feedback: feedbackLines(events, score) },
  };
}

const frontSkid: CoachEvent = {
  kind: 'skidOnset',
  time: 2.04,
  step: 2040,
  skid: 0,
  type: 'front',
  direction: 1,
};

describe('comparisonView (issue #167)', () => {
  const result = (dry: number, snow: number, refs = true): DrillResult => ({
    drillId: 'drill-1',
    parts: [
      part('dry', breakdown({ stoppingDistance: dry, stoppingReference: refs ? 12 : null })),
      part('snow', breakdown({ stoppingDistance: snow, stoppingReference: refs ? 33 : null })),
    ],
    finished: true,
    outcome: 'completed',
    total: 90,
    failedTotalCap: null,
  });

  it('draws the bars to a scale from 0 that holds the longest stop and the references', () => {
    const view = comparisonView(result(12, 29), 'kmh');
    expect(view?.rows.map((r) => [r.value, r.share, r.referenceShare])).toEqual([
      ['12 m', 12 / 35, 12 / 35],
      ['29 m', 29 / 35, 33 / 35],
    ]);
    expect(view?.summary).toBe(
      'On packed snow the car needed 2.4 times the distance it needed on the dry road.',
    );
    expect(view?.referenceNote).toContain('dry road 12 m, packed snow 33 m');
    // A snow stop past every reference sets the scale; the bar ends at the scale's end or before.
    const long = comparisonView(result(12, 41), 'kmh');
    expect(long?.rows[1]?.share).toBeCloseTo(41 / 45, 10);
    for (const r of long?.rows ?? []) expect(r.share).toBeLessThanOrEqual(1);
  });

  it('says when the stops are about the same, or when the snow stop was shorter', () => {
    expect(comparisonView(result(20, 20.5), 'kmh')?.summary).toBe(
      'On packed snow the car needed about the same distance as on the dry road.',
    );
    expect(comparisonView(result(20, 16), 'kmh')?.summary).toContain('0.8 times');
  });

  it('compares at the same speed when the speeds at braking differ by more than 2 km/h (R60)', () => {
    const at = (dry: number, snow: number, dryKmh: number, snowKmh: number): DrillResult => ({
      drillId: 'drill-1',
      parts: [
        part(
          'dry',
          breakdown({ stoppingDistance: dry, stoppingStartSpeed: kmhToMetresPerSecond(dryKmh) }),
        ),
        part(
          'snow',
          breakdown({ stoppingDistance: snow, stoppingStartSpeed: kmhToMetresPerSecond(snowKmh) }),
        ),
      ],
      finished: true,
      outcome: 'completed',
      total: 90,
      failedTotalCap: null,
    });
    // 10 m from 44 km/h, 17 m from 39 km/h: 1.7 times raw, 17 * (44/39)^2 / 10 = 2.2 at 44 km/h.
    const apart = comparisonView(at(10, 17, 44, 39), 'kmh');
    expect(apart?.summary).toBe(
      'You braked at 44 km/h on the dry road and 39 km/h on packed snow. At the same speed, the car would need about 2.2 times the distance on packed snow (braking distance grows with the square of speed).',
    );
    expect(apart?.rows.map((r) => r.speed)).toEqual(['from 44 km/h', 'from 39 km/h']);
    // The driver's unit: mph.
    const mph = comparisonView(at(10, 17, 44, 39), 'mph');
    expect(mph?.rows.map((r) => r.speed)).toEqual(['from 27 mph', 'from 24 mph']);
    expect(mph?.summary).toContain(
      'You braked at 27 mph on the dry road and 24 mph on packed snow.',
    );
    // Within 2 km/h: the raw ratio, no speed clause.
    expect(comparisonView(at(10, 17, 44, 42.5), 'kmh')?.summary).toBe(
      'On packed snow the car needed 1.7 times the distance it needed on the dry road.',
    );
    // Scaled to about the same, and scaled below 1.
    expect(comparisonView(at(20, 16.5, 50, 45), 'kmh')?.summary).toContain(
      'about the same distance on packed snow',
    );
    expect(comparisonView(at(20, 12, 50, 45), 'kmh')?.summary).toContain(
      'about 0.7 times the distance on packed snow, less this time',
    );
    // Every comparison says where its distances count from.
    expect(apart?.measuredNote).toBe(S.compare.measuredFrom);
  });

  it('leaves out the references when the drill gives none', () => {
    const view = comparisonView(result(12, 29, false), 'kmh');
    expect(view?.referenceNote).toBeNull();
    expect(view?.rows.map((r) => r.referenceShare)).toEqual([null, null]);
  });
});

describe('describeInputs', () => {
  it('names each input change by its direction', () => {
    expect(
      describeInputs([
        { channel: 'brake', delta: -0.4 },
        { channel: 'steer', delta: 0.2 },
      ]),
    ).toBe(`${S.inputs.brakeOff}, ${S.inputs.steerLeft}`);
    expect(describeInputs([{ channel: 'steer', delta: -0.1 }])).toBe(S.inputs.steerRight);
    expect(describeInputs([{ channel: 'throttle', delta: 0.3 }])).toBe(S.inputs.throttleOn);
    expect(describeInputs([])).toBe(S.inputs.none);
  });
});

describe('eventText', () => {
  it('says whether a reaction follows the drill technique, with its time', () => {
    const base = { kind: 'reaction', time: 2.5, step: 2500, skid: 0, reactionTime: 0.46 } as const;
    const changes = [{ channel: 'throttle', delta: -0.5 }] as const;
    expect(eventText({ ...base, first: true, correct: true, changes: [...changes] })).toBe(
      S.events.reaction('first', 0.46, S.inputs.throttleOff, true),
    );
    expect(eventText({ ...base, first: true, correct: false, changes: [...changes] })).toContain(
      '0.5 s after the skid began',
    );
  });

  it('tells a corrected reaction from one in a window the growing slide opened again', () => {
    const r = (time: number, first: boolean, correct: boolean): ReactionEvent => ({
      kind: 'reaction',
      time,
      step: time * 1000,
      skid: 0,
      reactionTime: time - 2,
      first,
      correct,
      changes: [{ channel: 'steer', delta: -0.2 }],
    });
    const wrong = r(2.3, true, false);
    const fixed = r(2.6, false, true);
    expect(reactionKind(wrong, null)).toBe('first');
    expect(reactionKind(fixed, wrong)).toBe('corrected');
    // Drill 7 (R44): after a correct reaction the slide grows again; the next reaction, right or
    // wrong, is the first of a new window.
    expect(reactionKind(r(3.4, false, false), fixed)).toBe('again');
    expect(reactionKind(r(3.4, false, true), fixed)).toBe('again');
    expect(eventText(r(3.4, false, false), fixed)).toBe(
      S.events.reaction('again', 1.4, S.inputs.steerRight, false),
    );
    expect(S.events.reaction('again', 1.4, 'x', false)).toMatch(/^The slide grew again\./);
  });
});

describe('runEvents', () => {
  it('lists events in time order with their times, ending with the run end', () => {
    const recovery: CoachEvent = {
      kind: 'recovery',
      time: 3.9,
      step: 3900,
      skid: 0,
      duration: 1.86,
      peakBodySlipAngle: 0.1,
    };
    const listed = runEvents(
      [recovery, frontSkid],
      runResult({ objectsHit: [{ objectIndex: 0, object: 'cone', time: 3 }] }),
    );
    expect(listed.events).toEqual([
      { time: '2.0 s', text: S.events.frontSkid },
      { time: '3.0 s', text: S.events.hit },
      { time: '3.9 s', text: S.events.recovered(1.86) },
      { time: '9.0 s', text: S.events.end.completed },
    ]);
    expect(listed.more).toBe(0);
    expect(listed.quiet).toBe(false);
  });

  it('labels each reaction of a skid by its place, a reopened window included', () => {
    const r = (time: number, first: boolean, correct: boolean): CoachEvent => ({
      kind: 'reaction',
      time,
      step: time * 1000,
      skid: 0,
      reactionTime: time - 1,
      first,
      correct,
      changes: [{ channel: 'steer', delta: 0.2 }],
    });
    const listed = runEvents(
      [r(1.4, true, true), r(2.5, false, false), r(2.9, false, true)],
      runResult({}),
    );
    expect(listed.events.map((e) => e.text)).toEqual([
      S.events.reaction('first', 0.4, S.inputs.steerLeft, true),
      S.events.reaction('again', 1.5, S.inputs.steerLeft, false),
      S.events.reaction('corrected', 1.9, S.inputs.steerLeft, true),
      S.events.end.completed,
    ]);
  });

  it('says when nothing happened before the run end', () => {
    const listed = runEvents([], runResult({}));
    expect(listed.quiet).toBe(true);
    expect(listed.events).toEqual([{ time: '9.0 s', text: S.events.end.completed }]);
  });

  it('caps a long list and counts the rest, keeping the run end', () => {
    const many: CoachEvent[] = Array.from({ length: 20 }, (_, i) => ({
      kind: 'pumping',
      time: i * 0.1,
      step: i * 100,
      reapplies: 2,
    }));
    const listed = runEvents(many, runResult({ outcome: 'failed' }));
    expect(listed.events).toHaveLength(MAX_EVENTS_PER_PART);
    expect(listed.events.at(-1)?.text).toBe(S.events.end.failed);
    expect(listed.more).toBe(20 - (MAX_EVENTS_PER_PART - 1));
  });
});

describe('mergeFeedback', () => {
  const line = (key: FeedbackLine['key'], tone: FeedbackLine['tone']): FeedbackLine => ({
    key,
    tone,
    text: key,
  });

  it('keeps each line once, grouped by tone, and drops "all good" when there is a fix', () => {
    const merged = mergeFeedback([
      [line('allGood', 'good')],
      [line('events.frontSkid', 'info'), line('components.smoothness', 'fix')],
      [line('components.smoothness', 'fix'), line('events.recovered', 'good')],
    ]);
    expect(merged.map((l) => l.key)).toEqual([
      'events.frontSkid',
      'components.smoothness',
      'events.recovered',
    ]);
  });

  it('keeps "all good" when nothing is to fix', () => {
    expect(mergeFeedback([[line('allGood', 'good')]]).map((l) => l.key)).toEqual(['allGood']);
  });

  it('names the parts each "To work on" line came from, in a drill of several parts', () => {
    const merged = mergeFeedback(
      [
        [line('events.frontSkid', 'info'), line('components.smoothness', 'fix')],
        [line('components.smoothness', 'fix'), line('components.reactionTime', 'fix')],
      ],
      ['dry', 'packed snow'],
    );
    expect(merged.map((l) => [l.key, l.parts])).toEqual([
      ['events.frontSkid', []],
      ['components.smoothness', ['dry', 'packed snow']],
      ['components.reactionTime', ['packed snow']],
    ]);
    expect(S.toneParts(S.tones.fix, ['packed snow'])).toBe('To work on (packed snow)');
  });
});

describe('postRunView', () => {
  it('shows a one-part drill: outcome, score, breakdown with its checks, events, coaching', () => {
    const score = breakdown();
    const result: DrillResult = {
      drillId: 'drill',
      parts: [part('run', score, [frontSkid])],
      finished: true,
      outcome: 'completed',
      total: 80,
      failedTotalCap: null,
    };
    const view = postRunView({
      drillTitle: 'Feel the grip',
      partIds: ['run'],
      result,
      speedUnit: 'kmh',
    });
    expect(view.title).toBe(S.title('Feel the grip'));
    expect(view.outcomeLines).toEqual([S.outcome.completed]);
    expect(view.score).toBe('Score: 80 / 100');
    expect(view.scoreNotes).toEqual([]);
    expect(view.breakdown.head).toEqual([S.componentColumn, S.pointsColumn]);
    expect(view.breakdown.rows[0]).toEqual({ label: S.components.technique, cells: ['30.0 / 30'] });
    expect(view.breakdown.rows[1]).toEqual({
      label: S.checks.progressiveBraking,
      sub: true,
      cells: ['75 %'],
    });
    expect(view.breakdown.rows).toHaveLength(7);
    expect(view.stops).toBeNull();
    // One part: nothing to compare.
    expect(view.comparison).toBeNull();
    expect(view.events).toHaveLength(1);
    expect(view.events[0]?.heading).toBeNull();
    expect(view.events[0]?.events[0]?.text).toBe(S.events.frontSkid);
    // The coaching lines are the coach's own (cited) strings, unchanged.
    expect(view.coaching).toEqual(mergeFeedback([result.parts[0]?.report.feedback ?? []]));
    for (const l of view.coaching) expect(l.text.length).toBeGreaterThan(0);
  });

  it('shows the two stops of drill 1 side by side, with the speed at braking', () => {
    const dry = breakdown({
      stoppingDistance: 14.6,
      stoppingStartSpeed: kmhToMetresPerSecond(50),
      stoppingReference: 15,
    });
    const snow = breakdown({
      total: 60,
      stoppingDistance: 41.2,
      stoppingStartSpeed: kmhToMetresPerSecond(49.6),
      stoppingReference: 40,
    });
    const view = postRunView({
      drillTitle: 'Feel the grip',
      partIds: ['dry', 'snow'],
      result: {
        drillId: 'drill-1',
        parts: [part('dry', dry), part('snow', snow)],
        finished: true,
        outcome: 'completed',
        total: 70,
        failedTotalCap: null,
      },
      speedUnit: 'kmh',
    });
    expect(view.stops?.head).toEqual(['', 'dry', 'packed snow']);
    expect(view.stops?.rows).toEqual([
      { label: S.speedAtBraking, cells: ['50 km/h', '50 km/h'] },
      { label: S.stoppingDistance, cells: ['15 m', '41 m'] },
      { label: S.referenceDistance, cells: ['15 m', '40 m'] },
    ]);
    expect(view.breakdown.head).toEqual([S.componentColumn, 'dry', 'packed snow']);
    expect(view.breakdown.rows.at(-1)).toEqual({
      label: S.partTotal,
      cells: ['80.0 / 100', '60.0 / 100'],
    });
    expect(view.scoreNotes).toEqual([S.meanOfParts]);
    // The two stops compared as bars to one scale (issue #167): 41.2 m is the longest, so 45 m.
    expect(view.comparison).toEqual({
      title: S.compare.title,
      rows: [
        {
          partId: 'dry',
          label: 'Dry road',
          value: '15 m',
          speed: 'from 50 km/h',
          share: 14.6 / 45,
          referenceShare: 15 / 45,
          ariaLabel: 'Dry road: 15 m, braking from 50 km/h',
        },
        {
          partId: 'snow',
          label: 'Packed snow',
          value: '41 m',
          speed: 'from 50 km/h',
          share: 41.2 / 45,
          referenceShare: 40 / 45,
          ariaLabel: 'Packed snow: 41 m, braking from 50 km/h',
        },
      ],
      // 50 and 49.6 km/h: within 2 km/h, so the raw ratio (owner-review R60).
      summary: 'On packed snow the car needed 2.8 times the distance it needed on the dry road.',
      measuredNote: S.compare.measuredFrom,
      referenceNote:
        'The white tick on each bar is the distance this drill allows, from published brake tests: dry road 15 m, packed snow 40 m.',
    });
    expect(view.events.map((g) => g.heading)).toEqual([
      S.eventsPart('dry'),
      S.eventsPart('packed snow'),
    ]);
    // Every "To work on" line names the parts it came from; no other line does.
    for (const l of view.coaching) {
      if (l.tone === 'fix') expect(l.parts.length).toBeGreaterThan(0);
      else expect(l.parts).toEqual([]);
    }
  });

  it('shows speeds in mph when the driver chose it', () => {
    const score = breakdown({ stoppingDistance: 20, stoppingStartSpeed: 22.352 });
    const view = postRunView({
      drillTitle: 'ABS emergency stop',
      partIds: ['run'],
      result: {
        drillId: 'd',
        parts: [part('run', score)],
        finished: true,
        outcome: 'completed',
        total: 80,
        failedTotalCap: null,
      },
      speedUnit: 'mph',
    });
    expect(view.stops?.head).toEqual(['', S.thisRun]);
    expect(view.stops?.rows[0]?.cells).toEqual(['50 mph']);
    expect(view.stops?.rows).toHaveLength(2);
  });

  it('says why a drill failed and which parts were not driven', () => {
    const failed = breakdown({ total: 20, outcome: 'failed' });
    const view = postRunView({
      drillTitle: 'Feel the grip',
      partIds: ['dry', 'snow'],
      result: {
        drillId: 'drill-1',
        parts: [part('dry', failed, [], runResult({ reason: 'leftRoad', outcome: 'failed' }))],
        finished: false,
        outcome: 'failed',
        total: 10,
        failedTotalCap: null,
      },
      speedUnit: 'kmh',
    });
    expect(view.outcome).toBe('failed');
    expect(view.outcomeLines).toEqual([S.outcome.failed.leftRoad, S.outcome.partsNotRun(1, 2)]);
    expect(view.breakdown.rows[0]?.cells[1]).toBe(S.notRun);
    expect(view.breakdown.rows.at(-1)?.cells).toEqual(['20.0 / 100', S.notRun]);
  });

  it('notes a failed-run cap when the score reports one', () => {
    const capped = {
      ...breakdown({ total: 30, outcome: 'failed' }),
      failedTotalCap: { cap: 30, uncappedTotal: 62.4 },
    };
    const view = postRunView({
      drillTitle: 'Braking without ABS',
      partIds: ['run'],
      result: {
        drillId: 'd',
        parts: [part('run', capped, [], runResult({ reason: 'collision', outcome: 'failed' }))],
        finished: true,
        outcome: 'failed',
        total: 30,
        failedTotalCap: null,
      },
      speedUnit: 'kmh',
    });
    expect(view.scoreNotes).toEqual([S.capped(30, 62.4)]);
    expect(view.outcomeLines).toEqual([S.outcome.failed.collision]);
  });

  it('notes the drill cap once, with the whole drill uncapped, when it held a multi-part drill', () => {
    // Drill 1: a dry stop at 95, then a snow part that ran off the pad (90 before its cap).
    const dry = breakdown({ total: 95 });
    const snow = {
      ...breakdown({ total: 60, outcome: 'failed' }),
      failedTotalCap: { cap: 60, uncappedTotal: 90 },
    };
    const view = postRunView({
      drillTitle: 'Feel the grip',
      partIds: ['dry', 'snow'],
      result: {
        drillId: 'drill-1',
        parts: [
          part('dry', dry),
          part('snow', snow, [], runResult({ reason: 'leftRoad', outcome: 'failed' })),
        ],
        finished: true,
        outcome: 'failed',
        total: 60,
        failedTotalCap: { cap: 60, uncappedTotal: 92.5 },
      },
      speedUnit: 'kmh',
    });
    expect(view.score).toBe('Score: 60 / 100');
    expect(view.scoreNotes).toEqual([S.meanOfParts, S.capped(60, 92.5)]);
  });

  it('never words a recording-limit end as anything but the limit', () => {
    expect(S.outcome.failed.recordLimit).toContain('recording limit');
  });
});

describe('postRunPrimary (issue #165, R59)', () => {
  it('offers Retry first after a failed run, with or without a next drill', () => {
    expect(postRunPrimary('failed', true)).toBe('retry');
    expect(postRunPrimary('failed', false)).toBe('retry');
  });

  it('offers the next drill after a completed run, or the drill list after the last one', () => {
    expect(postRunPrimary('completed', true)).toBe('next');
    expect(postRunPrimary('completed', false)).toBe('drillList');
  });
});

describe('post-run keys line', () => {
  it('names N and P only when the next drill and the replay are there', () => {
    expect(STRINGS.postRun.keys(true, true)).toBe(
      'Enter: the highlighted button. R: retry. N: next drill. P: replay. Esc: drill list.',
    );
    expect(STRINGS.postRun.keys(false, false)).toBe(
      'Enter: the highlighted button. R: retry. Esc: drill list.',
    );
  });
});
