import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS } from './bindings';
import type { GamepadLike } from './gamepad';
import { PAD_BUTTON, PadButtonEdges } from './padButtons';

function pad(pressed: readonly number[], mapping = 'standard'): GamepadLike {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ value: pressed.includes(i) ? 1 : 0 }));
  return { connected: true, mapping, axes: [0, 0, 0, 0], buttons };
}

describe('gamepad buttons for commands (issue #165, R59)', () => {
  it('reports a press once, when the button goes down', () => {
    let pads: (GamepadLike | null)[] = [pad([])];
    const edges = new PadButtonEdges(() => pads);
    expect(edges.poll()).toEqual([]);
    pads = [pad([PAD_BUTTON.a])];
    expect(edges.poll()).toEqual([PAD_BUTTON.a]);
    expect(edges.poll()).toEqual([]);
    pads = [pad([])];
    expect(edges.poll()).toEqual([]);
    pads = [pad([PAD_BUTTON.a, PAD_BUTTON.x])];
    expect(edges.poll()).toEqual([PAD_BUTTON.a, PAD_BUTTON.x]);
  });

  it('ignores a button already held at the first poll', () => {
    const edges = new PadButtonEdges(() => [pad([PAD_BUTTON.start])]);
    expect(edges.poll()).toEqual([]);
    expect(edges.poll()).toEqual([]);
  });

  it('reads only a connected pad with the standard mapping, and survives a throwing API', () => {
    let pads: (GamepadLike | null)[] = [null, pad([], '')];
    const edges = new PadButtonEdges(() => pads);
    edges.poll();
    pads = [null, pad([PAD_BUTTON.a], '')];
    expect(edges.poll()).toEqual([]);
    const throwing = new PadButtonEdges(() => {
      throw new Error('not allowed');
    });
    expect(throwing.poll()).toEqual([]);
  });

  it('never watches a driving control (the triggers)', () => {
    const watched: number[] = Object.values(PAD_BUTTON);
    expect(watched).not.toContain(DEFAULT_BINDINGS.gamepad.throttleButton);
    expect(watched).not.toContain(DEFAULT_BINDINGS.gamepad.brakeButton);
  });
});
