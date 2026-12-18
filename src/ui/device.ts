/**
 * Whether this device gets the desktop-only notice (spec 1, "Platforms"; issue #32, owner review
 * R35). The MVP has no touch input, so a device whose only pointers are coarse (a finger: phones,
 * and tablets without a trackpad or mouse) cannot drive. A laptop with a touch screen still has a
 * fine pointer, so it is not caught; neither is a tablet with a trackpad, which also has a keyboard.
 *
 * `matches` is `window.matchMedia(query).matches`, passed in so the rule is testable without a
 * browser.
 */
export function isTouchOnlyDevice(matches: (query: string) => boolean): boolean {
  return matches('(pointer: coarse)') && !matches('(any-pointer: fine)');
}

/** `isTouchOnlyDevice` for this browser; false where `matchMedia` is missing. */
export function browserIsTouchOnly(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return isTouchOnlyDevice((query) => window.matchMedia(query).matches);
}
