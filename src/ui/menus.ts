/**
 * The menus of the app shell, as plain HTML over the 3D view: home, drill select, free drive,
 * settings and pause (issue #31; owner review R28), the disclaimer and the desktop-only notice
 * (issue #32; owner review R35). Each builder returns its screen's root and the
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
export type MenuId = 'home' | 'drills' | 'freeDrive' | 'settings' | 'pause' | 'about';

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
  /** Opens the disclaimer again. */
  about: HTMLButtonElement;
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
  const about = button(STRINGS.home.about);
  nav.append(freeDrive, drills, settings, about);
  const notes = el('p', 'menu-notes', STRINGS.home.notYet);
  root.append(warning, disclaimer, boot, nav, notes);
  return { root, drills, freeDrive, settings, about, progress, status };
}

// ---------------------------------------------------------------------------------------------

export interface AboutScreen {
  root: HTMLElement;
  /** "I understand" on first launch, "Back" afterwards (`setFirstLaunch`). */
  close: HTMLButtonElement;
  setFirstLaunch: (first: boolean) => void;
}

/** The official pages the disclaimer links to, as plain links that open in a new tab. */
function buildLinks(): HTMLElement {
  const list = el('ul', 'menu-links');
  for (const link of STRINGS.about.links) {
    const item = el('li');
    const a = el('a', undefined, link.label);
    a.href = link.href;
    a.target = '_blank';
    // No referrer and no handle on this page for the site opened.
    a.rel = 'noopener noreferrer';
    a.append(el('span', 'visually-hidden', ` ${STRINGS.about.newTab}`));
    item.append(a, el('span', 'menu-link-note', link.note));
    list.append(item);
  }
  return list;
}

/** The disclaimer (spec 13): what the simulator is and is not, and where to learn more. */
export function buildAbout(): AboutScreen {
  const root = screen('about', el('h2', undefined, STRINGS.about.title));
  for (const text of STRINGS.about.paragraphs) root.append(el('p', undefined, text));
  root.append(el('h3', undefined, STRINGS.about.linksTitle), buildLinks());
  const close = button(STRINGS.about.acknowledge, 'menu-button menu-start');
  root.append(close);
  const setFirstLaunch = (first: boolean): void => {
    close.textContent = first ? STRINGS.about.acknowledge : STRINGS.common.back;
  };
  return { root, close, setFirstLaunch };
}

// ---------------------------------------------------------------------------------------------

export interface DesktopOnlyScreen {
  root: HTMLElement;
  continueAnyway: HTMLButtonElement;
}

/** The notice phones and tablets get instead of the app (spec 1, "Platforms"). */
export function buildDesktopOnly(): DesktopOnlyScreen {
  const root = el('section', 'menu');
  root.dataset['menu'] = 'desktopOnly';
  const heading = el('h1', undefined, STRINGS.desktopOnly.title);
  heading.id = 'menu-desktopOnly-title';
  root.setAttribute('aria-labelledby', heading.id);
  const continueAnyway = button(STRINGS.desktopOnly.continueAnyway, 'menu-button menu-back');
  root.append(
    heading,
    el('p', undefined, STRINGS.desktopOnly.text),
    el('p', 'menu-notes', STRINGS.home.disclaimer),
    continueAnyway,
    el('p', 'menu-notes', STRINGS.desktopOnly.continueHelp),
  );
  return { root, continueAnyway };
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

export interface FreeDriveScreen<S extends string> {
  root: HTMLElement;
  start: HTMLButtonElement;
  back: HTMLButtonElement;
  /** The surface chosen. */
  surface: () => S;
}

export function buildFreeDrive<S extends string>(
  surfaces: readonly S[],
  labels: Readonly<Record<S, string>>,
): FreeDriveScreen<S> {
  const root = screen('freeDrive', el('h2', undefined, STRINGS.freeDrive.title));
  const intro = el('p', undefined, STRINGS.freeDrive.intro);
  const fieldset = el('fieldset', 'menu-choice');
  fieldset.append(el('legend', undefined, STRINGS.freeDrive.surface));
  const radios = surfaces.map((surface, i) => {
    const label = el('label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'surface';
    radio.value = surface;
    radio.checked = i === 0;
    label.append(radio, el('span', undefined, labels[surface]));
    fieldset.append(label);
    return radio;
  });
  const start = button(STRINGS.common.loading, 'menu-button menu-start');
  start.disabled = true;
  const aids = el('p', 'menu-notes', STRINGS.freeDrive.aids);
  const keys = buildKeyList();
  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(intro, fieldset, start, aids, keys, back);
  const first = surfaces[0] as S;
  const surface = (): S => (radios.find((r) => r.checked)?.value as S | undefined) ?? first;
  return { root, start, back, surface };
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
  /** Shows the outcome of "clear my data", or none. */
  setDataNote: (text: string | null) => void;
}

/** Callbacks of the settings screen: each fires on a change, with the new value. */
export interface SettingsHandlers {
  quality: (quality: QualityPresetId) => void;
  fieldOfView: (camera: CameraMode, deg: number) => void;
  speedUnit: (unit: SpeedUnit) => void;
  /** Sound and rumble: the changed fields. */
  sound: (change: Partial<SoundSettings>) => void;
  /** "Clear my data", once confirmed. Resolves when done; the buttons stay disabled meanwhile. */
  clearData: () => Promise<void>;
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

  const sound = buildSoundSettings(handlers.sound);

  const note = el('p', 'menu-status');
  note.setAttribute('role', 'status');
  const data = buildMyData(handlers.clearData);
  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(quality, fov, units, sound.root, note, data.root, back);

  const show = (settings: Settings): void => {
    for (const radio of qualityRadios) radio.checked = radio.value === settings.quality;
    for (const { mode, input, describe } of fovInputs) {
      input.value = String(settings.fieldOfViewDeg[mode] ?? DEFAULT_FOV_DEG[mode]);
      describe();
    }
    for (const radio of unitRadios) radio.checked = radio.value === settings.speedUnit;
    sound.show(settings);
  };
  const setNote = (text: string | null): void => {
    note.textContent = text ?? '';
  };
  const showSettings = (settings: Settings): void => {
    data.reset();
    show(settings);
  };
  return { root, back, show: showSettings, setNote, setDataNote: data.setNote };
}

/** "Clear my data" (spec 13), with a confirmation step so one click cannot wipe everything. */
/** The settings that the sound and rumble section changes. */
export type SoundSettings = Pick<Settings, 'audioVolume' | 'audioMuted' | 'rumble'>;

/** Step of the volume slider, percent. */
export const VOLUME_STEP_PCT = 5;

/** Sound and rumble (issue #34): mute, master volume, gamepad rumble. */
function buildSoundSettings(change: (c: Partial<SoundSettings>) => void): {
  root: HTMLElement;
  show: (settings: SoundSettings) => void;
} {
  const root = el('fieldset', 'menu-sliders menu-sound');
  root.append(el('legend', undefined, STRINGS.sound.title));
  const checkbox = (name: string, text: string): HTMLInputElement => {
    const label = el('label', 'menu-check');
    const input = el('input');
    input.type = 'checkbox';
    input.name = name;
    label.append(input, el('span', undefined, text));
    root.append(label);
    return input;
  };

  const mute = checkbox('audio-muted', STRINGS.sound.mute);
  const volumeLabel = el('label');
  const volumeText = el('span');
  const volume = el('input');
  volume.type = 'range';
  volume.name = 'audio-volume';
  volume.min = '0';
  volume.max = '100';
  volume.step = String(VOLUME_STEP_PCT);
  volumeLabel.append(volumeText, volume);
  root.append(volumeLabel, el('p', 'menu-help', STRINGS.sound.help));
  const rumble = checkbox('rumble', STRINGS.sound.rumble);
  root.append(el('p', 'menu-help', STRINGS.sound.rumbleHelp));

  const describe = (): void => {
    volumeText.textContent = STRINGS.sound.volume(Number(volume.value));
  };
  mute.addEventListener('change', () => change({ audioMuted: mute.checked }));
  volume.addEventListener('input', () => {
    describe();
    change({ audioVolume: Number(volume.value) / 100 });
  });
  rumble.addEventListener('change', () => change({ rumble: rumble.checked }));

  const show = (settings: SoundSettings): void => {
    mute.checked = settings.audioMuted;
    volume.value = String(Math.round(settings.audioVolume * 100));
    describe();
    rumble.checked = settings.rumble;
  };
  return { root, show };
}

function buildMyData(clearData: () => Promise<void>): {
  root: HTMLElement;
  reset: () => void;
  setNote: (text: string | null) => void;
} {
  const root = el('fieldset', 'menu-data');
  root.append(el('legend', undefined, STRINGS.myData.title));
  root.append(el('p', 'menu-help', STRINGS.myData.help));
  const clear = button(STRINGS.myData.clear, 'menu-button menu-danger');
  const confirm = el('div', 'menu-confirm');
  confirm.hidden = true;
  const yes = button(STRINGS.myData.confirmYes, 'menu-button menu-danger');
  const no = button(STRINGS.myData.confirmNo, 'menu-button menu-back');
  confirm.append(el('p', undefined, STRINGS.myData.confirm), yes, no);
  const note = el('p', 'menu-status');
  note.setAttribute('role', 'status');
  root.append(clear, confirm, note);

  const reset = (): void => {
    confirm.hidden = true;
    clear.hidden = false;
    note.textContent = '';
  };
  clear.addEventListener('click', () => {
    note.textContent = '';
    clear.hidden = true;
    confirm.hidden = false;
    no.focus();
  });
  no.addEventListener('click', () => {
    reset();
    clear.focus();
  });
  yes.addEventListener('click', () => {
    yes.disabled = true;
    no.disabled = true;
    void clearData().finally(() => {
      yes.disabled = false;
      no.disabled = false;
      confirm.hidden = true;
      clear.hidden = false;
      clear.focus();
    });
  });
  const setNote = (text: string | null): void => {
    note.textContent = text ?? '';
  };
  return { root, reset, setNote };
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
