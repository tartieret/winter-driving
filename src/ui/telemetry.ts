/**
 * The telemetry strip of the replay viewer (docs/spec.md, section 8.3; issue #49, owner-review
 * R47): one canvas with a row per channel over the run's time, the event markers across every row,
 * and a playhead.
 *
 * Rows, top to bottom: speed (the driver's unit); steering (+left up) with the drill's reference
 * trace dashed when it has one; throttle and brake, with the reference dashed; front and rear slip
 * angle (degrees); yaw rate against its target (degrees per second): the bicycle model's uncapped
 * target, the one the Skid marker measures against, dashed, and ESC's capped target as a fainter
 * dotted line; ABS, TCS and ESC activity as bars. Signed rows share a zero line and scale to their largest value (at least a floor), so a
 * calm run is not blown up to full height. The values come from `telemetryChannels`
 * (src/coach/telemetry.ts); this module only draws.
 *
 * Cost: the traces are drawn once, to an offscreen canvas, when the strip opens or its size
 * changes. Each frame then copies that picture and draws the playhead, and only when the playhead
 * moved by a device pixel, so scrubbing a 90 s run costs one image copy per frame.
 *
 * Pointer: pressing and dragging across the strip calls `onSeek` with the time under the pointer.
 * The viewer's range input is the keyboard and screen reader control of the same time.
 */

import {
  MARKER_KINDS,
  maxOf,
  symmetricRange,
  telemetryChannels,
  timeTickStep,
  type MarkerKind,
  type ReferenceInputTrace,
  type TelemetryChannels,
  type TelemetryMarker,
} from '../coach/telemetry';
import type { VehicleState } from '../physics/types';
import { STRINGS } from './strings';
import { speedInUnit, type SpeedUnit } from './units';

const T = STRINGS.telemetry;
const RAD_TO_DEG = 180 / Math.PI;

/** Height of the strip, CSS px, at the smallest supported view (1280x800) and at most. */
export const TELEMETRY_HEIGHT_PX = 272;
export const TELEMETRY_MAX_HEIGHT_PX = 380;
/** Share of the view's height the strip takes between those two. */
const TELEMETRY_HEIGHT_SHARE = 0.34;

/**
 * The strip's height for a view `viewHeight` CSS px tall: a third of it, from
 * `TELEMETRY_HEIGHT_PX` (1280x800) to `TELEMETRY_MAX_HEIGHT_PX`, so a taller screen reads easier
 * while the road keeps most of a short one.
 */
export function telemetryHeight(viewHeight: number): number {
  const share = Math.round(viewHeight * TELEMETRY_HEIGHT_SHARE);
  return Math.min(TELEMETRY_MAX_HEIGHT_PX, Math.max(TELEMETRY_HEIGHT_PX, share));
}
/** Left margin for the row labels, CSS px. */
const LABEL_WIDTH_PX = 132;
const RIGHT_PAD_PX = 10;
const TOP_PAD_PX = 12;
const AXIS_HEIGHT_PX = 16;
const ROW_GAP_PX = 4;

/** Smallest full scale of the signed rows, so noise stays small: degrees and degrees per second. */
const SLIP_FLOOR_DEG = 3;
const YAW_FLOOR_DEG_S = 10;
/** Smallest full scale of the speed row, in the driver's unit. */
const SPEED_FLOOR = 10;

/** Colours of the traces, on the strip's dark background. */
export const TELEMETRY_COLOURS = {
  grid: 'rgb(255 255 255 / 14%)',
  zero: 'rgb(255 255 255 / 30%)',
  label: 'rgb(255 255 255 / 85%)',
  faint: 'rgb(255 255 255 / 55%)',
  speed: '#e8eef5',
  steer: '#7fb2ff',
  throttle: '#8fd694',
  brake: '#ff7a6b',
  front: '#5fd0ff',
  rear: '#f2b705',
  yaw: '#e8eef5',
  target: '#c39bff',
  escTarget: 'rgb(195 155 255 / 55%)',
  reference: 'rgb(255 255 255 / 60%)',
  abs: '#f2b705',
  tcs: '#8fd694',
  esc: '#ff7a6b',
  playhead: '#ffffff',
} as const;

/** Colour of each marker kind (a reaction: by whether it matches the technique). */
export function markerColour(marker: Pick<TelemetryMarker, 'kind' | 'correct'>): string {
  switch (marker.kind) {
    case 'skid':
      return '#ff3b30';
    case 'reaction':
      return marker.correct === false ? '#f2b705' : '#8fd694';
    case 'recovery':
      return '#4f7dff';
    case 'overcorrection':
      return '#ff4fa0';
    case 'pumping':
      return '#3fd4cf';
    case 'hit':
      return '#ff9f1a';
  }
}

type RowId = 'speed' | 'steer' | 'pedals' | 'slip' | 'yaw' | 'aids';

/** Share of the rows' height each row gets. */
const ROW_WEIGHTS: Readonly<Record<RowId, number>> = {
  speed: 0.8,
  steer: 1,
  pedals: 1,
  slip: 1.4,
  yaw: 1.4,
  aids: 1.2,
};
const ROW_ORDER: readonly RowId[] = ['speed', 'steer', 'pedals', 'slip', 'yaw', 'aids'];

export interface RowBox {
  id: RowId;
  top: number;
  height: number;
}

/** The rows' boxes in CSS px for a strip `height` tall. */
export function telemetryRows(height: number): RowBox[] {
  const total = ROW_ORDER.reduce((s, id) => s + ROW_WEIGHTS[id], 0);
  const space = height - TOP_PAD_PX - AXIS_HEIGHT_PX - ROW_GAP_PX * (ROW_ORDER.length - 1);
  let top = TOP_PAD_PX;
  return ROW_ORDER.map((id) => {
    const h = (space * ROW_WEIGHTS[id]) / total;
    const box = { id, top, height: h };
    top += h + ROW_GAP_PX;
    return box;
  });
}

/** Maps run time to x and back, for a plot area from `left` to `right` (CSS px). */
export class TimeAxis {
  constructor(
    readonly start: number,
    readonly end: number,
    readonly left: number,
    readonly right: number,
  ) {}

  x(t: number): number {
    const span = this.end - this.start;
    if (!(span > 0)) return this.left;
    return this.left + ((t - this.start) / span) * (this.right - this.left);
  }

  /** The time under x, clamped to the run. */
  time(x: number): number {
    const width = this.right - this.left;
    const share = width > 0 ? (x - this.left) / width : 0;
    return this.start + Math.min(1, Math.max(0, share)) * (this.end - this.start);
  }
}

export interface TelemetryData {
  snapshots: readonly VehicleState[];
  markers: readonly TelemetryMarker[];
  reference?: ReferenceInputTrace | null;
}

export class TelemetryStrip {
  readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D | null;
  /** The traces, drawn once per data or size change. */
  private readonly traces: HTMLCanvasElement;
  private channels: TelemetryChannels | null = null;
  private data: TelemetryData | null = null;
  private axis = new TimeAxis(0, 1, LABEL_WIDTH_PX, LABEL_WIDTH_PX + 1);
  private widthPx = 0;
  private heightPx = TELEMETRY_HEIGHT_PX;
  private pixelRatio = 1;
  /** Playhead x drawn last, device px; NaN forces a redraw. */
  private drawnPlayhead = Number.NaN;
  private playheadTime = 0;
  private dragging = false;
  private unit: SpeedUnit = 'kmh';
  /** The legend's reference entry, shown only when the drill has a reference trace. */
  private referenceKey: HTMLElement | null = null;

  /** Called with the time under the pointer while the driver drags across the strip. */
  onSeek: (time: number) => void = () => undefined;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'telemetry';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'telemetry-canvas';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', T.label);
    this.canvas.dataset['testid'] = 'telemetry';
    this.root.append(this.canvas, this.buildLegend());
    this.context = this.canvas.getContext('2d');
    this.traces = document.createElement('canvas');

    this.canvas.addEventListener('pointerdown', (event) => {
      this.dragging = true;
      this.canvas.setPointerCapture(event.pointerId);
      this.seekAt(event);
    });
    this.canvas.addEventListener('pointermove', (event) => {
      if (this.dragging) this.seekAt(event);
    });
    const stop = (event: PointerEvent): void => {
      this.dragging = false;
      if (this.canvas.hasPointerCapture(event.pointerId))
        this.canvas.releasePointerCapture(event.pointerId);
    };
    this.canvas.addEventListener('pointerup', stop);
    this.canvas.addEventListener('pointercancel', stop);
  }

  setSpeedUnit(unit: SpeedUnit): void {
    if (unit === this.unit) return;
    this.unit = unit;
    this.redrawTraces();
  }

  /** Shows a run: computes its channels and draws its traces. */
  show(data: TelemetryData): void {
    this.data = data;
    this.channels = telemetryChannels(data.snapshots);
    if (this.referenceKey) this.referenceKey.hidden = (data.reference?.samples.length ?? 0) === 0;
    this.resize();
  }

  /** Re-measures the strip (on open and window resize) and redraws its traces. */
  resize(): void {
    const width = Math.max(1, Math.round(this.canvas.clientWidth || this.root.clientWidth || 1));
    this.widthPx = width;
    this.heightPx = telemetryHeight(window.innerHeight);
    this.pixelRatio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    for (const c of [this.canvas, this.traces]) {
      c.width = Math.round(width * this.pixelRatio);
      c.height = Math.round(this.heightPx * this.pixelRatio);
    }
    this.canvas.style.height = `${this.heightPx}px`;
    this.redrawTraces();
  }

  /** Draws the playhead at run time `time`, s; does nothing if it has not moved by a pixel. */
  setPlayhead(time: number): void {
    this.playheadTime = time;
    const ctx = this.context;
    if (ctx === null || this.channels === null) return;
    const x = Math.round(this.axis.x(time) * this.pixelRatio);
    if (x === this.drawnPlayhead) return;
    this.drawnPlayhead = x;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.traces, 0, 0);
    ctx.fillStyle = TELEMETRY_COLOURS.playhead;
    const w = Math.max(1, Math.round(this.pixelRatio * 1.5));
    ctx.fillRect(x - (w >> 1), 0, w, this.canvas.height - AXIS_HEIGHT_PX * this.pixelRatio);
  }

  private seekAt(event: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.onSeek(this.axis.time(event.clientX - rect.left));
  }

  private buildLegend(): HTMLElement {
    const legend = document.createElement('p');
    legend.className = 'telemetry-legend';
    const item = (colour: string, text: string, line: boolean | 'dotted' = false): HTMLElement => {
      const span = document.createElement('span');
      span.className = 'telemetry-key';
      const swatch = document.createElement('span');
      const style = line === 'dotted' ? ' dotted' : line ? ' dashed' : '';
      swatch.className = `telemetry-swatch${style}`;
      swatch.style.borderColor = colour;
      span.append(swatch, document.createTextNode(text));
      return span;
    };
    const C = TELEMETRY_COLOURS;
    legend.append(
      item(C.throttle, T.legend.throttle),
      item(C.brake, T.legend.brake),
      item(C.front, T.legend.front),
      item(C.rear, T.legend.rear),
      item(C.yaw, T.legend.yawRate),
      item(C.target, T.legend.yawTarget, true),
      item(C.escTarget, T.legend.yawEscTarget, 'dotted'),
    );
    this.referenceKey = item(C.reference, T.legend.reference, true);
    legend.append(this.referenceKey);
    const title = document.createElement('span');
    title.className = 'telemetry-key telemetry-key-title';
    title.textContent = T.markersTitle;
    legend.append(title);
    for (const kind of MARKER_KINDS) {
      if (kind === 'reaction') {
        legend.append(
          item(markerColour({ kind, correct: true }), T.reactionCorrect),
          item(markerColour({ kind, correct: false }), T.reactionWrong),
        );
      } else legend.append(item(markerColour({ kind }), T.markers[kind as MarkerKind]));
    }
    return legend;
  }

  private redrawTraces(): void {
    this.drawnPlayhead = Number.NaN;
    const ctx = this.traces.getContext('2d');
    const c = this.channels;
    const data = this.data;
    if (ctx === null || c === null || data === null) return;
    const r = this.pixelRatio;
    ctx.setTransform(r, 0, 0, r, 0, 0);
    ctx.clearRect(0, 0, this.widthPx, this.heightPx);
    const n = c.time.length;
    const start = n > 0 ? (c.time[0] as number) : 0;
    const end = n > 0 ? (c.time[n - 1] as number) : 1;
    this.axis = new TimeAxis(start, end, LABEL_WIDTH_PX, this.widthPx - RIGHT_PAD_PX);
    const axis = this.axis;
    const rows = telemetryRows(this.heightPx);
    const box = (id: RowId): RowBox => rows.find((b) => b.id === id) as RowBox;
    const C = TELEMETRY_COLOURS;
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    // Grid: one vertical line per time tick, labelled under the rows.
    const step = timeTickStep(end - start);
    const bottom = this.heightPx - AXIS_HEIGHT_PX;
    ctx.fillStyle = C.faint;
    ctx.textAlign = 'center';
    for (let t = Math.ceil(start / step) * step; t <= end + 1e-9; t += step) {
      const x = axis.x(t);
      ctx.fillStyle = C.grid;
      ctx.fillRect(Math.round(x), TOP_PAD_PX, 1, bottom - TOP_PAD_PX);
      ctx.fillStyle = C.faint;
      ctx.fillText(T.seconds(Number(t.toFixed(3))), x, bottom + AXIS_HEIGHT_PX / 2);
    }

    const label = (b: RowBox, text: string, scale: string): void => {
      ctx.textAlign = 'left';
      ctx.fillStyle = C.label;
      ctx.fillText(text, 6, b.top + Math.min(8, b.height / 4));
      ctx.fillStyle = C.faint;
      ctx.fillText(scale, 6, b.top + Math.min(8, b.height / 4) + 14);
    };
    /** Draws `values` (one per snapshot, already scaled) from `lo` to `hi` in box `b`. */
    const trace = (
      b: RowBox,
      values: ArrayLike<number>,
      lo: number,
      hi: number,
      colour: string,
      scale = 1,
      dashed: boolean | 'dotted' = false,
      times: ArrayLike<number> = c.time,
    ): void => {
      const y = (v: number): number => b.top + b.height - ((v * scale - lo) / (hi - lo)) * b.height;
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1.5;
      ctx.setLineDash(dashed === 'dotted' ? [1.5, 3] : dashed ? [5, 4] : []);
      ctx.beginPath();
      for (let i = 0; i < values.length; i++) {
        const px = axis.x(times[i] as number);
        const py = y(values[i] as number);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const zero = (b: RowBox): void => {
      ctx.fillStyle = C.zero;
      ctx.fillRect(axis.left, Math.round(b.top + b.height / 2), axis.right - axis.left, 1);
    };
    const baseline = (b: RowBox): void => {
      ctx.fillStyle = C.grid;
      ctx.fillRect(axis.left, Math.round(b.top + b.height), axis.right - axis.left, 1);
    };

    // Speed, in the driver's unit.
    const unitName = STRINGS.settings.unitNames[this.unit];
    const speedScale = speedInUnit(1, this.unit);
    const speedMax = maxOf(SPEED_FLOOR, c.speed) * speedScale;
    const speedTop = Math.max(SPEED_FLOOR, Math.ceil(speedMax / 10) * 10);
    const speedBox = box('speed');
    baseline(speedBox);
    label(speedBox, T.speed(unitName), T.max(speedMax));
    trace(speedBox, c.speed, 0, speedTop, C.speed, speedScale);

    // Reference inputs, sampled as the drill stored them.
    const reference = data.reference?.samples ?? [];
    const refTimes = reference.map((s) => s.time);

    // Steering, +left up.
    const steerBox = box('steer');
    zero(steerBox);
    label(steerBox, T.steering, T.scale(1));
    // A reference longer than the run is cut at the run's end, not drawn over the right margin.
    const clipToAxis = (draw: () => void): void => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(axis.left, 0, axis.right - axis.left, this.heightPx);
      ctx.clip();
      draw();
      ctx.restore();
    };
    if (reference.length > 0) {
      clipToAxis(() =>
        trace(
          steerBox,
          reference.map((s) => s.steer),
          -1,
          1,
          C.reference,
          1,
          true,
          refTimes,
        ),
      );
    }
    trace(steerBox, c.steer, -1, 1, C.steer);

    // Pedals.
    const pedalBox = box('pedals');
    baseline(pedalBox);
    label(pedalBox, T.pedals, T.pedalRange);
    if (reference.length > 0) {
      const refThrottle = reference.map((s) => s.throttle);
      const refBrake = reference.map((s) => s.brake);
      clipToAxis(() => {
        trace(pedalBox, refThrottle, 0, 1, C.reference, 1, true, refTimes);
        trace(pedalBox, refBrake, 0, 1, C.reference, 1, true, refTimes);
      });
    }
    trace(pedalBox, c.throttle, 0, 1, C.throttle);
    trace(pedalBox, c.brake, 0, 1, C.brake);

    // Slip angles, degrees.
    const slipBox = box('slip');
    const slipRange = symmetricRange(SLIP_FLOOR_DEG / RAD_TO_DEG, c.slipFront, c.slipRear);
    zero(slipBox);
    label(slipBox, T.slip, T.scale(slipRange * RAD_TO_DEG));
    trace(slipBox, c.slipFront, -slipRange, slipRange, C.front);
    trace(slipBox, c.slipRear, -slipRange, slipRange, C.rear);

    // Yaw rate against target, degrees per second.
    const yawBox = box('yaw');
    const yawRange = symmetricRange(
      YAW_FLOOR_DEG_S / RAD_TO_DEG,
      c.yawRate,
      c.yawRateTarget,
      c.yawRateTargetEsc,
    );
    zero(yawBox);
    label(yawBox, T.yaw, T.scale(yawRange * RAD_TO_DEG));
    trace(yawBox, c.yawRateTargetEsc, -yawRange, yawRange, C.escTarget, 1, 'dotted');
    trace(yawBox, c.yawRateTarget, -yawRange, yawRange, C.target, 1, true);
    trace(yawBox, c.yawRate, -yawRange, yawRange, C.yaw);

    // Aids: a bar wherever each is active.
    const aidBox = box('aids');
    const lane = aidBox.height / 3;
    const lanes: readonly [string, Uint8Array, string][] = [
      [T.abs, c.abs, C.abs],
      [T.tcs, c.tcs, C.tcs],
      [T.esc, c.esc, C.esc],
    ];
    ctx.font = '11px system-ui, sans-serif';
    lanes.forEach(([name, values, colour], k) => {
      const top = aidBox.top + k * lane;
      ctx.textAlign = 'right';
      ctx.fillStyle = C.label;
      ctx.fillText(name, LABEL_WIDTH_PX - 8, top + lane / 2);
      ctx.fillStyle = C.grid;
      ctx.fillRect(axis.left, Math.round(top + lane / 2), axis.right - axis.left, 1);
      ctx.fillStyle = colour;
      let from = -1;
      for (let i = 0; i <= values.length; i++) {
        const on = i < values.length && values[i] === 1;
        if (on && from < 0) from = i;
        if (!on && from >= 0) {
          const x0 = axis.x(c.time[from] as number);
          const x1 = axis.x(c.time[Math.min(i, values.length - 1)] as number);
          ctx.fillRect(x0, top + 2, Math.max(1, x1 - x0), lane - 4);
          from = -1;
        }
      }
    });
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = C.label;
    ctx.fillText(T.aids, 6, aidBox.top + lane / 2);

    // Event markers: a line across the rows and a triangle on top.
    for (const m of data.markers) {
      const x = Math.round(axis.x(m.time));
      ctx.fillStyle = markerColour(m);
      ctx.globalAlpha = 0.6;
      ctx.fillRect(x, TOP_PAD_PX, 1, bottom - TOP_PAD_PX);
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.moveTo(x - 5, 1);
      ctx.lineTo(x + 5, 1);
      ctx.lineTo(x, TOP_PAD_PX - 1);
      ctx.closePath();
      ctx.fill();
    }

    this.setPlayhead(this.playheadTime);
  }
}
