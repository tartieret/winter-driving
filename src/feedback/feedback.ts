/**
 * Sound and rumble together, as the driving session uses them (src/app/session.ts): one call per
 * snapshot, one switch for "a run goes on the road", the settings, and the gesture that unlocks
 * audio. Both only read snapshots: they never act on the car (Product Rule 2).
 */

import type { VehicleState } from '../physics/types';
import { CarAudio, type CreateAudioContext } from './audio';
import { rumbleCue } from './cues';
import { Rumble, type RumblePad } from './rumble';
import type { GetGamepads } from '../input/gamepad';

/** The settings that sound and rumble read (`Settings`, src/ui/storage.ts). */
export interface FeedbackSettings {
  audioVolume: number;
  audioMuted: boolean;
  rumble: boolean;
}

export interface FeedbackOptions {
  getGamepads: GetGamepads | (() => readonly (RumblePad | null)[]);
  createAudioContext?: CreateAudioContext;
}

export class CarFeedback {
  readonly audio: CarAudio;
  private readonly rumble: Rumble;
  private rumbleOn = true;
  private active = false;

  constructor(options: FeedbackOptions) {
    this.audio = new CarAudio(options.createAudioContext);
    this.rumble = new Rumble(options.getGamepads);
  }

  /** Starts audio: call only from a click or key press handler (see `CarAudio.unlock`). */
  unlock(): void {
    this.audio.unlock();
  }

  /** Resumes audio the browser left suspended while driving; call from key and pointer presses. */
  wake(): void {
    this.audio.wake();
  }

  applySettings(settings: FeedbackSettings): void {
    this.audio.setVolume(settings.audioVolume, settings.audioMuted);
    this.rumbleOn = settings.rumble;
    if (!this.rumbleOn) this.rumble.stop();
  }

  /**
   * On while a run goes on the road; off in menus, paused, after the end of a run. `suspend` (in
   * the menus and paused) also suspends the audio context (`CarAudio.setActive`).
   */
  setActive(active: boolean, suspend = !active): void {
    this.active = active;
    this.audio.setActive(active, suspend);
    if (!active) this.rumble.stop();
  }

  /** A new run (reset, restart, new scenario). */
  newRun(): void {
    this.audio.newRun();
    this.rumble.stop();
  }

  /** Follows one snapshot, in order; `nowMs` is the page clock. */
  recordSnapshot(state: Readonly<VehicleState>, nowMs: number): void {
    if (!this.active) return;
    this.audio.update(state);
    if (this.rumbleOn) this.rumble.update(rumbleCue(state), nowMs);
  }
}
