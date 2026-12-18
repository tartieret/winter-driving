/**
 * Frame-cost figures for the frame-rate target (docs/spec.md, section 10: 60 fps and under 12 ms
 * of main-thread work per frame on the reference laptop, medium preset, mountain highway), over a
 * sliding window of frames.
 *
 * What a frame's `costMs` should hold: the main thread's time inside the animation-frame callback
 * (state sampling, scene update, HUD, and the `renderer.render` call), measured with
 * `performance.now()` around it. `renderMs` is the share spent in `renderer.render`: the CPU side of
 * the draw (scene traversal, WebGL calls). The GPU's own work runs elsewhere and is not counted;
 * the frame rate (from the intervals between frames) is what shows it.
 *
 * Shown by the `?scene` development view and, with `?perf` in the URL, by the app's driving view
 * (src/app/session.ts), for the reference-laptop check in docs/release-qa.md.
 */

/** Frames the figures average over (about 2 s at 60 fps). */
export const FRAME_STATS_WINDOW = 120;

export interface FrameStatsSummary {
  /** Frames per second, from the mean interval between frames. */
  fps: number;
  /** Mean main-thread time in the frame callback, ms. */
  meanCostMs: number;
  /** 95th percentile of it, ms (the slow frames a mean hides). */
  p95CostMs: number;
  /** Mean time inside `renderer.render`, ms (part of `meanCostMs`). */
  meanRenderMs: number;
  /** Frames in the window. */
  frames: number;
}

export class FrameStats {
  private readonly intervals: number[] = [];
  private readonly costs: number[] = [];
  private readonly renders: number[] = [];

  constructor(private readonly window = FRAME_STATS_WINDOW) {}

  /**
   * Records one frame: `intervalS` since the previous frame (s; omit for the first frame),
   * `costMs` and `renderMs` as in the module doc.
   */
  record(intervalS: number | undefined, costMs: number, renderMs: number): void {
    if (intervalS !== undefined && intervalS > 0) this.push(this.intervals, intervalS);
    this.push(this.costs, costMs);
    this.push(this.renders, renderMs);
  }

  /** Forgets every frame (a pause or a menu: those frames are not driving). */
  reset(): void {
    this.intervals.length = 0;
    this.costs.length = 0;
    this.renders.length = 0;
  }

  /** The figures over the window, or null before the first frame. */
  summary(): FrameStatsSummary | null {
    if (this.costs.length === 0) return null;
    const sorted = [...this.costs].sort((a, b) => a - b);
    const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)] as number;
    const meanInterval = mean(this.intervals);
    return {
      fps: meanInterval > 0 ? 1 / meanInterval : 0,
      meanCostMs: mean(this.costs),
      p95CostMs: p95,
      meanRenderMs: mean(this.renders),
      frames: this.costs.length,
    };
  }

  private push(list: number[], value: number): void {
    list.push(value);
    if (list.length > this.window) list.shift();
  }
}

function mean(list: readonly number[]): number {
  return list.length === 0 ? 0 : list.reduce((a, b) => a + b, 0) / list.length;
}

/**
 * What the last frame drew, from `renderer.info.render` after the `render` call (shadow pass
 * included): machine-independent figures to compare a slow machine's frame with another's.
 */
export interface DrawCounts {
  calls: number;
  triangles: number;
}

/** One line for a readout, for example "60.0 fps, 4.20 ms main thread per frame (...)". */
export function formatFrameStats(
  summary: Readonly<FrameStatsSummary>,
  draw?: Readonly<DrawCounts>,
): string {
  const counts = draw ? `, ${draw.calls} draw calls, ${draw.triangles} triangles` : '';
  return (
    `${summary.fps.toFixed(1)} fps, ${summary.meanCostMs.toFixed(2)} ms main thread per frame ` +
    `(95th percentile ${summary.p95CostMs.toFixed(2)} ms, render call ${summary.meanRenderMs.toFixed(2)} ms)` +
    counts
  );
}

/**
 * Writes the figures on `host`'s data attributes for the Playwright checks:
 * `data-fps`, `data-frame-ms` (mean), `data-frame-p95-ms`, `data-render-ms`, and with `draw`,
 * `data-draw-calls` and `data-triangles`.
 */
export function writeFrameStats(
  host: HTMLElement,
  summary: Readonly<FrameStatsSummary>,
  draw?: Readonly<DrawCounts>,
): void {
  host.dataset['fps'] = summary.fps.toFixed(1);
  host.dataset['frameMs'] = summary.meanCostMs.toFixed(2);
  host.dataset['frameP95Ms'] = summary.p95CostMs.toFixed(2);
  host.dataset['renderMs'] = summary.meanRenderMs.toFixed(2);
  if (draw) {
    host.dataset['drawCalls'] = String(draw.calls);
    host.dataset['triangles'] = String(draw.triangles);
  }
}
