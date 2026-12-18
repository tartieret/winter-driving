/**
 * Mouse adapter for the optional mouse steering (docs/spec.md, section 7; owner review R37): keeps
 * the pointer's last horizontal position from `pointermove` events and, when sampled, gives its
 * distance from the centre of the view as a share of half the view's width. The mapping to
 * steering is `mapMouseSteer` (`./mapping.ts`), linear, without dead zone or curve.
 *
 * No pointer lock: the pointer stays visible and its absolute position is the steering request,
 * so the centre mark on screen means the same thing at every moment. A pointer that leaves the
 * window keeps its last position (the driver's hand has not moved). Touch pointers are ignored: a
 * finger on a touch-screen laptop scrolls or taps, it does not steer.
 *
 * The adapter only reads positions; the input sampler (./sampler.ts) reads them with the gamepad
 * every 4 ms, whatever the frame rate. Browsers deliver `pointermove` about once per frame, so
 * the position itself still moves at the frame rate (owner review R45).
 */

import type { MouseFrame } from './mapping';

/** The part of `PointerEvent` the tracker reads. */
interface PointerEventLike {
  clientX: number;
  pointerType?: string;
}

/** Where the tracker listens: `window` in the app, a plain `EventTarget` in tests. */
export interface PointerEventSource {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

/** The view's horizontal extent in client pixels (`getBoundingClientRect`'s left and width). */
export interface HorizontalArea {
  left: number;
  width: number;
}

/**
 * Horizontal pointer position as a share of half the area's width from its centre: -1 at the left
 * edge, +1 at the right edge, beyond ±1 outside the area. Null when the area has no width.
 */
export function pointerOffset(clientX: number, area: HorizontalArea): number | null {
  if (!(area.width > 0) || !Number.isFinite(clientX) || !Number.isFinite(area.left)) return null;
  const half = area.width / 2;
  return (clientX - (area.left + half)) / half;
}

export class MouseTracker {
  private clientX: number | null = null;
  private enabled = false;

  private readonly onPointerMove = (e: Event): void => {
    const p = e as unknown as PointerEventLike;
    if (p.pointerType === 'touch') return;
    if (Number.isFinite(p.clientX)) this.clientX = p.clientX;
  };

  constructor(
    private readonly target: PointerEventSource,
    private readonly area: () => HorizontalArea,
  ) {
    target.addEventListener('pointermove', this.onPointerMove);
  }

  /** Switches mouse steering on or off (a setting). Off, `frame` gives null. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** The pointer for this frame, or null while mouse steering is off or no pointer was seen. */
  frame(): MouseFrame | null {
    if (!this.enabled || this.clientX === null) return null;
    const x = pointerOffset(this.clientX, this.area());
    return x === null ? null : { x };
  }

  dispose(): void {
    this.target.removeEventListener('pointermove', this.onPointerMove);
    this.clientX = null;
  }
}
