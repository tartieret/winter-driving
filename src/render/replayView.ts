/**
 * Puts a replay frame (src/ui/replayViewer.ts, `ReplayFrame`) on a 3D view: the camera the viewer
 * asks for, snapped after a jump, the picture framed above the viewer's panel (`frameAbovePanel`),
 * the cones hit by then hidden, the car at the recorded state and the sun on it (issue #49, W6).
 *
 * The one path both the driving session (src/app/session.ts) and the `?replay` development view
 * (./devReplay.ts) use, so the frame-rate check of tests/e2e/replay.spec.ts measures the code that
 * ships. It does not draw: the caller renders after it.
 */

import type { ReplayFrame } from '../ui/replayViewer';
import type { CameraRig } from './cameras';
import type { ScenarioObjects } from './objects';
import { focusSunOn, type WinterScene } from './scene';
import type { SedanModel } from './sedan';

/** What a replay frame is put on. */
export interface ReplayScene {
  readonly rig: CameraRig;
  readonly car: SedanModel;
  readonly winter: WinterScene;
  /** The scenario's objects, or null when the view has none. */
  readonly objects: Pick<ScenarioObjects, 'knockAway' | 'restore'> | null;
  /** Re-frames the view with a panel `coveredPx` CSS px tall over its bottom. */
  reframe(coveredPx: number): void;
}

/** Applies replay frames to one view, remembering what it last changed so a frame costs little. */
export class ReplayFramer {
  /** The cones hidden by the frame applied last, as a key ("1,4"). */
  private hidden = '';
  private covered = 0;

  /** The panel height the view is framed above, CSS px. */
  get coveredPx(): number {
    return this.covered;
  }

  /** Forgets the last frame (a new replay, or back to the live view). */
  reset(): void {
    this.hidden = '';
    this.covered = 0;
  }

  /** Puts `frame` on `scene`, `dtS` s after the last one. */
  apply(scene: ReplayScene, frame: ReplayFrame, dtS: number): void {
    const { rig } = scene;
    if (frame.camera !== rig.mode) rig.setMode(frame.camera);
    if (frame.jumped) rig.snap();
    if (frame.coveredPx !== this.covered) {
      this.covered = frame.coveredPx;
      scene.reframe(this.covered);
    }
    const hidden = frame.hidden.join(',');
    if (scene.objects !== null && hidden !== this.hidden) {
      this.hidden = hidden;
      scene.objects.restore();
      for (const i of frame.hidden) scene.objects.knockAway(i);
    }
    // A jump in the replay (a scrub, a part change) starts the tracks and the spray afresh.
    if (frame.jumped) scene.car.effects.clear();
    scene.car.applyVehicleState(frame.state);
    scene.car.effects.update(frame.state);
    focusSunOn(scene.winter, frame.state.position);
    rig.update(frame.state, dtS);
    scene.car.setDriverView(rig.mode === 'driver');
  }
}
