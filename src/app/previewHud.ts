/**
 * The app's interim HUD (src/app/session.ts): speed, gear, steering and pedal bars and the
 * ABS, TCS and ESC lights, as plain HTML over the canvas. The bars show both what the driver asks for (the keys
 * or the pad, before smoothing) and what the car gets (after smoothing), so the keyboard smoothing
 * is visible (Product Rule 2). Interim: the HUD of #33 replaces it.
 *
 * The formatting helpers are pure, for Vitest; `PreviewHud` only writes them into the DOM. Its text
 * comes from `src/ui/strings.ts` (W10). Sizes
 * are set through the CSSOM (`style.setProperty`), which the site's Content Security Policy allows
 * (no inline style attributes).
 */

import type { InputDisplay } from '../input/mapping';
import type { VehicleState } from '../physics/types';
import { STRINGS } from '../ui/strings';
import { speedInUnit, type SpeedUnit } from '../ui/units';

/** Speed readout in the chosen unit, whole numbers, never negative. */
export function formatSpeed(speed: number, unit: SpeedUnit): string {
  return String(Math.round(Math.max(0, speedInUnit(speed, unit))));
}

/** Gear readout: N for neutral, R for reverse, else the gear number. */
export function formatGear(gear: number): string {
  if (gear === 0) return STRINGS.hud.neutral;
  if (gear < 0) return STRINGS.hud.reverse;
  return String(gear);
}

/** A steering value -1..1 (+ left) as a bar from the centre: left edge and width, percent. */
export function steerBar(steer: number): { leftPct: number; widthPct: number } {
  const s = Math.min(1, Math.max(-1, steer));
  // + left: a left steer grows the bar from the centre toward the left.
  const widthPct = Math.abs(s) * 50;
  return { leftPct: s > 0 ? 50 - widthPct : 50, widthPct };
}

/** A pedal value 0..1 as a bar width, percent. */
export function pedalPct(pedal: number): number {
  return Math.min(1, Math.max(0, pedal)) * 100;
}

const pct = (x: number): string => `${x.toFixed(1)}%`;

interface Bar {
  actual: HTMLElement;
  requested: HTMLElement;
}

function makeBar(parent: HTMLElement, label: string, kind: 'steer' | 'pedal'): Bar {
  const row = document.createElement('div');
  row.className = 'hud-row';
  const name = document.createElement('span');
  name.className = 'hud-label';
  name.textContent = label;
  const track = document.createElement('div');
  track.className = `hud-track hud-track-${kind}`;
  const actual = document.createElement('div');
  actual.className = 'hud-bar';
  const requested = document.createElement('div');
  requested.className = 'hud-requested';
  track.append(actual, requested);
  row.append(name, track);
  parent.append(row);
  return { actual, requested };
}

export class PreviewHud {
  readonly root = document.createElement('div');
  private readonly speed = document.createElement('span');
  private readonly gear = document.createElement('span');
  private readonly abs = document.createElement('span');
  private readonly tcs = document.createElement('span');
  private readonly esc = document.createElement('span');
  private readonly slow = document.createElement('p');
  private readonly unit = document.createElement('span');
  private speedUnit: SpeedUnit = 'kmh';
  private readonly steer: Bar;
  private readonly throttle: Bar;
  private readonly brake: Bar;

  constructor() {
    this.root.className = 'preview-hud';
    this.root.setAttribute('aria-live', 'off');

    const top = document.createElement('div');
    top.className = 'hud-top';
    this.speed.className = 'hud-speed';
    this.speed.dataset['testid'] = 'speed';
    const unit = this.unit;
    unit.className = 'hud-unit';
    unit.textContent = STRINGS.settings.unitNames[this.speedUnit];
    this.gear.className = 'hud-gear';
    this.abs.className = 'hud-light';
    this.abs.textContent = STRINGS.hud.abs;
    this.abs.title = STRINGS.hud.absTitle;
    this.tcs.className = 'hud-light';
    this.tcs.textContent = STRINGS.hud.tcs;
    this.tcs.title = STRINGS.hud.tcsTitle;
    this.esc.className = 'hud-light';
    this.esc.textContent = STRINGS.hud.esc;
    this.esc.title = STRINGS.hud.escTitle;
    top.append(this.speed, unit, this.gear, this.abs, this.tcs, this.esc);
    this.root.append(top);

    this.steer = makeBar(this.root, STRINGS.hud.steering, 'steer');
    this.throttle = makeBar(this.root, STRINGS.hud.throttle, 'pedal');
    this.brake = makeBar(this.root, STRINGS.hud.brake, 'pedal');

    const legend = document.createElement('p');
    legend.className = 'hud-legend';
    legend.textContent = STRINGS.hud.legend;
    this.slow.className = 'hud-slow';
    this.slow.textContent = STRINGS.hud.runningSlow;
    this.slow.hidden = true;
    this.root.append(legend, this.slow);
  }

  update(state: Readonly<VehicleState>, display: InputDisplay | null): void {
    this.speed.textContent = formatSpeed(state.speed, this.speedUnit);
    this.gear.textContent = STRINGS.hud.gear(formatGear(state.powertrain.gear));
    this.abs.classList.toggle('on', state.aids.abs.active);
    this.tcs.classList.toggle('on', state.aids.tcs.active);
    this.esc.classList.toggle('on', state.aids.esc.active);
    if (!display) return;
    const s = steerBar(display.smoothed.steer);
    this.steer.actual.style.setProperty('left', pct(s.leftPct));
    this.steer.actual.style.setProperty('width', pct(s.widthPct));
    // The requested steering is a marker line at its position: centre plus half the value, + left.
    const rawSteer = Math.min(1, Math.max(-1, display.raw.steer));
    this.steer.requested.style.setProperty('left', pct(50 - rawSteer * 50));
    this.throttle.actual.style.setProperty('width', pct(pedalPct(display.smoothed.throttle)));
    this.throttle.requested.style.setProperty('left', pct(pedalPct(display.raw.throttle)));
    this.brake.actual.style.setProperty('width', pct(pedalPct(display.smoothed.brake)));
    this.brake.requested.style.setProperty('left', pct(pedalPct(display.raw.brake)));
  }

  /** Sets the unit of the speed readout (settings). */
  setSpeedUnit(unit: SpeedUnit): void {
    this.speedUnit = unit;
    this.unit.textContent = STRINGS.settings.unitNames[unit];
  }

  setRunningSlow(slow: boolean): void {
    this.slow.hidden = !slow;
  }
}
