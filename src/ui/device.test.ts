import { describe, expect, it } from 'vitest';
import { isTouchOnlyDevice } from './device';

/** A `matches` function for a device whose media queries listed here match. */
const device =
  (...matching: string[]) =>
  (query: string): boolean =>
    matching.includes(query);

describe('isTouchOnlyDevice', () => {
  it('flags a phone or tablet: a coarse pointer and no fine one', () => {
    expect(isTouchOnlyDevice(device('(pointer: coarse)'))).toBe(true);
  });

  it('lets a desktop through: a fine pointer', () => {
    expect(isTouchOnlyDevice(device('(any-pointer: fine)'))).toBe(false);
  });

  it('lets a touch-screen laptop or a tablet with a trackpad through', () => {
    expect(isTouchOnlyDevice(device('(pointer: coarse)', '(any-pointer: fine)'))).toBe(false);
  });

  it('lets a device with no pointer at all through (keyboard and gamepad only)', () => {
    expect(isTouchOnlyDevice(device())).toBe(false);
  });
});
