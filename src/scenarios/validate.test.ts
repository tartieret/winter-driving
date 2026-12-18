import { describe, expect, it } from 'vitest';
import { TINY_ROAD_LENGTH, tinyScenario } from './examples/tiny';
import { roadLength } from './types';
import type { ScenarioError } from './validate';
import { SCENARIO_LIMITS, formatScenarioErrors, validateScenario } from './validate';

// Tests write malformed data on purpose, so the copy they edit is untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/** A deep copy of the tiny scenario as untyped data, changed by `edit`. */
function tinyWith(edit: (data: Untyped) => void): unknown {
  const data: Untyped = structuredClone(tinyScenario);
  edit(data);
  return data;
}

function errorsOf(data: unknown): ScenarioError[] {
  const result = validateScenario(data);
  if (result.ok) throw new Error('expected the scenario to be rejected');
  return result.errors;
}

/** Expect exactly one error, at `path`, whose message contains `fragment`. */
function expectOneError(data: unknown, path: string, fragment: string): void {
  const errors = errorsOf(data);
  expect(errors, formatScenarioErrors(errors)).toHaveLength(1);
  expect(errors[0]?.path).toBe(path);
  expect(errors[0]?.message).toContain(fragment);
}

describe('validateScenario: valid data', () => {
  it('accepts the tiny scenario and returns an equal, fresh copy', () => {
    const result = validateScenario(tinyScenario);
    if (!result.ok) throw new Error(formatScenarioErrors(result.errors));
    expect(result.scenario).toEqual(tinyScenario);
    expect(result.scenario).not.toBe(tinyScenario);
    expect(result.scenario.roads[0]).not.toBe(tinyScenario.roads[0]);
  });

  it('accepts the scenario after a JSON round trip', () => {
    const result = validateScenario(JSON.parse(JSON.stringify(tinyScenario)));
    expect(result.ok).toBe(true);
  });

  it('sums segment lengths into the road length', () => {
    expect(tinyScenario.roads.map(roadLength)).toEqual([TINY_ROAD_LENGTH]);
  });

  it('accepts a free drive without scoring or end conditions', () => {
    const data = tinyWith((d) => {
      d.kind = 'freeDrive';
      d.scoring = null;
      d.run = { timeLimit: null, endConditions: [] };
    });
    expect(validateScenario(data).ok).toBe(true);
  });

  it('accepts boundary values: grade ±15 %, radius ±10 m, start at the road end', () => {
    const data = tinyWith((d) => {
      d.roads[0].segments[0].grade = 0.15;
      d.roads[0].segments[1].grade = -0.15;
      d.roads[0].segments[2].radius = -10;
      d.start.station = TINY_ROAD_LENGTH;
    });
    const result = validateScenario(data);
    expect(result.ok, result.ok ? '' : formatScenarioErrors(result.errors)).toBe(true);
  });
});

describe('validateScenario: invalid data', () => {
  it.each([[null], [42], ['scenario'], [[]], [new Map()]])('rejects a non-object (%o)', (value) => {
    const errors = errorsOf(value);
    expect(errors[0]?.path).toBe('');
  });

  it('rejects an unknown key, at any depth', () => {
    expectOneError(
      tinyWith((d) => (d.gripMultiplier = 1.5)),
      'gripMultiplier',
      'unknown key',
    );
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[0].friction = 0.3)),
      'roads[0].segments[0].friction',
      'unknown key',
    );
    expectOneError(
      tinyWith((d) => (d.start.throttle = 1)),
      'start.throttle',
      'unknown key',
    );
  });

  it('rejects a missing key', () => {
    expectOneError(
      tinyWith((d) => delete d.terrain.seed),
      'terrain.seed',
      'is required',
    );
  });

  it('rejects an inherited key in place of an own one', () => {
    const data = tinyWith((d) => {
      const aids = Object.create({ abs: true }) as Record<string, unknown>;
      aids.tcs = true;
      aids.esc = true;
      d.start.aids = aids;
    });
    const errors = errorsOf(data);
    expect(errors.map((e) => e.path)).toContain('start.aids');
  });

  it('rejects the wrong format version', () => {
    expectOneError(
      tinyWith((d) => (d.formatVersion = 2)),
      'formatVersion',
      'must be 1',
    );
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a string', '100'],
  ])('rejects a length that is %s', (_label, value) => {
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[0].length = value)),
      'roads[0].segments[0].length',
      'finite number',
    );
  });

  it('rejects a zero or negative length and width', () => {
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[0].length = 0)),
      'roads[0].segments[0].length',
      'greater than 0',
    );
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[1].width = -7)),
      'roads[0].segments[1].width',
      'greater than 0',
    );
  });

  it('rejects a grade steeper than 15 %', () => {
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[0].grade = 0.16)),
      'roads[0].segments[0].grade',
      'between',
    );
  });

  it('rejects a radius under 10 m and a clothoid sharper than 1/10 m', () => {
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[2].radius = 9.9)),
      'roads[0].segments[2].radius',
      'at least 10 m',
    );
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[2].radius = -5)),
      'roads[0].segments[2].radius',
      'at least 10 m',
    );
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[1].curvatureEnd = 0.2)),
      'roads[0].segments[1].curvatureEnd',
      'between',
    );
  });

  it('rejects a road whose half-width reaches its smallest radius (arcs and clothoid ends)', () => {
    // Half-width 15 m on an arc of radius 15 m: the inner edge would fold over the centre.
    expectOneError(
      tinyWith((d) => {
        d.roads[0].segments[2].radius = -15;
        d.roads[0].segments[2].width = 30;
      }),
      'roads[0].segments[2].width',
      'less than the arc radius (15 m; got width 30 m)',
    );
    // Just under the radius is accepted.
    expect(
      validateScenario(
        tinyWith((d) => {
          d.roads[0].segments[2].radius = -15;
          d.roads[0].segments[2].width = 29.9;
        }),
      ).ok,
    ).toBe(true);
    // A clothoid is checked at its sharper end, whichever end that is and whatever its sign.
    expectOneError(
      tinyWith((d) => {
        d.roads[0].segments[1].curvatureStart = -0.05;
        d.roads[0].segments[1].curvatureEnd = 0;
        d.roads[0].segments[1].width = 40;
      }),
      'roads[0].segments[1].width',
      'smallest radius of the clothoid',
    );
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[1].width = 200)),
      'roads[0].segments[1].width',
      '(100 m; got width 200 m)',
    );
    // A straight, or a clothoid with zero curvature at both ends, has no limit but maxWidth.
    expect(
      validateScenario(
        tinyWith((d) => {
          d.roads[0].segments[0].width = 150;
          d.roads[0].segments[1].curvatureEnd = 0;
          d.roads[0].segments[1].width = 150;
        }),
      ).ok,
    ).toBe(true);
  });

  it('rejects an unknown segment kind and an arc without a radius', () => {
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[0].kind = 'spiral')),
      'roads[0].segments[0].kind',
      'one of',
    );
    expectOneError(
      tinyWith((d) => delete d.roads[0].segments[2].radius),
      'roads[0].segments[2].radius',
      'is required',
    );
    expectOneError(
      tinyWith((d) => (d.roads[0].segments[0].radius = 50)),
      'roads[0].segments[0].radius',
      'unknown key',
    );
  });

  it('rejects a road with no segments', () => {
    expectOneError(
      tinyWith((d) => (d.roads[0].segments = [])),
      'roads[0].segments',
      'at least 1',
    );
  });

  it('rejects an unknown surface', () => {
    expectOneError(
      tinyWith((d) => (d.surfacePatches[0].surface = 'blackIce')),
      'surfacePatches[0].surface',
      'one of',
    );
  });

  it('rejects a station range outside the road or reversed', () => {
    expectOneError(
      tinyWith((d) => (d.surfacePatches[0].stationEnd = TINY_ROAD_LENGTH + 1)),
      'surfacePatches[0].stationEnd',
      'within the road',
    );
    expectOneError(
      tinyWith((d) => (d.scenery.shaded[0].stationStart = 190)),
      'scenery.shaded[0].stationEnd',
      'greater than stationStart',
    );
    expectOneError(
      tinyWith((d) => (d.objects[0].station = -1)),
      'objects[0].station',
      'between 0',
    );
  });

  it('rejects a patch offset beyond the road edge', () => {
    expectOneError(
      tinyWith((d) => (d.surfacePatches[0].offsetMax = 3.6)),
      'surfacePatches[0].offsetMax',
      'within the road',
    );
  });

  it('rejects an object beyond the terrain', () => {
    expectOneError(
      tinyWith((d) => (d.objects[2].offset = -40)),
      'objects[2].offset',
      'within the road and its terrain',
    );
  });

  it('rejects a reference to a missing road or marker', () => {
    expectOneError(
      tinyWith((d) => (d.start.road = 'other')),
      'start.road',
      'names no road',
    );
    expectOneError(
      tinyWith((d) => (d.run.endConditions[1].marker = 'nowhere')),
      'run.endConditions[1].marker',
      'names no marker',
    );
  });

  it('rejects duplicate road and marker ids', () => {
    expectOneError(
      tinyWith((d) => (d.markers[0].id = 'finish')),
      'markers[1].id',
      'repeats',
    );
    const errors = errorsOf(tinyWith((d) => d.roads.push(structuredClone(d.roads[0]))));
    expect(errors.map((e) => e.path)).toEqual(['roads[1].id']);
  });

  it('rejects a malformed id', () => {
    expectOneError(
      tinyWith((d) => (d.id = '<img src=x>')),
      'id',
      'identifier',
    );
    expectOneError(
      tinyWith((d) => (d.id = 'a'.repeat(SCENARIO_LIMITS.maxIdLength + 1))),
      'id',
      'identifier',
    );
  });

  it('rejects a start state out of range', () => {
    expectOneError(
      tinyWith((d) => (d.start.speed = 61)),
      'start.speed',
      'between 0 and 60',
    );
    expectOneError(
      tinyWith((d) => (d.start.gear = 2.5)),
      'start.gear',
      'integer',
    );
    expectOneError(
      tinyWith((d) => (d.start.gear = -1)),
      'start.gear',
      'between 0 and 6',
    );
    expectOneError(
      tinyWith((d) => (d.start.offset = 3.6)),
      'start.offset',
      'within the road',
    );
    expectOneError(
      tinyWith((d) => (d.start.aids.abs = 'on')),
      'start.aids.abs',
      'true or false',
    );
  });

  it('rejects a drill without scoring and a free drive with scoring', () => {
    expectOneError(
      tinyWith((d) => (d.scoring = null)),
      'scoring',
      'required for a drill',
    );
    expectOneError(
      tinyWith((d) => (d.kind = 'freeDrive')),
      'scoring',
      'null in free drive',
    );
  });

  it('rejects unknown and repeated technique checks, and an empty list', () => {
    expectOneError(
      tinyWith((d) => d.scoring.techniqueChecks.push('driftNicely')),
      'scoring.techniqueChecks[2]',
      'one of',
    );
    expectOneError(
      tinyWith((d) => d.scoring.techniqueChecks.push('noAbsPumping')),
      'scoring.techniqueChecks[2]',
      'repeats',
    );
    expectOneError(
      tinyWith((d) => (d.scoring.techniqueChecks = [])),
      'scoring.techniqueChecks',
      'at least 1',
    );
  });

  it('rejects an unknown end condition and a bad time limit', () => {
    expectOneError(
      tinyWith((d) => (d.run.endConditions[0].kind = 'spunOut')),
      'run.endConditions[0].kind',
      'one of',
    );
    expectOneError(
      tinyWith((d) => (d.run.timeLimit = 0)),
      'run.timeLimit',
      'greater than 0',
    );
  });

  it('accepts a heading tolerance on a crossed line only, in (0, π] rad (R29)', () => {
    const ok = validateScenario(
      tinyWith((d) => (d.run.endConditions[1].headingTolerance = Math.PI / 4)),
    );
    expect(ok.ok && ok.scenario.run.endConditions[1]).toEqual({
      kind: 'crossedLine',
      marker: 'finish',
      outcome: 'completed',
      headingTolerance: Math.PI / 4,
    });
    // Absent stays absent: old data reads the same.
    const plain = validateScenario(tinyScenario);
    expect(plain.ok && 'headingTolerance' in (plain.scenario.run.endConditions[1] ?? {})).toBe(
      false,
    );
    expectOneError(
      tinyWith((d) => (d.run.endConditions[1].headingTolerance = 0)),
      'run.endConditions[1].headingTolerance',
      'greater than 0',
    );
    expectOneError(
      tinyWith((d) => (d.run.endConditions[1].headingTolerance = 4)),
      'run.endConditions[1].headingTolerance',
      'at most',
    );
    expectOneError(
      tinyWith((d) => (d.run.endConditions[0].headingTolerance = 1)),
      'run.endConditions[0].headingTolerance',
      'unknown key',
    );
  });

  it("accepts wheels 'any' and an edge margin on leftRoad only (R42)", () => {
    const ok = validateScenario(
      tinyWith((d) => {
        d.run.endConditions[2].wheels = 'any';
        d.run.endConditions[2].edgeMargin = 0.4;
      }),
    );
    expect(ok.ok && ok.scenario.run.endConditions[2]).toEqual({
      kind: 'leftRoad',
      outcome: 'failed',
      wheels: 'any',
      edgeMargin: 0.4,
    });
    // Absent stays absent: old data reads the same.
    const plain = validateScenario(tinyScenario);
    expect(plain.ok && plain.scenario.run.endConditions[2]).toEqual({
      kind: 'leftRoad',
      outcome: 'failed',
    });
    expectOneError(
      tinyWith((d) => (d.run.endConditions[2].wheels = 'some')),
      'run.endConditions[2].wheels',
      'must be one of',
    );
    expectOneError(
      tinyWith((d) => (d.run.endConditions[2].edgeMargin = -0.1)),
      'run.endConditions[2].edgeMargin',
      'between 0 and 10',
    );
    expectOneError(
      tinyWith((d) => (d.run.endConditions[2].edgeMargin = 11)),
      'run.endConditions[2].edgeMargin',
      'between 0 and 10',
    );
    expectOneError(
      tinyWith((d) => (d.run.endConditions[3].wheels = 'any')),
      'run.endConditions[3].wheels',
      'unknown key',
    );
  });

  it('rejects an oversized list', () => {
    const errors = errorsOf(
      tinyWith(
        (d) => (d.objects = new Array(SCENARIO_LIMITS.maxListLength + 1).fill(d.objects[0])),
      ),
    );
    expect(errors.map((e) => e.path)).toEqual(['objects']);
  });

  it('reports every problem, up to the error cap', () => {
    const errors = errorsOf(
      tinyWith((d) => {
        d.roads[0].segments[0].grade = 1;
        d.start.speed = -1;
        d.terrain.seed = 1.5;
      }),
    );
    expect(errors.map((e) => e.path)).toEqual([
      'roads[0].segments[0].grade',
      'terrain.seed',
      'start.speed',
    ]);
    const many = errorsOf(tinyWith((d) => (d.markers = new Array(500).fill(42))));
    expect(many).toHaveLength(SCENARIO_LIMITS.maxErrors);
  });

  it('rejects a __proto__ key from JSON as unknown and pollutes nothing', () => {
    const json = JSON.stringify(tinyScenario).replace(
      '{"formatVersion"',
      '{"__proto__":{"polluted":true},"formatVersion"',
    );
    const errors = errorsOf(JSON.parse(json));
    expect(errors.map((e) => e.path)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects a sparse array (a hole) instead of skipping it', () => {
    expectOneError(
      tinyWith((d) => (d.roads[0].segments = new Array(1))),
      'roads[0].segments[0]',
      'hole',
    );
    expectOneError(
      tinyWith((d) => {
        d.objects = [d.objects[0]];
        d.objects.length = 2;
      }),
      'objects[1]',
      'hole',
    );
  });

  it('reports a duplicate id at its index in the input', () => {
    const errors = errorsOf(
      tinyWith((d) => (d.roads = [42, d.roads[0], structuredClone(d.roads[0])])),
    );
    expect(errors.map((e) => e.path)).toEqual(['roads[0]', 'roads[2].id']);
    expectOneError(
      tinyWith((d) => d.markers.push(structuredClone(d.markers[0]))),
      `markers[${tinyScenario.markers.length}].id`,
      'repeats the marker id',
    );
  });

  it('rejects a drill that cannot end: no time limit and no end condition', () => {
    expectOneError(
      tinyWith((d) => (d.run = { timeLimit: null, endConditions: [] })),
      'run.endConditions',
      'must be able to end',
    );
  });

  it.each([
    ['without a time limit', null],
    ['with a time limit', 60],
  ])('rejects a drill whose end conditions can only fail (%s)', (_label, timeLimit) => {
    expectOneError(
      tinyWith((d) => {
        d.run = {
          timeLimit,
          endConditions: [
            { kind: 'leftRoad', outcome: 'failed' },
            { kind: 'collision', outcome: 'failed' },
          ],
        };
      }),
      'run.endConditions',
      '"completed"',
    );
  });

  it('turns a throwing getter or Proxy trap into an error instead of throwing', () => {
    const getter = tinyWith((d) => {
      Object.defineProperty(d.terrain, 'seed', {
        enumerable: true,
        get() {
          throw new Error('hostile');
        },
      });
    });
    expectOneError(getter, '', 'could not be read');
    const proxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('hostile');
        },
      },
    );
    expectOneError(proxy, '', 'could not be read');
  });
});
