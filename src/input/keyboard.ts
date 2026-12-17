/**
 * Keyboard adapter: tracks which bound keys are held, from `keydown` and `keyup` events. Losing
 * focus (window `blur`, tab hidden) releases every key, so a key released outside the page never
 * stays held.
 */

import type { InputBindings } from './bindings';
import { boundKeyCodes } from './bindings';
import type { KeyboardFrame } from './mapping';

/** The part of `KeyboardEvent` the tracker reads. */
interface KeyEventLike {
  code: string;
  preventDefault(): void;
}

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
    const { code } = e as unknown as KeyEventLike;
    if (!this.bound.has(code)) return;
    // Bound keys drive the car; stop the arrows and space from scrolling the page.
    (e as unknown as KeyEventLike).preventDefault();
    this.held.add(code);
  };

  private readonly onKeyUp = (e: Event): void => {
    this.held.delete((e as unknown as KeyEventLike).code);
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
