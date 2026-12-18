import { describe, expect, it } from 'vitest';
import { createVehicleState } from '../physics/vehicle';
import type { VehicleState } from '../physics/types';
import { CarAudio, MAX_CLICKS_PER_SNAPSHOT, MIX } from './audio';

/** An `AudioParam` stand-in that keeps its last target. */
class FakeParam {
  value = 0;
  target = 0;
  events: string[] = [];
  setTargetAtTime(value: number): this {
    this.target = value;
    return this;
  }
  setValueAtTime(value: number): this {
    this.value = value;
    this.target = value;
    this.events.push(`set ${value}`);
    return this;
  }
  linearRampToValueAtTime(value: number): this {
    this.events.push(`ramp ${value}`);
    return this;
  }
  cancelScheduledValues(): this {
    this.events = [];
    return this;
  }
}

class FakeNode {
  connected: unknown[] = [];
  connect(node: unknown): unknown {
    this.connected.push(node);
    return node;
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}

class FakeFilter extends FakeNode {
  type = '';
  frequency = new FakeParam();
  Q = new FakeParam();
}

class FakeOscillator extends FakeNode {
  type = '';
  frequency = new FakeParam();
  started = false;
  start(): void {
    this.started = true;
  }
}

class FakeBufferSource extends FakeOscillator {
  buffer: unknown = null;
  loop = false;
}

/** The parts of `AudioContext` that `CarAudio` uses. */
class FakeAudioContext {
  state: 'running' | 'suspended' = 'running';
  currentTime = 1;
  sampleRate = 8000;
  destination = new FakeNode();
  gains: FakeGain[] = [];
  filters: FakeFilter[] = [];
  oscillators: FakeOscillator[] = [];
  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createBiquadFilter(): FakeFilter {
    const f = new FakeFilter();
    this.filters.push(f);
    return f;
  }
  createOscillator(): FakeOscillator {
    const o = new FakeOscillator();
    this.oscillators.push(o);
    return o;
  }
  createBufferSource(): FakeBufferSource {
    return new FakeBufferSource();
  }
  createBuffer(_channels: number, length: number): { getChannelData: () => Float32Array } {
    const data = new Float32Array(length);
    return { getChannelData: () => data };
  }
  calls: string[] = [];
  /** When true, `suspend` lands later, as in a browser: `state` stays 'running' meanwhile. */
  deferSuspend = false;
  suspend(): Promise<void> {
    this.calls.push('suspend');
    if (!this.deferSuspend) this.state = 'suspended';
    return Promise.resolve();
  }
  resume(): Promise<void> {
    this.calls.push('resume');
    this.state = 'running';
    return Promise.resolve();
  }
}

/** A fake context and a `CarAudio` on it; `contexts` counts the contexts created. */
function setup(): { audio: CarAudio; contexts: FakeAudioContext[] } {
  const contexts: FakeAudioContext[] = [];
  const audio = new CarAudio(() => {
    const ctx = new FakeAudioContext();
    contexts.push(ctx);
    return ctx as unknown as AudioContext;
  });
  return { audio, contexts };
}

/** Gains in creation order: master, engine, scrub, click, buzz (see `buildGraph`). */
function gains(ctx: FakeAudioContext): {
  master: FakeGain;
  engine: FakeGain;
  scrub: FakeGain;
  click: FakeGain;
  buzz: FakeGain;
} {
  const [master, engine, scrub, click, buzz] = ctx.gains as [
    FakeGain,
    FakeGain,
    FakeGain,
    FakeGain,
    FakeGain,
  ];
  return { master, engine, scrub, click, buzz };
}

function driving(): VehicleState {
  const state = createVehicleState();
  state.speed = 20;
  state.powertrain.engineRpm = 3000;
  state.input.throttle = 0.5;
  for (const wheel of state.wheels) {
    wheel.inContact = true;
    wheel.surface = 'packedSnow';
    wheel.frictionUse = 1;
  }
  return state;
}

describe('CarAudio', () => {
  it('creates no audio context until unlocked by a gesture', () => {
    const { audio, contexts } = setup();
    audio.setVolume(0.8, false);
    audio.setActive(true);
    audio.update(driving());
    audio.setActive(false);
    expect(contexts).toHaveLength(0);
    expect(audio.started).toBe(false);
    audio.unlock();
    expect(contexts).toHaveLength(1);
    audio.unlock();
    expect(contexts).toHaveLength(1);
  });

  it('stays silent, without throwing, when the browser has no Web Audio', () => {
    const audio = new CarAudio(() => {
      throw new Error('no AudioContext');
    });
    expect(() => audio.unlock()).not.toThrow();
    audio.setActive(true);
    expect(() => audio.update(driving())).not.toThrow();
    expect(audio.started).toBe(false);
  });

  it('applies the volume, and mute sets the master level to zero', () => {
    const { audio, contexts } = setup();
    audio.setVolume(0.6, false);
    audio.unlock();
    const { master } = gains(contexts[0] as FakeAudioContext);
    expect(master.gain.target).toBe(0.6);
    audio.setVolume(0.6, true);
    expect(master.gain.target).toBe(0);
    audio.setVolume(0.3, false);
    expect(master.gain.target).toBe(0.3);
  });

  it('follows the snapshots only while active: engine pitch from rpm, scrub from friction use', () => {
    const { audio, contexts } = setup();
    audio.unlock();
    const ctx = contexts[0] as FakeAudioContext;
    const g = gains(ctx);
    audio.update(driving());
    expect(g.engine.gain.target).toBe(0);
    audio.setActive(true);
    audio.update(driving());
    expect(g.engine.gain.target).toBeGreaterThan(0);
    expect(g.scrub.gain.target).toBeCloseTo(MIX.scrub, 9);
    // Firing frequency at 3000 rpm: 100 Hz (sawtooth), crank order 50 Hz (square).
    const pitches = ctx.oscillators.map((o) => o.frequency.target);
    expect(pitches).toContain(100);
    expect(pitches).toContain(50);
  });

  it('clicks on ABS phase changes and buzzes while the ABS regulates', () => {
    const { audio, contexts } = setup();
    audio.unlock();
    audio.setActive(true);
    const g = gains(contexts[0] as FakeAudioContext);
    const state = driving();
    state.aids.abs.phase = ['release', 'release', 'release', 'off'];
    audio.update(state);
    expect(g.buzz.gain.target).toBeGreaterThan(0);
    expect(g.click.gain.events.filter((e) => e === `ramp ${MIX.absClick}`)).toHaveLength(
      MAX_CLICKS_PER_SNAPSHOT,
    );
    // Same phases again: no new click.
    const before = g.click.gain.events.length;
    audio.update(state);
    expect(g.click.gain.events).toHaveLength(before);
  });

  it('keeps the clicks of snapshots that arrive in a burst, at one audio time', () => {
    const { audio, contexts } = setup();
    audio.unlock();
    audio.setActive(true);
    const g = gains(contexts[0] as FakeAudioContext);
    const state = driving();
    state.aids.abs.phase = ['release', 'off', 'off', 'off'];
    audio.update(state);
    state.aids.abs.phase = ['hold', 'off', 'off', 'off'];
    audio.update(state);
    state.aids.abs.phase = ['build', 'off', 'off', 'off'];
    audio.update(state);
    expect(g.click.gain.events.filter((e) => e === `ramp ${MIX.absClick}`)).toHaveLength(3);
  });

  it('silences every voice and suspends the context when set inactive', () => {
    const { audio, contexts } = setup();
    audio.unlock();
    audio.setActive(true);
    const ctx = contexts[0] as FakeAudioContext;
    audio.update(driving());
    audio.setActive(false);
    const g = gains(ctx);
    for (const node of [g.engine, g.scrub, g.click, g.buzz]) expect(node.gain.target).toBe(0);
    expect(ctx.state).toBe('suspended');
    audio.setActive(true);
    expect(ctx.state).toBe('running');
  });

  it('resumes after a quick off and on, while the suspend is still in flight', () => {
    const { audio, contexts } = setup();
    audio.unlock();
    audio.setActive(true);
    const ctx = contexts[0] as FakeAudioContext;
    ctx.deferSuspend = true;
    ctx.calls = [];
    audio.setActive(false);
    audio.setActive(true);
    expect(ctx.calls).toEqual(['suspend', 'resume']);
  });

  it('wakes a context the browser left suspended, only while sound should play', () => {
    const { audio, contexts } = setup();
    audio.wake();
    expect(contexts).toHaveLength(0);
    audio.unlock();
    const ctx = contexts[0] as FakeAudioContext;
    ctx.state = 'suspended';
    ctx.calls = [];
    audio.wake();
    expect(ctx.calls).toEqual([]);
    audio.setActive(true);
    // The browser refused that resume (no gesture): still suspended.
    ctx.state = 'suspended';
    ctx.calls = [];
    audio.wake();
    expect(ctx.calls).toEqual(['resume']);
    audio.wake();
    expect(ctx.calls).toEqual(['resume']);
  });

  it('silences without suspending while the car waits on the road', () => {
    const { audio, contexts } = setup();
    audio.unlock();
    audio.setActive(true);
    const ctx = contexts[0] as FakeAudioContext;
    audio.update(driving());
    audio.setActive(false, false);
    const g = gains(ctx);
    for (const node of [g.engine, g.scrub, g.click, g.buzz]) expect(node.gain.target).toBe(0);
    expect(ctx.state).toBe('running');
    expect(ctx.calls).not.toContain('suspend');
  });
});
