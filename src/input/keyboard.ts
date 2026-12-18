/**
 * Keyboard adapter: tracks which bound keys are held, from `keydown` and `keyup` events. Losing
 * focus (window `blur`, tab hidden) releases every key, so a key released outside the page never
 * stays held. Keys typed into an editable element, pressed on a focused menu control (a button, a
 * link, a checkbox), or pressed with Ctrl, Meta or Alt held, are left to the page and the browser:
 * they neither drive the car nor have their default prevented, so the menus always work from the
 * keyboard. While driving nothing has the focus (`src/app/app.ts` blurs it), so the keys drive. A Meta
 * key press or release also releases every key, because macOS does not deliver the `keyup` of a
 * key released while Cmd is held.
 *
 * Every change of the held keys calls the change listener (`setChangeListener`) with the event's
 * time, so the input sampler (./sampler.ts) posts each press and release as it happens, stamped
 * with when the key moved rather than with the next frame.
 */

import type { InputBindings } from './bindings';
import { boundKeyCodes } from './bindings';
import type { KeyboardFrame } from './mapping';

/** The part of `KeyboardEvent` the tracker reads. */
interface KeyEventLike {
  code: string;
  /** When the event happened, ms, on the `performance.now()` clock (`Event.timeStamp`). */
  timeStamp?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: unknown;
  preventDefault(): void;
}

/** The part of an element the tracker reads to tell whether it takes typed text or key presses. */
interface ElementLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  getAttribute?: unknown;
}

/** Whether the event's target takes typed text (a text field, a select, an editable region). */
export function isEditableTarget(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const el = target as ElementLike;
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** ARIA roles of elements that act on Enter, Space or the arrows. */
const CONTROL_ROLES: ReadonlySet<string> = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'tab',
  'slider',
]);

/**
 * Whether the event's target is a control that acts on key presses (a button, a link, a summary,
 * or an element with a control role), so a bound key pressed there belongs to the menus.
 */
export function isControlTarget(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const el = target as ElementLike;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
  if (typeof el.getAttribute !== 'function') return false;
  const role: unknown = (el.getAttribute as (name: string) => unknown).call(el, 'role');
  return typeof role === 'string' && CONTROL_ROLES.has(role);
}

const isMetaCode = (code: string): boolean => code === 'MetaLeft' || code === 'MetaRight';

/** Where the tracker listens: `window` in the app, a plain `EventTarget` in tests. */
export interface KeyboardEventSource {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

/** Document whose `visibilitychange` releases the keys when the tab is hidden. */
export interface VisibilitySource extends KeyboardEventSource {
  readonly visibilityState: string;
}

export class KeyboardTracker {
  private readonly held = new Set<string>();
  private bound: Set<string>;
  private bindings: InputBindings;
  private listener: ((eventTimeMs: number | undefined) => void) | null = null;

  private readonly onKeyDown = (e: Event): void => {
    const k = e as unknown as KeyEventLike;
    if (isMetaCode(k.code)) {
      this.releaseAll(k.timeStamp);
      return;
    }
    if (!this.bound.has(k.code)) return;
    // Typing in a field and browser shortcuts (Ctrl, Meta, Alt) belong to the page, not the car.
    if (k.ctrlKey === true || k.metaKey === true || k.altKey === true) return;
    if (isEditableTarget(k.target) || isControlTarget(k.target)) return;
    // Bound keys drive the car; stop the arrows and space from scrolling the page.
    k.preventDefault();
    if (this.held.has(k.code)) return; // auto-repeat
    this.held.add(k.code);
    this.listener?.(k.timeStamp);
  };

  private readonly onKeyUp = (e: Event): void => {
    const { code, timeStamp } = e as unknown as KeyEventLike;
    if (isMetaCode(code)) this.releaseAll(timeStamp);
    else if (this.held.delete(code)) this.listener?.(timeStamp);
  };

  private readonly onBlur = (e: Event): void => {
    this.releaseAll(e.timeStamp);
  };

  private readonly onVisibility = (e: Event): void => {
    if (this.visibility && this.visibility.visibilityState !== 'visible') {
      this.releaseAll(e.timeStamp);
    }
  };

  constructor(
    private readonly target: KeyboardEventSource,
    bindings: InputBindings,
    private readonly visibility: VisibilitySource | null = null,
  ) {
    this.bindings = bindings;
    this.bound = boundKeyCodes(bindings);
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
    visibility?.addEventListener('visibilitychange', this.onVisibility);
  }

  /** Replaces the bindings (remapping, #27) and releases every key. */
  setBindings(bindings: InputBindings): void {
    this.bindings = bindings;
    this.bound = boundKeyCodes(bindings);
    this.releaseAll();
  }

  /**
   * Releases every key. `eventTimeMs` is the time of the event that caused it, if any, for the
   * change listener.
   */
  releaseAll(eventTimeMs?: number): void {
    if (this.held.size === 0) return;
    this.held.clear();
    this.listener?.(eventTimeMs);
  }

  /** Sets the function called after every change of the held keys (null: none). */
  setChangeListener(listener: ((eventTimeMs: number | undefined) => void) | null): void {
    this.listener = listener;
  }

  /** The bound actions held right now. */
  frame(): KeyboardFrame {
    const k = this.bindings.keyboard;
    const any = (codes: readonly string[]): boolean => codes.some((c) => this.held.has(c));
    return {
      steerLeft: any(k.steerLeft),
      steerRight: any(k.steerRight),
      throttle: any(k.throttle),
      brake: any(k.brake),
      halfPedal: any(k.halfPedal),
    };
  }

  dispose(): void {
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.onBlur);
    this.visibility?.removeEventListener('visibilitychange', this.onVisibility);
    this.releaseAll();
    this.listener = null;
  }
}
