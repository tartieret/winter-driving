/**
 * The menus of the app shell, as plain HTML over the 3D view: home, drill select, free drive,
 * settings and pause (issue #31; owner review R28), the disclaimer and the desktop-only notice
 * (issue #32; owner review R35), and the controls screen (issue #27; owner review R37). Each builder returns its screen's root and the
 * controls the app shell (`src/app/app.ts`) wires; the builders hold no state of their own beyond
 * the form controls. Every text comes from `./strings.ts` (W10).
 */

import {
  cloneBindings,
  DEFAULT_BINDINGS,
  KEY_SLOTS_PER_ACTION,
  KEYBOARD_ACTIONS,
  MAX_KEYS_PER_ACTION,
  rebindKey,
  type InputBindings,
  type KeyboardAction,
} from '../input/bindings';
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
export type MenuId =
  'home' | 'drills' | 'freeDrive' | 'settings' | 'controls' | 'pause' | 'about' | 'postRun';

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

export function button(text: string, className = 'menu-button'): HTMLButtonElement {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
}

/** A menu screen: a section labelled by its heading. */
export function screen(id: MenuId, heading: HTMLHeadingElement): HTMLElement {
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

/** What an available drill asks and how it is scored (src/ui/drillGuide.ts; issue #163). */
export interface DrillInfo {
  /** The drill's goal, one sentence. */
  goal: string;
  /** What to do and when. */
  steps: string;
  /** What the score rewards: a heading, then one short line per part of the score. */
  score: { title: string; lines: readonly string[] };
  /** The technique the drill teaches (the cited coaching brief). */
  technique: string;
}

export interface DrillsScreen {
  root: HTMLElement;
  back: HTMLButtonElement;
  /** The Start button of each available drill, by drill id. */
  starts: Map<string, HTMLButtonElement>;
  /** Shows an available drill's goal, steps, score line and technique (again when they change). */
  setInfo: (id: string, info: DrillInfo) => void;
}

/** The score line of the drill list: its heading, then one item per part of the score. */
function scoreBlock(score: DrillInfo['score']): HTMLElement {
  const block = el('div', 'drill-score');
  const lines = el('ul', 'drill-score-lines');
  lines.append(...score.lines.map((line) => el('li', undefined, line)));
  block.append(el('p', 'drill-score-title', score.title), lines);
  return block;
}

export function buildDrills(rows: readonly DrillRow[]): DrillsScreen {
  const root = screen('drills', el('h2', undefined, STRINGS.drills.title));
  const intro = el('p', undefined, STRINGS.drills.intro);
  const list = el('ol', 'drill-list');
  const starts = new Map<string, HTMLButtonElement>();
  const infos = new Map<string, HTMLElement>();
  for (const row of rows) {
    const item = el('li', 'drill-item');
    item.dataset['drill'] = row.id;
    const number = el('span', 'drill-number', STRINGS.drills.number(row.number));
    const body = el('div', 'drill-body');
    const title = el('span', 'drill-title', row.title);
    body.append(title);
    item.append(number, body);
    if (row.available) {
      const info = el('div', 'drill-info');
      body.append(info);
      infos.set(row.id, info);
      const start = button(STRINGS.freeDrive.start, 'menu-button drill-start');
      start.setAttribute('aria-label', STRINGS.drills.start(row.title));
      // Enabled by the app shell once the physics worker is ready.
      start.disabled = true;
      starts.set(row.id, start);
      item.append(start);
    }
    list.append(item);
  }
  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(intro, list, back);
  const setInfo = (id: string, info: DrillInfo): void => {
    const box = infos.get(id);
    if (box === undefined) return;
    // The goal shows; what to do, the score and the technique open on demand, so the list of
    // seven drills stays short enough to scan.
    const more = el('details', 'drill-more');
    more.append(
      el('summary', undefined, STRINGS.drillGuide.moreTitle),
      el('p', 'drill-steps', info.steps),
      scoreBlock(info.score),
      el('p', 'drill-technique-title', STRINGS.drillGuide.techniqueTitle),
      el('p', 'drill-technique', info.technique),
    );
    box.replaceChildren(el('p', 'drill-goal', info.goal), more);
  };
  return { root, back, starts, setInfo };
}

// ---------------------------------------------------------------------------------------------

export interface FreeDriveScreen<S extends string> {
  root: HTMLElement;
  start: HTMLButtonElement;
  back: HTMLButtonElement;
  /** The surface chosen. */
  surface: () => S;
  /** Shows the driver's keys (and the mouse, when it steers) in the key list. */
  setKeys: (bindings: InputBindings, mouseSteering: boolean) => void;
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
  keys.set(DEFAULT_BINDINGS, false);
  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(intro, fieldset, start, aids, keys.root, back);
  const first = surfaces[0] as S;
  const surface = (): S => (radios.find((r) => r.checked)?.value as S | undefined) ?? first;
  return { root, start, back, surface, setKeys: keys.set };
}

/** The key list of free drive: the driver's bindings, then the app's own keys. */
function buildKeyList(): {
  root: HTMLElement;
  set: (bindings: InputBindings, mouseSteering: boolean) => void;
} {
  const root = el('div', 'menu-keys');
  root.append(el('h3', undefined, STRINGS.controls.title));
  const list = el('dl');
  const hint = el('p', 'menu-help', STRINGS.controls.changeHint);
  root.append(list, hint);
  const set = (bindings: InputBindings, mouseSteering: boolean): void => {
    const rows: [string, string][] = KEYBOARD_ACTIONS.map((action) => [
      STRINGS.controls.keys(bindings.keyboard[action].map(STRINGS.bindings.keyName)),
      STRINGS.controls.actions[action],
    ]);
    if (mouseSteering) rows.push([STRINGS.controls.mouse, STRINGS.controls.mouseAction]);
    rows.push(...STRINGS.controls.fixed.map(([k, a]): [string, string] => [k, a]));
    list.replaceChildren(
      ...rows.flatMap(([k, a]) => [el('dt', undefined, k), el('dd', undefined, a)]),
    );
  };
  return { root, set };
}

// ---------------------------------------------------------------------------------------------

export interface SettingsScreen {
  root: HTMLElement;
  back: HTMLButtonElement;
  /** Opens the controls screen (mouse steering and key bindings). */
  controls: HTMLButtonElement;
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
  const controls = button(STRINGS.bindings.open);
  controls.dataset['open'] = 'controls';

  const note = el('p', 'menu-status');
  note.setAttribute('role', 'status');
  const data = buildMyData(handlers.clearData);
  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(quality, fov, units, sound.root, controls, note, data.root, back);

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
  return { root, back, controls, show: showSettings, setNote, setDataNote: data.setNote };
}

// ---------------------------------------------------------------------------------------------

export interface ControlsScreen {
  root: HTMLElement;
  back: HTMLButtonElement;
  /** Shows the settings' bindings and mouse steering, and cancels a key capture. */
  show: (settings: Settings) => void;
  /** Whether a key button is waiting for the new key (the app leaves Esc to it then). */
  capturing: () => boolean;
}

/** Callbacks of the controls screen: each fires on a change, with the new value. */
export interface ControlsHandlers {
  bindings: (bindings: InputBindings) => void;
  mouseSteering: (on: boolean) => void;
  /** Reset to defaults: the default bindings, mouse steering off. */
  reset: () => void;
}

/** Where a key capture listens: `window` in the app. */
export interface CaptureTarget {
  addEventListener(
    type: 'keydown',
    listener: (event: KeyboardEvent) => void,
    options: { capture: boolean },
  ): void;
  removeEventListener(
    type: 'keydown',
    listener: (event: KeyboardEvent) => void,
    options: { capture: boolean },
  ): void;
}

/**
 * The controls screen (spec 7; issue #27, owner review R37): mouse steering on or off, and each
 * driving action's keys. Selecting a key button waits for the next key press (Esc cancels, as does
 * leaving the button); `rebindKey` decides what the press does, and the result shows in a status
 * line. The gamepad's controls are listed, not remappable yet.
 */
export function buildControls(
  handlers: ControlsHandlers,
  captureTarget: CaptureTarget = window,
): ControlsScreen {
  const root = screen('controls', el('h2', undefined, STRINGS.bindings.title));
  let bindings: InputBindings = DEFAULT_BINDINGS;

  // Mouse steering.
  const mouse = el('fieldset', 'menu-choice');
  mouse.append(el('legend', undefined, STRINGS.bindings.mouseTitle));
  const mouseLabel = el('label');
  const mouseToggle = el('input');
  mouseToggle.type = 'checkbox';
  mouseToggle.name = 'mouse-steering';
  mouseToggle.addEventListener('change', () => handlers.mouseSteering(mouseToggle.checked));
  mouseLabel.append(mouseToggle, el('span', undefined, STRINGS.bindings.mouseToggle));
  mouse.append(mouseLabel, el('p', 'menu-help', STRINGS.bindings.mouseHelp));

  // Keys.
  const keysSet = el('fieldset', 'menu-bindings');
  keysSet.append(el('legend', undefined, STRINGS.bindings.keysTitle));
  keysSet.append(el('p', 'menu-help', STRINGS.bindings.keysHelp));
  const table = el('div', 'binding-list');
  keysSet.append(table);
  const status = el('p', 'menu-status');
  status.setAttribute('role', 'status');
  const reset = button(STRINGS.bindings.reset);
  keysSet.append(status, reset, el('p', 'menu-help', STRINGS.bindings.gamepad));

  const back = button(STRINGS.common.back, 'menu-button menu-back');
  root.append(mouse, keysSet, back);

  /** The key button waiting for a key, with its action and slot. */
  let capture: { action: KeyboardAction; slot: number; button: HTMLButtonElement } | null = null;

  const keyName = (code: string | undefined): string =>
    code === undefined ? STRINGS.bindings.none : STRINGS.bindings.keyName(code);

  const describe = (b: HTMLButtonElement, action: KeyboardAction, slot: number): void => {
    const name = keyName(bindings.keyboard[action][slot]);
    b.textContent = name;
    b.setAttribute(
      'aria-label',
      STRINGS.bindings.slotLabel(STRINGS.bindings.actions[action], slot + 1, name),
    );
  };

  const onKey = (event: KeyboardEvent): void => {
    if (!capture) return;
    // The key is the new binding (or Esc, cancel): nothing else on the page sees it.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    const { action, slot, button: target } = capture;
    if (event.code === 'Escape') {
      stopCapture();
      target.focus();
      return;
    }
    const name = STRINGS.bindings.keyName(event.code);
    const result = rebindKey(bindings, action, slot, event.code);
    stopCapture();
    if (result.ok) {
      bindings = result.bindings;
      render();
      handlers.bindings(bindings);
      status.textContent =
        result.movedFrom === null
          ? STRINGS.bindings.saved(name, STRINGS.bindings.actions[action])
          : STRINGS.bindings.moved(
              name,
              STRINGS.bindings.actions[result.movedFrom],
              result.replacedBy === null ? null : STRINGS.bindings.keyName(result.replacedBy),
            );
    } else if (result.reason === 'reserved') status.textContent = STRINGS.bindings.reserved(name);
    else if (result.reason === 'onlyKey' && result.action !== null)
      status.textContent = STRINGS.bindings.onlyKey(name, STRINGS.bindings.actions[result.action]);
    else status.textContent = STRINGS.bindings.invalid;
    table.querySelector<HTMLButtonElement>(slotSelector(action, slot))?.focus();
  };

  const slotSelector = (action: KeyboardAction, slot: number): string =>
    `button[data-action="${action}"][data-slot="${slot}"]`;

  function stopCapture(): void {
    if (!capture) return;
    const { action, slot, button: b } = capture;
    capture = null;
    captureTarget.removeEventListener('keydown', onKey, { capture: true });
    b.classList.remove('capturing');
    if (b.isConnected) describe(b, action, slot);
  }

  function startCapture(action: KeyboardAction, slot: number, b: HTMLButtonElement): void {
    stopCapture();
    capture = { action, slot, button: b };
    b.classList.add('capturing');
    b.textContent = STRINGS.bindings.pressKey;
    b.setAttribute(
      'aria-label',
      STRINGS.bindings.pressKeyLabel(STRINGS.bindings.actions[action], slot + 1),
    );
    status.textContent = '';
    captureTarget.addEventListener('keydown', onKey, { capture: true });
  }

  function render(): void {
    const rows = KEYBOARD_ACTIONS.map((action) => {
      const row = el('div', 'binding-row');
      row.dataset['action'] = action;
      row.append(el('span', 'binding-action', STRINGS.bindings.actions[action]));
      const count = Math.min(
        MAX_KEYS_PER_ACTION,
        Math.max(KEY_SLOTS_PER_ACTION, bindings.keyboard[action].length),
      );
      for (let slot = 0; slot < count; slot++) {
        // Only the first empty slot can take a key (keys stay packed from the first slot).
        if (slot > bindings.keyboard[action].length) break;
        const b = button('', 'menu-button binding-key');
        b.dataset['action'] = action;
        b.dataset['slot'] = String(slot);
        describe(b, action, slot);
        b.addEventListener('click', () => startCapture(action, slot, b));
        b.addEventListener('blur', () => {
          if (capture?.button === b) stopCapture();
        });
        row.append(b);
      }
      return row;
    });
    table.replaceChildren(...rows);
  }

  reset.addEventListener('click', () => {
    stopCapture();
    bindings = cloneBindings(DEFAULT_BINDINGS);
    mouseToggle.checked = false;
    render();
    handlers.reset();
    status.textContent = STRINGS.bindings.resetDone;
  });

  const show = (settings: Settings): void => {
    stopCapture();
    bindings = settings.bindings;
    mouseToggle.checked = settings.mouseSteering;
    status.textContent = '';
    render();
  };
  return { root, back, show, capturing: () => capture !== null };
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
  /** Restart (free drive) or Retry (a drill): the run again from its start. */
  restart: HTMLButtonElement;
  /** Back to the drill list (drills only). */
  drillList: HTMLButtonElement;
  settings: HTMLButtonElement;
  menu: HTMLButtonElement;
  /** Labels the menu for a drill (Retry, Drill list) or free drive (Restart, no drill list). */
  setDrill: (drill: boolean) => void;
}

/** The pause menu (issue #165, owner review R59): Resume, Retry, Drill list, Settings, Home. */
export function buildPause(): PauseScreen {
  const root = screen('pause', el('h2', undefined, STRINGS.pause.title));
  const nav = el('nav', 'menu-nav');
  const resume = button(STRINGS.pause.resume);
  const restart = button(STRINGS.pause.restart);
  const drillList = button(STRINGS.pause.drillList);
  const settings = button(STRINGS.pause.settings);
  const menu = button(STRINGS.pause.menu);
  nav.append(resume, restart, drillList, settings, menu);
  const keys = el('p', 'menu-notes');
  root.append(nav, keys);
  const setDrill = (drill: boolean): void => {
    restart.textContent = drill ? STRINGS.pause.retry : STRINGS.pause.restart;
    drillList.hidden = !drill;
    keys.textContent = STRINGS.pause.keys(drill);
  };
  setDrill(false);
  return { root, resume, restart, drillList, settings, menu, setDrill };
}
