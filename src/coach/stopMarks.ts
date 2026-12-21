/**
 * Where each stop of a drill of several parts ended, measured against its own stop line, and the
 * marks that show an earlier stop on a later part's lane (issue #167): drill 1 brakes at the dry
 * lane's line, then at the snow lane's line beside it, so during the snow part the view can show,
 * on the snow lane, how far past its line the car stopped on the dry road, and the driver sees the
 * snow stop run past it.
 *
 * A stop is where the car's nose came to rest (the last state of the part's run), along the road,
 * relative to the part's stop line (`DrillPart.stopLine`): + past the line, - short of it. The
 * nose, not the centre of gravity, because that is what the driver lines up with the mark. The
 * distance from the centre of gravity to the nose is the caller's (the drawn car's, src/render).
 *
 * Render only: the marks are drawn on the road and nothing reads them back into a run (Product
 * Rule 1). Pure: reads the drill's data, the road geometry and recorded states.
 */

import type { DrillEntry } from '../scenarios/drills';
import { stationAt, type RoadGeometry } from '../scenarios/geometry';
import type { Marker } from '../scenarios/types';
import type { VehicleState } from '../physics/types';

/** Where one part's stop ended, relative to its own stop line. */
export interface PartStop {
  /** `DrillPart.id`. */
  partId: string;
  /** Distance along the road from the part's stop line to the car's nose at rest, m (+ past it). */
  pastLine: number;
}

/** A mark of a part's stop drawn across another part's lane. */
export interface StopMark {
  /** The part whose stop it marks. */
  partId: string;
  /** The stop line of the lane it is drawn on (its road and its offsets across the road). */
  line: Marker;
  /** Station of the mark on the line's road, m: the line's station plus `pastLine`. */
  station: number;
  /** As `PartStop.pastLine`. */
  pastLine: number;
}

/** The stop line of part `index` of `drill`, or null when it has none. */
function partLine(drill: DrillEntry, index: number): Marker | null {
  const id = drill.parts[index]?.stopLine;
  if (id === undefined) return null;
  return drill.scenario.markers.find((m) => m.id === id) ?? null;
}

/**
 * Where part `index`'s stop ended (`end`: the run's last state, at rest), relative to its stop
 * line; null when the part has no stop line or its road is missing. `noseAhead` is the distance
 * from the car's centre of gravity forward to its nose, m.
 */
export function partStop(
  drill: DrillEntry,
  index: number,
  geometries: readonly RoadGeometry[],
  end: Pick<VehicleState, 'position' | 'heading'>,
  noseAhead: number,
): PartStop | null {
  const line = partLine(drill, index);
  const part = drill.parts[index];
  if (line === null || part === undefined) return null;
  const geometry = geometries.find((g) => g.road.id === line.road);
  if (geometry === undefined) return null;
  // Heading 0 faces world -Z, positive counter-clockwise seen from above (toward -X).
  const nose = {
    x: end.position.x - noseAhead * Math.sin(end.heading),
    z: end.position.z - noseAhead * Math.cos(end.heading),
  };
  const at = stationAt(geometry, nose, line.station);
  return { partId: part.id, pastLine: at.station - line.station };
}

/**
 * The marks to draw on part `lane`'s lane: every stop in `stops` of another part, at the same
 * distance past `lane`'s stop line as it ended past its own. None when `lane` has no stop line.
 */
export function stopMarksOnLane(
  drill: DrillEntry,
  lane: number,
  stops: readonly PartStop[],
): StopMark[] {
  const line = partLine(drill, lane);
  const laneId = drill.parts[lane]?.id;
  if (line === null) return [];
  return stops
    .filter((s) => s.partId !== laneId)
    .map((s) => ({
      partId: s.partId,
      line,
      station: line.station + s.pastLine,
      pastLine: s.pastLine,
    }));
}

/**
 * The marks of a replay of the drill: on each part's lane, the other parts' stops (drill 1: the dry
 * stop on the snow lane, the snow stop on the dry lane).
 */
export function replayStopMarks(drill: DrillEntry, stops: readonly PartStop[]): StopMark[] {
  return drill.parts.flatMap((_, lane) => stopMarksOnLane(drill, lane, stops));
}
