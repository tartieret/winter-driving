/**
 * The HUD while driving (docs/spec.md, section 8.1; issue #33; look and feel: owner review R33),
 * as plain HTML and SVG over the canvas:
 *
 * - top left: speed and gear in the chosen unit, the ABS, TCS and ESC lights, the steering wheel
 *   angle, and the steering, throttle and brake bars;
 * - top right: the grip meter (one bar per tire, laid out as the car seen from above) and the
 *   top-down inset of heading against direction of travel;
 * - top centre: the running-slow and low-frame-rate warnings.
 *
 * Every gauge reads the interpolated worker snapshot (`VehicleState`) only. The bars show the
 * inputs as the physics used them (`state.input`, after the input layer's smoothing); the thin
 * line on each bar is what the driver asks for before smoothing (`InputDisplay.raw`), so the
 * smoothing is visible (Product Rule 2). The HUD never writes any state.
 *
 * What each gauge shows is computed in `./hudModel.ts` (pure, tested in Vitest); this class only
 * writes it, and only when a value changed, so a frame costs a few DOM writes at most. Sizes and
 * positions go through the CSSOM (`style.setProperty`) and SVG `transform` attributes, which the
 * site's Content Security Policy allows (no inline style attributes). Text comes from
 * `./strings.ts` (W10).
 *
 * `update` measures its own cost and writes the mean and the worst of each 60 frames to
 * `data-cost-ms` and `data-cost-max-ms` on the root, for the Playwright budget check (spec 10).
 */

import type { InputDisplay } from '../input/mapping';
import { WHEEL_IDS, type VehicleState, type WheelId, type WheelState } from '../physics/types';
import {
  AidLight,
  formatGear,
  formatSpeed,
  pedalPct,
  steerBar,
  steeringWheel,
  steerMarkPct,
  travelAngle,
  wheelGrip,
  type GripLevel,
} from './hudModel';
import { STRINGS } from './strings';
import type { SpeedUnit } from './units';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Frames per cost sample written to the root's data attributes. */
const COST_FRAMES = 60;

const pct = (x: number): string => `${x.toFixed(1)}%`;

function div(className: string, parent?: HTMLElement): HTMLDivElement {
  const node = document.createElement('div');
  node.className = className;
  parent?.append(node);
  return node;
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.append(node);
  return node;
}

/** A text node's content, written only on change. */
class Text {
  private last = '';
  constructor(readonly node: Element) {}
  set(text: string): void {
    if (text === this.last) return;
    this.last = text;
    this.node.textContent = text;
  }
}

/** One CSS property of an element, written only on change. */
class Prop {
  private last = '';
  constructor(
    private readonly node: HTMLElement,
    private readonly name: string,
  ) {}
  set(value: string): void {
    if (value === this.last) return;
    this.last = value;
    this.node.style.setProperty(this.name, value);
  }
}

/** An SVG transform attribute after a fixed `base` transform, written only on change. */
class Transform {
  private last = '';
  constructor(
    private readonly node: SVGElement,
    private readonly base = '',
  ) {}
  set(value: string): void {
    if (value === this.last) return;
    this.last = value;
    this.node.setAttribute('transform', this.base ? `${this.base} ${value}` : value);
  }
}

/** A class toggle, written only on change. */
class Flag {
  private last: boolean | null = null;
  constructor(
    private readonly node: Element,
    private readonly name: string,
  ) {}
  set(on: boolean): void {
    if (on === this.last) return;
    this.last = on;
    this.node.classList.toggle(this.name, on);
  }
}

/** A bar with the requested marker: steering (from the centre) or a pedal (from the left). */
class InputBar {
  readonly left: Prop;
  readonly width: Prop;
  readonly mark: Prop;

  constructor(parent: HTMLElement, label: string, kind: 'steer' | 'pedal') {
    const row = div('hud-row', parent);
    const name = document.createElement('span');
    name.className = 'hud-label';
    name.textContent = label;
    const track = div(`hud-track hud-track-${kind}`);
    const bar = div('hud-bar', track);
    const requested = div('hud-requested', track);
    row.append(name, track);
    this.left = new Prop(bar, 'left');
    this.width = new Prop(bar, 'width');
    this.mark = new Prop(requested, 'left');
  }
}

/**
 * One aid's light: lit while it acts (held briefly), struck through when switched off. Activity
 * comes from every snapshot (`record`); the frame shows it (`show`).
 */
class AidLamp {
  readonly root = document.createElement('span');
  private readonly lit = new Flag(this.root, 'on');
  private readonly off = new Flag(this.root, 'off');
  private readonly light = new AidLight();
  private lastEnabled: boolean | null = null;

  constructor(
    private readonly name: string,
    private readonly onTitle: string,
  ) {
    this.root.className = 'hud-light';
    this.root.textContent = name;
    this.root.title = onTitle;
  }

  /** One snapshot from the worker, as it arrives. */
  record(enabled: boolean, active: boolean, timeS: number): void {
    this.light.record(enabled && active, timeS);
  }

  /** The displayed frame: `timeS` is the shown state's simulation time. */
  show(enabled: boolean, timeS: number): void {
    this.lit.set(enabled && this.light.lit(timeS));
    if (enabled === this.lastEnabled) return;
    this.lastEnabled = enabled;
    this.off.set(!enabled);
    this.root.title = enabled ? this.onTitle : STRINGS.hud.aidOff(this.name);
  }

  reset(): void {
    this.light.reset();
    this.lit.set(false);
  }
}

/**
 * One tire's grip bar: the fill's height is the friction use, full and red past the friction
 * peak; the cell is marked off the ground (dashed, empty, its tooltip says so) when the wheel is
 * in the air.
 */
class GripGauge {
  private readonly height: Prop;
  private readonly fill: HTMLElement;
  private readonly cell: HTMLElement;
  private readonly airborne: Flag;
  private level: GripLevel | null = null;

  constructor(
    parent: HTMLElement,
    private readonly wheel: WheelId,
  ) {
    this.cell = div(`hud-grip-cell hud-grip-${wheel}`, parent);
    this.cell.title = STRINGS.hud.wheelNames[wheel];
    const track = div('hud-grip-track', this.cell);
    this.fill = div('hud-grip-fill', track);
    const label = document.createElement('span');
    label.className = 'hud-grip-label';
    label.textContent = STRINGS.hud.wheels[wheel];
    this.cell.append(label);
    this.height = new Prop(this.fill, 'height');
    this.airborne = new Flag(this.cell, 'airborne');
  }

  update(wheel: Readonly<WheelState>): void {
    const g = wheelGrip(wheel);
    this.height.set(pct(g.pct));
    if (g.level === this.level) return;
    if (this.level) this.fill.classList.remove(`level-${this.level}`);
    this.fill.classList.add(`level-${g.level}`);
    const air = g.level === 'air';
    if (air !== (this.level === 'air')) {
      this.cell.title = air
        ? STRINGS.hud.wheelOffGround(this.wheel)
        : STRINGS.hud.wheelNames[this.wheel];
    }
    this.airborne.set(air);
    this.level = g.level;
  }
}

export class Hud {
  readonly root = div('hud');
  private readonly speed: Text;
  private readonly unit: Text;
  private readonly gear: Text;
  private readonly lamps: { abs: AidLamp; tcs: AidLamp; esc: AidLamp };
  private readonly wheelRotate: Transform;
  private readonly wheelText: Text;
  private readonly steer: InputBar;
  private readonly throttle: InputBar;
  private readonly brake: InputBar;
  private readonly grip: GripGauge[];
  private readonly travelArrow: Transform;
  private readonly travelShown: Flag;
  private readonly frontWheels: Transform[];
  private readonly slow: HTMLElement;
  private readonly lowFps: HTMLElement;
  private speedUnit: SpeedUnit = 'kmh';
  private costSumMs = 0;
  private costMaxMs = 0;
  private costFrames = 0;

  constructor() {
    this.root.setAttribute('aria-live', 'off');

    // Top left: readouts and inputs.
    const main = div('hud-panel hud-main', this.root);
    const top = div('hud-top', main);
    const speed = document.createElement('span');
    speed.className = 'hud-speed';
    speed.dataset['testid'] = 'speed';
    const unit = document.createElement('span');
    unit.className = 'hud-unit';
    const gear = document.createElement('span');
    gear.className = 'hud-gear';
    this.lamps = {
      abs: new AidLamp(STRINGS.hud.abs, STRINGS.hud.absTitle),
      tcs: new AidLamp(STRINGS.hud.tcs, STRINGS.hud.tcsTitle),
      esc: new AidLamp(STRINGS.hud.esc, STRINGS.hud.escTitle),
    };
    top.append(speed, unit, gear, this.lamps.abs.root, this.lamps.tcs.root, this.lamps.esc.root);
    this.speed = new Text(speed);
    this.unit = new Text(unit);
    this.gear = new Text(gear);
    this.unit.set(STRINGS.settings.unitNames[this.speedUnit]);

    const wheelRow = div('hud-wheel', main);
    const wheelSvg = svg('svg', { viewBox: '-20 -20 40 40', class: 'hud-wheel-svg' }, wheelRow);
    wheelSvg.setAttribute('aria-hidden', 'true');
    const wheelGroup = svg('g', {}, wheelSvg);
    svg('circle', { r: '16', class: 'hud-wheel-rim' }, wheelGroup);
    svg('path', { d: 'M -16 0 L 16 0 M 0 0 L 0 16', class: 'hud-wheel-spoke' }, wheelGroup);
    svg('path', { d: 'M 0 -19 L 0 -12', class: 'hud-wheel-top' }, wheelGroup);
    this.wheelRotate = new Transform(wheelGroup);
    const wheelText = document.createElement('span');
    wheelText.className = 'hud-wheel-text';
    wheelRow.append(wheelText);
    this.wheelText = new Text(wheelText);

    this.steer = new InputBar(main, STRINGS.hud.steering, 'steer');
    this.throttle = new InputBar(main, STRINGS.hud.throttle, 'pedal');
    this.brake = new InputBar(main, STRINGS.hud.brake, 'pedal');
    const legend = document.createElement('p');
    legend.className = 'hud-legend';
    legend.textContent = STRINGS.hud.legend;
    main.append(legend);

    // Top right: grip meter and the heading-against-travel inset.
    const side = div('hud-panel hud-side', this.root);
    const gripBox = div('hud-box', side);
    gripBox.title = STRINGS.hud.gripTitle;
    const gripTitle = document.createElement('p');
    gripTitle.className = 'hud-box-title';
    gripTitle.textContent = STRINGS.hud.grip;
    gripBox.append(gripTitle);
    const gripGrid = div('hud-grip', gripBox);
    gripGrid.dataset['testid'] = 'grip';
    this.grip = WHEEL_IDS.map((w) => new GripGauge(gripGrid, w));

    const travelBox = div('hud-box', side);
    travelBox.title = STRINGS.hud.travelTitle;
    const travelTitle = document.createElement('p');
    travelTitle.className = 'hud-box-title';
    travelTitle.textContent = STRINGS.hud.travel;
    travelBox.append(travelTitle);
    const inset = svg('svg', { viewBox: '-30 -30 60 60', class: 'hud-travel' }, travelBox);
    inset.setAttribute('role', 'img');
    inset.setAttribute('aria-label', STRINGS.hud.travelTitle);
    svg('circle', { r: '28', class: 'hud-travel-ring' }, inset);
    // The car, pointing up (its heading), with its front wheels turned by the road-wheel angle.
    svg('rect', { x: '-6', y: '-12', width: '12', height: '24', rx: '3', class: 'hud-car' }, inset);
    svg('path', { d: 'M -4 -9 L 0 -13 L 4 -9', class: 'hud-car-nose' }, inset);
    this.frontWheels = [-8, 8].map((x) => {
      const g = svg('g', {}, inset);
      svg('rect', { x: '-1.5', y: '-3.5', width: '3', height: '7', class: 'hud-car-wheel' }, g);
      return new Transform(g, `translate(${x} -7)`);
    });
    for (const w of this.frontWheels) w.set('rotate(0)');
    for (const [x, y] of [
      [-8, 7],
      [8, 7],
    ] as const)
      svg(
        'rect',
        { x: String(x - 1.5), y: String(y - 3.5), width: '3', height: '7', class: 'hud-car-wheel' },
        inset,
      );
    const arrow = svg('g', { class: 'hud-travel-arrow' }, inset);
    svg('path', { d: 'M 0 0 L 0 -25' }, arrow);
    svg('path', { d: 'M -4 -20 L 0 -26 L 4 -20' }, arrow);
    this.travelArrow = new Transform(arrow);
    this.travelShown = new Flag(arrow, 'shown');

    // Top centre: warnings.
    const warnings = div('hud-warnings', this.root);
    this.slow = document.createElement('p');
    this.slow.className = 'hud-warning';
    this.slow.dataset['testid'] = 'running-slow';
    this.slow.textContent = STRINGS.hud.runningSlow;
    this.slow.hidden = true;
    this.lowFps = document.createElement('p');
    this.lowFps.className = 'hud-warning';
    this.lowFps.dataset['testid'] = 'low-frame-rate';
    this.lowFps.textContent = STRINGS.hud.lowFrameRate;
    this.lowFps.hidden = true;
    warnings.append(this.slow, this.lowFps);
  }

  /**
   * Shows `state` (the interpolated snapshot) and the driver's requests before smoothing
   * (`display`, null before the first input sample).
   */
  update(state: Readonly<VehicleState>, display: InputDisplay | null): void {
    const t0 = performance.now();

    this.speed.set(formatSpeed(state.speed, this.speedUnit));
    this.gear.set(STRINGS.hud.gear(formatGear(state.powertrain.gear)));
    const { abs, tcs, esc } = state.aids;
    this.lamps.abs.show(abs.enabled, state.time);
    this.lamps.tcs.show(tcs.enabled, state.time);
    this.lamps.esc.show(esc.enabled, state.time);

    const wheel = steeringWheel(state.steeringWheelAngle);
    this.wheelRotate.set(`rotate(${wheel.rotateDeg.toFixed(1)})`);
    this.wheelText.set(wheel.text);

    const s = steerBar(state.input.steer);
    this.steer.left.set(pct(s.leftPct));
    this.steer.width.set(pct(s.widthPct));
    this.throttle.width.set(pct(pedalPct(state.input.throttle)));
    this.brake.width.set(pct(pedalPct(state.input.brake)));
    if (display) {
      this.steer.mark.set(pct(steerMarkPct(display.raw.steer)));
      this.throttle.mark.set(pct(pedalPct(display.raw.throttle)));
      this.brake.mark.set(pct(pedalPct(display.raw.brake)));
    }

    for (let i = 0; i < 4; i += 1) this.grip[i]?.update(state.wheels[i as 0 | 1 | 2 | 3]);

    // Inset: screen rotation is clockwise-positive, a + (left) angle turns anticlockwise.
    const travel = travelAngle(state.velocity);
    this.travelShown.set(travel !== null);
    if (travel !== null) this.travelArrow.set(`rotate(${((-travel * 180) / Math.PI).toFixed(1)})`);
    const roadWheelDeg = (-state.roadWheelAngle * 180) / Math.PI;
    for (const w of this.frontWheels) w.set(`rotate(${roadWheelDeg.toFixed(1)})`);

    this.recordCost(performance.now() - t0);
  }

  /**
   * Feeds the aid lights one snapshot of the current run, as it arrives from the worker: every
   * snapshot counts, so an intervention shorter than a displayed frame still lights (held
   * `AID_LIGHT_HOLD_S`). `update` then shows the held state.
   */
  recordSnapshot(state: Readonly<VehicleState>): void {
    const { abs, tcs, esc } = state.aids;
    this.lamps.abs.record(abs.enabled, abs.active, state.time);
    this.lamps.tcs.record(tcs.enabled, tcs.active, state.time);
    this.lamps.esc.record(esc.enabled, esc.active, state.time);
  }

  /** Sets the unit of the speed readout (settings). */
  setSpeedUnit(unit: SpeedUnit): void {
    this.speedUnit = unit;
    this.unit.set(STRINGS.settings.unitNames[unit]);
  }

  /** The physics worker cannot keep real time (worker `runningSlow`). */
  setRunningSlow(slow: boolean): void {
    this.slow.hidden = !slow;
  }

  /** The display stays under 30 fps (`LowFrameRateMonitor`). */
  setLowFrameRate(low: boolean): void {
    if (this.lowFps.hidden === !low) return;
    this.lowFps.hidden = !low;
  }

  /** A new run: the aid lights start dark. */
  reset(): void {
    for (const lamp of Object.values(this.lamps)) lamp.reset();
  }

  private recordCost(ms: number): void {
    this.costSumMs += ms;
    this.costMaxMs = Math.max(this.costMaxMs, ms);
    this.costFrames += 1;
    if (this.costFrames < COST_FRAMES) return;
    this.root.dataset['costMs'] = (this.costSumMs / this.costFrames).toFixed(3);
    this.root.dataset['costMaxMs'] = this.costMaxMs.toFixed(3);
    this.costSumMs = 0;
    this.costMaxMs = 0;
    this.costFrames = 0;
  }
}
