import { describe, expect, it } from 'vitest';
import { MouseTracker, pointerOffset } from './mouse';

/** A pointer event for a plain EventTarget (no DOM in the Node test environment). */
function pointerMove(clientX: number, pointerType = 'mouse'): Event {
  const e = new Event('pointermove') as Event & { clientX: number; pointerType: string };
  e.clientX = clientX;
  e.pointerType = pointerType;
  return e;
}

describe('pointerOffset', () => {
  it('measures from the centre of the area, in half widths', () => {
    const area = { left: 100, width: 800 };
    expect(pointerOffset(500, area)).toBe(0);
    expect(pointerOffset(900, area)).toBe(1);
    expect(pointerOffset(100, area)).toBe(-1);
    expect(pointerOffset(700, area)).toBe(0.5);
    expect(pointerOffset(1100, area)).toBe(1.5);
  });

  it('gives null for an area without width or a non-finite position', () => {
    expect(pointerOffset(10, { left: 0, width: 0 })).toBeNull();
    expect(pointerOffset(Number.NaN, { left: 0, width: 100 })).toBeNull();
  });
});

describe('MouseTracker', () => {
  it('gives nothing while switched off or before the pointer moved', () => {
    const target = new EventTarget();
    const m = new MouseTracker(target, () => ({ left: 0, width: 1000 }));
    target.dispatchEvent(pointerMove(750));
    expect(m.frame()).toBeNull();
    m.setEnabled(true);
    expect(m.frame()).toEqual({ x: 0.5 });
    m.setEnabled(false);
    expect(m.frame()).toBeNull();
  });

  it('keeps the last position, ignores touch, and follows the area as it is now', () => {
    const target = new EventTarget();
    let width = 1000;
    const m = new MouseTracker(target, () => ({ left: 0, width }));
    m.setEnabled(true);
    expect(m.frame()).toBeNull();
    target.dispatchEvent(pointerMove(250));
    expect(m.frame()).toEqual({ x: -0.5 });
    target.dispatchEvent(pointerMove(900, 'touch'));
    expect(m.frame()).toEqual({ x: -0.5 });
    width = 500;
    expect(m.frame()).toEqual({ x: 0 });
  });

  it('stops listening after dispose', () => {
    const target = new EventTarget();
    const m = new MouseTracker(target, () => ({ left: 0, width: 1000 }));
    m.setEnabled(true);
    m.dispose();
    target.dispatchEvent(pointerMove(750));
    expect(m.frame()).toBeNull();
  });
});
