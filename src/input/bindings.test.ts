import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BINDINGS,
  KEYBOARD_ACTIONS,
  bindingsEqual,
  boundKeyCodes,
  cloneBindings,
  rebindKey,
  type InputBindings,
} from './bindings';

/** Every key is bound to one action at most, and every action keeps a key. */
function expectConsistent(b: InputBindings): void {
  const all = KEYBOARD_ACTIONS.flatMap((a) => b.keyboard[a]);
  expect(new Set(all).size).toBe(all.length);
  for (const a of KEYBOARD_ACTIONS) expect(b.keyboard[a].length).toBeGreaterThan(0);
}

describe('default bindings', () => {
  it('are the spec 7 keys, each bound once', () => {
    expect(DEFAULT_BINDINGS.keyboard.throttle).toEqual(['ArrowUp', 'KeyW']);
    expect(DEFAULT_BINDINGS.keyboard.steerLeft).toEqual(['ArrowLeft', 'KeyA']);
    expectConsistent(DEFAULT_BINDINGS);
  });
});

describe('rebindKey', () => {
  it('binds a free key to a slot, without changing the input', () => {
    const before = cloneBindings(DEFAULT_BINDINGS);
    const r = rebindKey(DEFAULT_BINDINGS, 'throttle', 1, 'KeyI');
    expect(r).toMatchObject({ ok: true, movedFrom: null, replacedBy: null });
    if (!r.ok) return;
    expect(r.bindings.keyboard.throttle).toEqual(['ArrowUp', 'KeyI']);
    expect(boundKeyCodes(r.bindings).has('KeyW')).toBe(false);
    expect(DEFAULT_BINDINGS).toEqual(before);
    expectConsistent(r.bindings);
  });

  it('swaps a key bound to another action with the slot it goes to', () => {
    const r = rebindKey(DEFAULT_BINDINGS, 'throttle', 1, 'KeyS');
    expect(r).toMatchObject({ ok: true, movedFrom: 'brake', replacedBy: 'KeyW' });
    if (!r.ok) return;
    expect(r.bindings.keyboard.throttle).toEqual(['ArrowUp', 'KeyS']);
    expect(r.bindings.keyboard.brake).toEqual(['ArrowDown', 'KeyW']);
    expectConsistent(r.bindings);
  });

  it("swaps two slots of the same action, and accepts the slot's own key", () => {
    const r = rebindKey(DEFAULT_BINDINGS, 'brake', 0, 'KeyS');
    expect(r.ok && r.bindings.keyboard.brake).toEqual(['KeyS', 'ArrowDown']);
    const same = rebindKey(DEFAULT_BINDINGS, 'brake', 0, 'ArrowDown');
    expect(same.ok && bindingsEqual(same.bindings, DEFAULT_BINDINGS)).toBe(true);
  });

  it('adds a key in the first empty slot, taking it from an action that keeps another', () => {
    const one = rebindKey(DEFAULT_BINDINGS, 'halfPedal', 1, 'KeyI');
    expect(one.ok).toBe(true);
    if (!one.ok) return;
    const single: InputBindings = {
      ...one.bindings,
      keyboard: { ...one.bindings.keyboard, halfPedal: ['ShiftLeft'] },
    };
    const added = rebindKey(single, 'halfPedal', 1, 'KeyW');
    // The empty slot had no key to give: throttle only loses W.
    expect(added).toMatchObject({ ok: true, movedFrom: 'throttle', replacedBy: null });
    if (!added.ok) return;
    expect(added.bindings.keyboard.halfPedal).toEqual(['ShiftLeft', 'KeyW']);
    expect(added.bindings.keyboard.throttle).toEqual(['ArrowUp']);
    expectConsistent(added.bindings);
  });

  it("refuses to take an action's only key into an empty slot", () => {
    const single: InputBindings = {
      ...DEFAULT_BINDINGS,
      keyboard: { ...DEFAULT_BINDINGS.keyboard, brake: ['KeyS'], halfPedal: ['ShiftLeft'] },
    };
    expect(rebindKey(single, 'halfPedal', 1, 'KeyS')).toEqual({
      ok: false,
      reason: 'onlyKey',
      action: 'brake',
    });
  });

  it("refuses the app's keys, the menu keys, modifiers and codes that cannot be stored", () => {
    const reserved = ['KeyR', 'KeyC', 'Escape', 'Tab', 'Enter', 'NumpadEnter', 'Space'];
    for (const code of [...reserved, 'ControlLeft', 'AltRight', 'MetaLeft'])
      expect(rebindKey(DEFAULT_BINDINGS, 'brake', 0, code)).toMatchObject({
        ok: false,
        reason: 'reserved',
      });
    for (const code of ['', 'Key K', 'x'.repeat(33)])
      expect(rebindKey(DEFAULT_BINDINGS, 'brake', 0, code)).toMatchObject({
        ok: false,
        reason: 'invalid',
      });
    // A slot past the first empty one.
    expect(rebindKey(DEFAULT_BINDINGS, 'brake', 3, 'KeyI')).toMatchObject({ ok: false });
  });
});

describe('bindingsEqual', () => {
  it('compares keys in order and the gamepad controls', () => {
    expect(bindingsEqual(DEFAULT_BINDINGS, cloneBindings(DEFAULT_BINDINGS))).toBe(true);
    const r = rebindKey(DEFAULT_BINDINGS, 'brake', 0, 'KeyS');
    expect(r.ok && bindingsEqual(DEFAULT_BINDINGS, r.bindings)).toBe(false);
    const pad = cloneBindings(DEFAULT_BINDINGS);
    pad.gamepad.brakeButton = 4;
    expect(bindingsEqual(DEFAULT_BINDINGS, pad)).toBe(false);
  });
});
