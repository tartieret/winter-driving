/**
 * Keyboard adapter: tracks which bound keys are held, from `keydown` and `keyup` events. Losing
 * focus (window `blur`, tab hidden) releases every key, so a key released outside the page never
 * stays held. Keys typed into an editable element, or pressed with Ctrl, Meta or Alt held, are left
 * to the page and the browser: they neither drive the car nor have their default prevented. A Meta
 * key press or release also releases every key, because macOS does not deliver the `keyup` of a
 * key released while Cmd is held.
 */

import type { InputBindings } from './bindings';
import { boundKeyCodes } from './bindings';
import type { KeyboardFrame } from './mapping';

/** The part of `KeyboardEvent` the tracker reads. */
interface KeyEventLike {
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: unknown;
  preventDefault(): void;
}

/** The part of an element the tracker reads to tell whether it takes typed text. */
interface ElementLike {
  tagName?: unknown;
  isContentEditable?: unknown;
}

/** Whether the event's target takes typed text (a text field, a select, an editable region). */
export function isEditableTarget(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const el = target as ElementLike;
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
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

  private readonly onKeyDown = (e: Event): void => {
    const k = e as unknown as KeyEventLike;
    if (isMetaCode(k.code)) {
      this.releaseAll();
      return;
    }
    if (!this.bound.has(k.code)) return;
    // Typing in a field and browser shortcuts (Ctrl, Meta, Alt) belong to the page, not the car.
    if (k.ctrlKey === true || k.metaKey === true || k.altKey === true) return;
    if (isEditableTarget(k.target)) return;
    // Bound keys drive the car; stop the arrows and space from scrolling the page.
    k.preventDefault();
    this.held.add(k.code);
  };

  private readonly onKeyUp = (e: Event): void => {
    const { code } = e as unknown as KeyEventLike;
    if (isMetaCode(code)) this.releaseAll();
    else this.held.delete(code);
  };

  private readonly onBlur = (): void => {
    this.releaseAll();
  };

  private readonly onVisibility = (): void => {
    if (this.visibility && this.visibility.visibilityState !== 'visible') this.releaseAll();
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

  releaseAll(): void {
    this.held.clear();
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
  }
}
