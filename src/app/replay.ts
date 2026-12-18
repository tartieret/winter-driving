/**
 * What the replay viewer (src/ui/replayViewer.ts; issue #49) shows of a drill just over: one entry
 * per part driven, each with its recorded snapshots (W6), the markers of its coach events and of
 * the objects it hit, the cones to hide from their hit on, and the drill's reference input trace
 * for the part when it has one (#51). Pure: reads the drill, its result and the session's decoded
 * records (`DriveSession.drillReplays`).
 */

import type { DrillResult } from '../coach/drillResult';
import { telemetryMarkers } from '../coach/telemetry';
import type { ReplayCollision } from '../render/replayPlayback';
import type { DrillEntry } from '../scenarios/drills';
import { RUN_EVENT } from '../scenarios/run';
import type { ReplayPart, ReplaySource } from '../ui/replayViewer';
import { STRINGS } from '../ui/strings';
import type { DrillPartReplay } from './session';

/**
 * The replay of `result`, a drill's result, from the records of its parts, or null when no part
 * driven has a record with snapshots. A part whose record is missing is left out.
 */
export function replaySource(
  drill: DrillEntry,
  result: DrillResult,
  replays: readonly DrillPartReplay[],
  title: string,
): ReplaySource | null {
  const parts: ReplayPart[] = [];
  for (const part of result.parts) {
    const replay = replays.find((r) => r.partId === part.partId);
    if (replay === undefined || replay.record.snapshots.length === 0) continue;
    const collisions: ReplayCollision[] = replay.record.events
      .filter((e) => e.kind === RUN_EVENT.collision && e.value !== undefined)
      .map((e) => ({ time: e.time, objectIndex: e.value as number }));
    const reference = drill.parts.find((p) => p.id === part.partId)?.referenceTrace ?? null;
    parts.push({
      id: part.partId,
      label: STRINGS.drillRun.partName[part.partId] ?? part.partId,
      snapshots: replay.record.snapshots,
      markers: telemetryMarkers(part.report.events, part.report.result.objectsHit),
      collisions,
      reference,
    });
  }
  return parts.length > 0 ? { title, parts } : null;
}
