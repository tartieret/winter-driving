/**
 * The sound of the car (docs/spec.md, section 9; issue #34): engine note, tire scrub and ABS
 * chatter, synthesised with Web Audio from the cues of `./cues.ts`. Nothing is downloaded: the
 * engine is two oscillators, the scrub and the ABS clicks are filtered noise generated here, so
 * the app loads no sound file and nothing from another origin.
 *
 * **No sound before a user gesture.** The `AudioContext` is created by `unlock()`, which the app
 * calls only from a click or key press that starts a drive; browsers block audio started any
 * other way, and the app makes no sound in its menus. Until then this object holds nothing and
 * every other method does nothing.
 *
 * `setActive(false)` (menus, pause, the end of a run) silences the voices; in the menus and paused
 * it also suspends the context, so a page in a menu uses no audio processing. It is not suspended
 * while the car waits on the road (the free-drive reset hold, the end of a run): the next run
 * starts from a timer, outside any gesture, and some browsers (Safari) resume a suspended context
 * only inside one. Volume and mute come from the settings.
 *
 * Mix levels and voice tones are calibration, owner review R36.
 */

import type { AbsPhase, PerWheel, VehicleState } from '../physics/types';
import { absBuzzLevel, absClicks, engineCue, scrubCue } from './cues';

/** Share of the master level given to each voice at its full cue level. */
export const MIX = {
  engine: 0.22,
  scrub: 0.5,
  absBuzz: 0.2,
  absClick: 0.45,
} as const;

/** Time constant of each level and pitch change, s: smooth at the 60 Hz snapshot rate. */
export const SMOOTHING_S = 0.03;
/** Length of one ABS valve click, s. */
export const CLICK_S = 0.006;
/** Gap between the starts of two clicks in one snapshot, s (longer than a click). */
export const CLICK_GAP_S = 0.007;
/**
 * Most clicks played for one snapshot: two fit in the 16.7 ms between snapshots, so a burst never
 * runs into the next snapshot's.
 */
export const MAX_CLICKS_PER_SNAPSHOT = 2;
/**
 * Clicks queue after the ones already scheduled (snapshots can arrive in a burst, at one audio
 * time); a click that would start more than this after the current time is dropped, s.
 */
export const MAX_CLICK_BACKLOG_S = 0.05;
/** Pump buzz fundamental, Hz. */
export const ABS_BUZZ_HZ = 48;
/** Length of the generated noise loop, s. */
const NOISE_S = 1;

/** Creates the `AudioContext`: the browser's in the app, a stand-in in tests. */
export type CreateAudioContext = () => AudioContext;

function browserAudioContext(): AudioContext {
  return new AudioContext({ latencyHint: 'interactive' });
}

/** White noise from a fixed-seed generator, so the sound is the same on every visit. */
function noiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.max(1, Math.round(ctx.sampleRate * NOISE_S));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let seed = 0x2f6b1d3;
  for (let i = 0; i < length; i++) {
    // xorshift32
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
  }
  return buffer;
}

/** The nodes, built on `unlock()`. */
interface Graph {
  ctx: AudioContext;
  master: GainNode;
  engineLow: OscillatorNode;
  engineHigh: OscillatorNode;
  engineFilter: BiquadFilterNode;
  engineGain: GainNode;
  scrubFilter: BiquadFilterNode;
  scrubGain: GainNode;
  buzzGain: GainNode;
  clickGain: GainNode;
}

function buildGraph(ctx: AudioContext): Graph {
  const master = ctx.createGain();
  master.gain.value = 0;
  master.connect(ctx.destination);
  const gain = (): GainNode => {
    const g = ctx.createGain();
    g.gain.value = 0;
    g.connect(master);
    return g;
  };

  // Engine: a sawtooth at the firing frequency and a square an octave down (the crankshaft
  // order), through a low-pass that opens with the pitch.
  const engineGain = gain();
  const engineFilter = ctx.createBiquadFilter();
  engineFilter.type = 'lowpass';
  engineFilter.Q.value = 0.7;
  engineFilter.connect(engineGain);
  const engineLow = ctx.createOscillator();
  engineLow.type = 'square';
  const engineHigh = ctx.createOscillator();
  engineHigh.type = 'sawtooth';
  engineLow.connect(engineFilter);
  engineHigh.connect(engineFilter);

  // Scrub and clicks: one noise loop, through a band-pass (scrub) and a high-pass (clicks).
  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuffer(ctx);
  noise.loop = true;
  const scrubGain = gain();
  const scrubFilter = ctx.createBiquadFilter();
  scrubFilter.type = 'bandpass';
  scrubFilter.connect(scrubGain);
  noise.connect(scrubFilter);
  const clickGain = gain();
  const clickFilter = ctx.createBiquadFilter();
  clickFilter.type = 'highpass';
  clickFilter.frequency.value = 1800;
  clickFilter.connect(clickGain);
  noise.connect(clickFilter);

  // ABS pump buzz: a low square through a low-pass.
  const buzzGain = gain();
  const buzzFilter = ctx.createBiquadFilter();
  buzzFilter.type = 'lowpass';
  buzzFilter.frequency.value = 400;
  buzzFilter.connect(buzzGain);
  const buzz = ctx.createOscillator();
  buzz.type = 'square';
  buzz.frequency.value = ABS_BUZZ_HZ;
  buzz.connect(buzzFilter);

  for (const source of [engineLow, engineHigh, noise, buzz]) source.start();
  return {
    ctx,
    master,
    engineLow,
    engineHigh,
    engineFilter,
    engineGain,
    scrubFilter,
    scrubGain,
    buzzGain,
    clickGain,
  };
}

export class CarAudio {
  private graph: Graph | null = null;
  /** Web Audio failed to start (missing or refused): stay silent for the visit. */
  private unavailable = false;
  private active = false;
  private volume = 0;
  private muted = false;
  private lastPhase: PerWheel<AbsPhase> | null = null;
  /** Audio time at which the next click may start (after those already scheduled), s. */
  private nextClickS = 0;

  constructor(private readonly createContext: CreateAudioContext = browserAudioContext) {}

  /** Whether the audio context exists (a gesture unlocked it). */
  get started(): boolean {
    return this.graph !== null;
  }

  /**
   * Creates the audio context, or resumes it. Call only from a user gesture's handler (a click or
   * a key press): browsers keep audio started otherwise suspended.
   */
  unlock(): void {
    if (this.unavailable) return;
    if (!this.graph) {
      try {
        this.graph = buildGraph(this.createContext());
      } catch {
        // No Web Audio in this browser: the app runs silent.
        this.unavailable = true;
        return;
      }
      this.applyVolume();
    }
    if (this.active) void this.resumeContext();
  }

  /**
   * Resumes a context the browser left suspended while sound should play (Safari refuses a resume
   * outside a gesture, and Esc is not one): the app calls this from every key press and pointer
   * press. Creates nothing: before `unlock`, it does nothing.
   */
  wake(): void {
    const ctx = this.graph?.ctx;
    if (ctx && this.active && ctx.state !== 'running') void this.resumeContext();
  }

  /** Master volume (0..1) and mute, from the settings. */
  setVolume(volume: number, muted: boolean): void {
    this.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
    this.muted = muted;
    this.applyVolume();
  }

  /**
   * Sound on (a run goes on the road) or off (menus, pause, the end of a run). Off silences every
   * voice at once, and with `suspend` also suspends the context (menus and pause only: see the
   * file header).
   */
  setActive(active: boolean, suspend = !active): void {
    const g = this.graph;
    if (active) {
      this.active = true;
      // Always resume: a suspend still in flight leaves `state` at 'running' until it lands, and
      // the context processes suspend and resume in the order they were called.
      if (g) void this.resumeContext();
      return;
    }
    const wasActive = this.active;
    this.active = false;
    if (!g) return;
    if (wasActive) {
      const now = g.ctx.currentTime;
      for (const node of [g.engineGain, g.scrubGain, g.buzzGain, g.clickGain]) {
        node.gain.cancelScheduledValues(now);
        node.gain.setValueAtTime(0, now);
      }
      this.lastPhase = null;
      this.nextClickS = 0;
    }
    if (suspend && g.ctx.state === 'running') void g.ctx.suspend().catch(() => undefined);
  }

  /** A new run: the ABS phases start again from off. */
  newRun(): void {
    this.lastPhase = null;
  }

  /** Follows one snapshot of the car (call for every snapshot, in order). */
  update(state: Readonly<VehicleState>): void {
    const g = this.graph;
    if (!g || !this.active) return;
    const now = g.ctx.currentTime;
    const target = (param: AudioParam, value: number): void => {
      param.setTargetAtTime(value, now, SMOOTHING_S);
    };

    const engine = engineCue(state.powertrain.engineRpm, state.input.throttle);
    if (engine.frequencyHz > 0) {
      target(g.engineHigh.frequency, engine.frequencyHz);
      target(g.engineLow.frequency, engine.frequencyHz / 2);
      target(g.engineFilter.frequency, 200 + engine.frequencyHz * 4);
    }
    target(g.engineGain.gain, MIX.engine * engine.level);

    const scrub = scrubCue(state);
    target(g.scrubFilter.frequency, scrub.tone.frequencyHz);
    target(g.scrubFilter.Q, scrub.tone.q);
    target(g.scrubGain.gain, MIX.scrub * scrub.level);

    const phase = state.aids.abs.phase;
    target(g.buzzGain.gain, MIX.absBuzz * absBuzzLevel(phase));
    const clicks = absClicks(this.lastPhase, phase);
    this.lastPhase = [phase[0], phase[1], phase[2], phase[3]];
    const click = g.clickGain.gain;
    let t = Math.max(now, this.nextClickS);
    for (let i = 0; i < Math.min(clicks, MAX_CLICKS_PER_SNAPSHOT); i++) {
      if (t > now + MAX_CLICK_BACKLOG_S) break;
      click.setValueAtTime(0, t);
      click.linearRampToValueAtTime(MIX.absClick, t + 0.001);
      click.linearRampToValueAtTime(0, t + CLICK_S);
      t += CLICK_GAP_S;
    }
    this.nextClickS = t;
  }

  private applyVolume(): void {
    const g = this.graph;
    if (!g) return;
    const level = this.muted ? 0 : this.volume;
    g.master.gain.setTargetAtTime(level, g.ctx.currentTime, SMOOTHING_S);
  }

  private async resumeContext(): Promise<void> {
    const ctx = this.graph?.ctx;
    if (!ctx) return;
    try {
      await ctx.resume();
    } catch {
      // The browser refused: the drive goes on silent.
    }
  }
}
