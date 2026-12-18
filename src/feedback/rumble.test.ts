import { describe, expect, it } from 'vitest';
import { createVehicleState } from '../physics/vehicle';
import { CarFeedback } from './feedback';
import { Rumble, RUMBLE_EFFECT_MS, RUMBLE_REFRESH_MS, type RumblePad } from './rumble';

/** A standard pad whose actuator records what it is asked. */
function pad(): { pad: RumblePad; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    pad: {
      connected: true,
      mapping: 'standard',
      vibrationActuator: {
        playEffect: (type, params) => {
          calls.push(
            `${type} ${params.duration} ${params.strongMagnitude} ${params.weakMagnitude}`,
          );
          return Promise.resolve('complete');
        },
        reset: () => {
          calls.push('reset');
          return Promise.resolve('complete');
        },
      },
    },
  };
}

describe('Rumble', () => {
  it('plays a dual-rumble effect with the cue levels', () => {
    const { pad: p, calls } = pad();
    const rumble = new Rumble(() => [p]);
    rumble.update({ strong: 0.8, weak: 0.3 }, 0);
    expect(calls).toEqual([`dual-rumble ${RUMBLE_EFFECT_MS} 0.8 0.3`]);
  });

  it('sends a lasting cue again every refresh period, and a large change at once', () => {
    const { pad: p, calls } = pad();
    const rumble = new Rumble(() => [p]);
    rumble.update({ strong: 0.5, weak: 0 }, 0);
    rumble.update({ strong: 0.5, weak: 0 }, RUMBLE_REFRESH_MS / 2);
    expect(calls).toHaveLength(1);
    rumble.update({ strong: 0.5, weak: 0 }, RUMBLE_REFRESH_MS);
    expect(calls).toHaveLength(2);
    rumble.update({ strong: 0.9, weak: 0 }, RUMBLE_REFRESH_MS + 1);
    expect(calls).toHaveLength(3);
    expect(RUMBLE_EFFECT_MS).toBeGreaterThan(RUMBLE_REFRESH_MS);
  });

  it('resets the pad when the cue falls to zero, once', () => {
    const { pad: p, calls } = pad();
    const rumble = new Rumble(() => [p]);
    rumble.update({ strong: 0.5, weak: 0.5 }, 0);
    rumble.update({ strong: 0, weak: 0 }, 10);
    rumble.update({ strong: 0, weak: 0 }, 20);
    expect(calls.slice(1)).toEqual(['reset']);
  });

  it('does nothing without a pad, without an actuator, or with a non-standard pad', () => {
    const { pad: p, calls } = pad();
    const cue = { strong: 1, weak: 1 };
    expect(() => new Rumble(() => []).update(cue, 0)).not.toThrow();
    expect(() =>
      new Rumble(() => [{ connected: true, mapping: 'standard' }]).update(cue, 0),
    ).not.toThrow();
    new Rumble(() => [{ ...p, mapping: '' }]).update(cue, 0);
    new Rumble(() => {
      throw new Error('not allowed');
    }).update(cue, 0);
    expect(calls).toHaveLength(0);
  });

  it('survives an actuator that throws or rejects', () => {
    const rumble = new Rumble(() => [
      {
        connected: true,
        mapping: 'standard',
        vibrationActuator: {
          playEffect: () => Promise.reject(new Error('unplugged')),
          reset: () => {
            throw new Error('unplugged');
          },
        },
      },
    ]);
    expect(() => rumble.update({ strong: 1, weak: 0 }, 0)).not.toThrow();
    expect(() => rumble.stop()).not.toThrow();
  });
});

describe('CarFeedback rumble', () => {
  const absState = () => {
    const state = createVehicleState();
    state.aids.abs.phase = ['release', 'build', 'off', 'off'];
    return state;
  };

  it('rumbles on ABS activity only while active and with rumble on', () => {
    const { pad: p, calls } = pad();
    const feedback = new CarFeedback({ getGamepads: () => [p] });
    feedback.applySettings({ audioVolume: 0.8, audioMuted: false, rumble: true });
    feedback.recordSnapshot(absState(), 0);
    expect(calls).toHaveLength(0);
    feedback.setActive(true);
    feedback.recordSnapshot(absState(), 0);
    expect(calls).toHaveLength(1);
    // Pausing stops the motors.
    feedback.setActive(false);
    expect(calls.at(-1)).toBe('reset');
  });

  it('never rumbles with the setting off', () => {
    const { pad: p, calls } = pad();
    const feedback = new CarFeedback({ getGamepads: () => [p] });
    feedback.applySettings({ audioVolume: 0.8, audioMuted: false, rumble: false });
    feedback.setActive(true);
    feedback.recordSnapshot(absState(), 0);
    expect(calls).toHaveLength(0);
  });

  it('stops the motors when rumble is switched off mid-drive', () => {
    const { pad: p, calls } = pad();
    const feedback = new CarFeedback({ getGamepads: () => [p] });
    feedback.applySettings({ audioVolume: 0.8, audioMuted: false, rumble: true });
    feedback.setActive(true);
    feedback.recordSnapshot(absState(), 0);
    feedback.applySettings({ audioVolume: 0.8, audioMuted: false, rumble: false });
    expect(calls.at(-1)).toBe('reset');
  });
});
