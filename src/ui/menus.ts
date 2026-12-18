/**
 * The menus of the app shell, as plain HTML over the 3D view: home, drill select, free drive,
 * settings and pause (issue #31; owner review R28). Each builder returns its screen's root and the
 * controls the app shell (`src/app/app.ts`) wires; the builders hold no state of their own beyond
 * the form controls. Every text comes from `./strings.ts` (W10).
 */

import {
  CAMERA_LABELS,
  CAMERA_MODES,
  DEFAULT_FOV_DEG,
  FOV_MAX_DEG,
  FOV_MIN_DEG,
} from '../render/cameras';
import type { CameraMode } from '../render/cameras';
import { QUALITY_PRESET_IDS, type QualityPresetId } from '../render/quality';
import type { Settings } from './storage';
import { STRINGS } from './strings';
import { SPEED_UNITS, type SpeedUnit } from './units';

/** Step of the field-of-view sliders, degrees. */
export const FOV_STEP_DEG = 5;

/** The screens of the app shell, as `data-screen` on `#app` names them. */
export type MenuId = 'home' | 'drills' | 'freeDrive' | 'settings' | 'pause';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, className = 'menu-button'): HTMLButtonElement {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
}

/** A menu screen: a section labelled by its heading. */
function screen(id: MenuId, heading: HTMLHeadingElement): HTMLElement {
  const root = el('section', 'menu');
  root.dataset['menu'] = id;
  heading.id = `menu-${id}-title`;
  root.setAttribute('aria-labelledby', heading.id);
  root.hidden = true;
  root.append(heading);
  return root;
}

// ---------------------------------------------------------------------------------------------

export interface HomeScreen {
  root: HTMLElement;
  drills: HTMLButtonElement;
  freeDrive: HTMLButtonElement;
  settings: HTMLButtonElement;
  /** Start-up progress bar and its text (also where a start-up failure is shown). */
  progress: HTMLProgressElement;
  status: HTMLElement;
}

export function buildHome(): HomeScreen {
  const root = screen('home', el('h1', undefined, STRINGS.appName));
  const warning = el('p', 'menu-warning', STRINGS.home.unvalidated);
  const disclaimer = el('p', undefined, STRINGS.home.disclaimer);
  const boot = el('div', 'menu-boot');
  const progress = el('progress');
  progress.max = 1;
  progress.value = 0;
  progress.setAttribute('aria-label', STRINGS.boot.progressLabel);
  const status = el('p', 'menu-status');
  status.setAttribute('role', 'status');
  boot.append(progress, status);
  const nav = el('nav', 'menu-nav');
  const drills = button(STRINGS.home.drills);
  const freeDrive = button(STRINGS.home.freeDrive);
  const settings = button(STRINGS.home.settings);
  nav.append(freeDrive, drills, settings);
  const notes = el('p', 'menu-notes', STRINGS.home.notYet);
  root.append(warning, disclaimer, boot, nav, notes);
  return { root, drills, freeDrive, settings, progress, status };
}

// ---------------------------------------------------------------------------------------------

/** One row of the drill list, as the screen needs it (`DrillSlot` of `src/app/drills.ts`). */
export interface DrillRow {
  number: number;
  id: string;
  title: string;
  available: boolean;
}

export interface DrillsScreen {
  root: HTMLElement;
  back: HTMLButtonElement;
  /** The Start button of each available drill, by drill id. */
  starts: Map<string, HTMLButtonElement>;
}

export function buildDrills(rows: readonly DrillRow[]): DrillsScreen {
  const root = screen('drills', el('h2', undefined, STRINGS.drills.title));
  const intro = el('p', undefined, STRINGS.drills.intro);
  const list = el('ol', 'drill-list');
  const starts = new Map<string, HTMLButtonElement>();
  for (const row of rows) {
    const item = el('li', 'drill-item');
    item.dataset['drill'] = row.id;
    const number = el('span', 'drill-number', STRINGS.drills.number(row.number));
    const title = el('span', 'drill-title', row.title);
    item.append(number, title);
    if (row.available) {
      const start = button(STRINGS.freeDrive.start, 'menu-button drill-start');
      start.setAttribute('aria-label', STRINGS.drills.start(row.title));
      // Enabled by the app shell once the physics worker is ready.
      start.disabled = true;
      starts.set(row.id, start);
      item.append(start);
    } else {
      item.classList.add('coming-soon');
      item.append(el('span', 'drill-soon', STRINGS.drills.comingSoon));
    }
    list.append(item);
  }
  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(intro, list, back);
  return { root, back, starts };
}

// ---------------------------------------------------------------------------------------------

export interface FreeDriveScreen<P extends string, S extends string> {
  root: HTMLElement;
  start: HTMLButtonElement;
  back: HTMLButtonElement;
  /** The place chosen. */
  place: () => P;
  /** The surface chosen (only places that use it read it). */
  surface: () => S;
}

/** A place free drive offers: its id, and whether it takes the surface choice. */
export interface FreeDrivePlaceRow<P extends string> {
  id: P;
  usesSurface: boolean;
}

/** A fieldset of radio buttons named `name`, one per value, the first checked. */
function radioGroup<V extends string>(
  name: string,
  legend: string,
  values: readonly V[],
  labels: Readonly<Record<V, string>>,
): { fieldset: HTMLFieldSetElement; value: () => V; radios: HTMLInputElement[] } {
  const fieldset = el('fieldset', 'menu-choice');
  fieldset.append(el('legend', undefined, legend));
  const radios = values.map((value, i) => {
    const label = el('label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = name;
    radio.value = value;
    radio.checked = i === 0;
    label.append(radio, el('span', undefined, labels[value]));
    fieldset.append(label);
    return radio;
  });
  const first = values[0] as V;
  const value = (): V => (radios.find((r) => r.checked)?.value as V | undefined) ?? first;
  return { fieldset, value, radios };
}

export function buildFreeDrive<P extends string, S extends string>(
  places: readonly FreeDrivePlaceRow<P>[],
  placeLabels: Readonly<Record<P, string>>,
  surfaces: readonly S[],
  surfaceLabels: Readonly<Record<S, string>>,
): FreeDriveScreen<P, S> {
  const root = screen('freeDrive', el('h2', undefined, STRINGS.freeDrive.title));
  const intro = el('p', undefined, STRINGS.freeDrive.intro);
  const where = radioGroup(
    'place',
    STRINGS.freeDrive.place,
    places.map((p) => p.id),
    placeLabels,
  );
  const surface = radioGroup('surface', STRINGS.freeDrive.surface, surfaces, surfaceLabels);
  // The surface choice is greyed out for a place with its own surfaces (the training area).
  const syncSurface = (): void => {
    const chosen = where.value();
    surface.fieldset.disabled = !(places.find((p) => p.id === chosen)?.usesSurface ?? true);
  };
  for (const radio of where.radios) radio.addEventListener('change', syncSurface);
  syncSurface();
  const start = button(STRINGS.common.loading, 'menu-button menu-start');
  start.disabled = true;
  const aids = el('p', 'menu-notes', STRINGS.freeDrive.aids);
  const keys = buildKeyList();
  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(intro, where.fieldset, surface.fieldset, start, aids, keys, back);
  return { root, start, back, place: where.value, surface: surface.value };
}

function buildKeyList(): HTMLElement {
  const wrap = el('div', 'menu-keys');
  wrap.append(el('h3', undefined, STRINGS.controls.title));
  const keys = el('dl');
  for (const [key, action] of STRINGS.controls.list)
    keys.append(el('dt', undefined, key), el('dd', undefined, action));
  wrap.append(keys);
  return wrap;
}

// ---------------------------------------------------------------------------------------------

export interface SettingsScreen {
  root: HTMLElement;
  back: HTMLButtonElement;
  /** Shows the settings' values in the controls. */
  show: (settings: Settings) => void;
  /** Shows a note under the settings (storage unavailable, save failed), or none. */
  setNote: (text: string | null) => void;
}

/** Callbacks of the settings screen: each fires on a change, with the new value. */
export interface SettingsHandlers {
  quality: (quality: QualityPresetId) => void;
  fieldOfView: (camera: CameraMode, deg: number) => void;
  speedUnit: (unit: SpeedUnit) => void;
}

export function buildSettings(handlers: SettingsHandlers): SettingsScreen {
  const root = screen('settings', el('h2', undefined, STRINGS.settings.title));

  // Quality preset.
  const quality = el('fieldset', 'menu-choice');
  quality.append(el('legend', undefined, STRINGS.settings.quality));
  const qualityRadios = QUALITY_PRESET_IDS.map((id) => {
    const label = el('label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'quality';
    radio.value = id;
    radio.addEventListener('change', () => {
      if (radio.checked) handlers.quality(id);
    });
    label.append(radio, el('span', undefined, STRINGS.settings.qualities[id]));
    quality.append(label);
    return radio;
  });
  quality.append(el('p', 'menu-help', STRINGS.settings.qualityHelp));

  // Field of view per camera.
  const fov = el('fieldset', 'menu-sliders');
  fov.append(el('legend', undefined, STRINGS.settings.fieldOfView));
  const fovInputs = CAMERA_MODES.map((mode) => {
    const label = el('label');
    const text = el('span');
    const input = el('input');
    input.type = 'range';
    input.min = String(FOV_MIN_DEG);
    input.max = String(FOV_MAX_DEG);
    input.step = String(FOV_STEP_DEG);
    input.name = `fov-${mode}`;
    const describe = (): void => {
      text.textContent = STRINGS.settings.fieldOfViewFor(CAMERA_LABELS[mode], Number(input.value));
    };
    input.addEventListener('input', () => {
      describe();
      handlers.fieldOfView(mode, Number(input.value));
    });
    label.append(text, input);
    fov.append(label);
    return { mode, input, describe };
  });

  // Speed unit.
  const units = el('fieldset', 'menu-choice');
  units.append(el('legend', undefined, STRINGS.settings.units));
  const unitRadios = SPEED_UNITS.map((unit) => {
    const label = el('label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'speed-unit';
    radio.value = unit;
    radio.addEventListener('change', () => {
      if (radio.checked) handlers.speedUnit(unit);
    });
    label.append(radio, el('span', undefined, STRINGS.settings.unitNames[unit]));
    units.append(label);
    return radio;
  });

  const note = el('p', 'menu-status');
  note.setAttribute('role', 'status');
  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(quality, fov, units, note, back);

  const show = (settings: Settings): void => {
    for (const radio of qualityRadios) radio.checked = radio.value === settings.quality;
    for (const { mode, input, describe } of fovInputs) {
      input.value = String(settings.fieldOfViewDeg[mode] ?? DEFAULT_FOV_DEG[mode]);
      describe();
    }
    for (const radio of unitRadios) radio.checked = radio.value === settings.speedUnit;
  };
  const setNote = (text: string | null): void => {
    note.textContent = text ?? '';
  };
  return { root, back, show, setNote };
}

// ---------------------------------------------------------------------------------------------

export interface PauseScreen {
  root: HTMLElement;
  resume: HTMLButtonElement;
  restart: HTMLButtonElement;
  settings: HTMLButtonElement;
  menu: HTMLButtonElement;
}

export function buildPause(): PauseScreen {
  const root = screen('pause', el('h2', undefined, STRINGS.pause.title));
  const nav = el('nav', 'menu-nav');
  const resume = button(STRINGS.pause.resume);
  const restart = button(STRINGS.pause.restart);
  const settings = button(STRINGS.pause.settings);
  const menu = button(STRINGS.pause.menu);
  nav.append(resume, restart, settings, menu);
  root.append(nav);
  return { root, resume, restart, settings, menu };
}
