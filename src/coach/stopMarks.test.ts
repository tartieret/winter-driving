import { describe, expect, it } from 'vitest';
import { FEEL_THE_GRIP_ID } from '../scenarios/drill1FeelTheGrip';
import { DRILLS, type DrillEntry } from '../scenarios/drills';
import { buildRoadGeometry, roadSurfacePoint, sampleRoad } from '../scenarios/geometry';
import { TRAINING_LANES } from '../scenarios/trainingArea';
import { partStop, replayStopMarks, stopMarksOnLane } from './stopMarks';

const drill = DRILLS.get(FEEL_THE_GRIP_ID) as DrillEntry;
const geometries = drill.scenario.roads.map(buildRoadGeometry);
const line = (id: string) => drill.scenario.markers.find((m) => m.id === id);
const dryLine = line('pad-brake-dry');
const snowLine = line('pad-brake-snow');
/** Centre of gravity to nose, m (any value: the test places the car from it). */
const NOSE = 2;

/** The car at rest on `offset`, its nose `pastLine` m past the stop line, facing along the road. */
function carAt(offset: number, pastLine: number, yawOffset = 0) {
  const geometry = geometries[0];
  if (geometry === undefined || dryLine === undefined) throw new Error('no training area');
  const sample = sampleRoad(geometry, dryLine.station + pastLine - NOSE);
  return { position: roadSurfacePoint(sample, offset), heading: sample.heading + yawOffset };
}

describe('stop marks of drill 1 (issue #167)', () => {
  it('lists each part of drill 1 with its own stop line, side by side at one station', () => {
    expect(drill.parts.map((p) => p.stopLine)).toEqual(['pad-brake-dry', 'pad-brake-snow']);
    expect(dryLine?.station).toBe(snowLine?.station);
  });

  it("measures where the car's nose stopped from the part's own stop line", () => {
    const dry = partStop(drill, 0, geometries, carAt(TRAINING_LANES.padDry, 9), NOSE);
    expect(dry?.partId).toBe('dry');
    expect(dry?.pastLine).toBeCloseTo(9, 1);
    // Short of the line: negative.
    const short = partStop(drill, 0, geometries, carAt(TRAINING_LANES.padDry, -3), NOSE);
    expect(short?.pastLine).toBeCloseTo(-3, 1);
    // A car stopped a little crooked: the nose, along the road, still.
    const crooked = partStop(drill, 1, geometries, carAt(TRAINING_LANES.padSnow, 20, 0.1), NOSE);
    expect(crooked?.partId).toBe('snow');
    expect(crooked?.pastLine).toBeGreaterThan(19.5);
    expect(crooked?.pastLine).toBeLessThan(20.5);
    // A part with no stop line, or no road: none.
    const noLine: DrillEntry = {
      ...drill,
      parts: drill.parts.map((p) => ({ id: p.id, start: p.start })),
    };
    expect(partStop(noLine, 0, geometries, carAt(TRAINING_LANES.padDry, 9), NOSE)).toBeNull();
    expect(partStop(drill, 0, [], carAt(TRAINING_LANES.padDry, 9), NOSE)).toBeNull();
  });

  it('draws the dry stop across the snow lane, at the same distance past its line', () => {
    const stops = [{ partId: 'dry', pastLine: 9 }];
    const marks = stopMarksOnLane(drill, 1, stops);
    expect(marks).toHaveLength(1);
    expect(marks[0]?.partId).toBe('dry');
    expect(marks[0]?.line).toEqual(snowLine);
    expect(marks[0]?.station).toBeCloseTo((snowLine?.station ?? 0) + 9, 10);
    // A lane never gets its own part's stop; the dry lane gets nothing from the dry stop.
    expect(stopMarksOnLane(drill, 0, stops)).toEqual([]);
  });

  it('shows, in the replay, each stop on the other lane', () => {
    const marks = replayStopMarks(drill, [
      { partId: 'dry', pastLine: 9 },
      { partId: 'snow', pastLine: 26 },
    ]);
    expect(marks.map((m) => [m.partId, m.line.id, m.pastLine])).toEqual([
      ['snow', 'pad-brake-dry', 26],
      ['dry', 'pad-brake-snow', 9],
    ]);
  });
});
