/**
 * The app shell (issue #31): boots the 3D view and the physics worker with a progress bar, then
 * runs the screens (owner review R28):
 *
 * - **home**: title, honest framing, start-up progress, buttons to free drive, drills, settings;
 * - **drills**: drills 1 to 7, each playable once in the drill registry (`src/scenarios/drills.ts`,
 *   listed through `./drills.ts`), else "coming soon";
 * - **freeDrive**: road choice (`./freeDrive.ts`), Start, the key list;
 * - **settings**: quality preset, field of view per camera, speed unit, sound and rumble (issue
 *   #34), stored through `src/ui/storage.ts` and applied at once;
 * - **controls** (from settings): mouse steering and the key bindings (issue #27, owner review
 *   R37), stored and applied the same way;
 * - **driving** (and **ended**, once a run reached its end): the road, the HUD;
 * - **ready hold** (issue #165, owner review R59): a drill, its retry and each of its parts start
 *   with the car at its start pose and the clock stopped (`DriveSession.startHeld`), the brief in
 *   the bar, until the driver presses Space (or A on a gamepad); shown as `data-hold="ready"`;
 * - **postRun** (issue #48, owner review R46, R59): after a drill, its result (`src/ui/postRun.ts`):
 *   outcome, score and its parts, the key events with their times, the coaching lines, and Retry
 *   (also R), Next drill (also N; hidden after the last drill), Replay (also P) and Drill list
 *   (also Esc). The primary action (`postRunPrimary`: Retry after a failed run, Next drill after a
 *   completed one, Drill list after the last drill) is highlighted and focused, so Enter presses
 *   it. Leaving it for the drill list
 *   shows the end-of-session message there, with its official links. It replaces the drill-end
 *   notice, which stays only while the result is computed or if it cannot be (W10); free drive
 *   never gets it (no score; its resets keep their notice);
 * - **replay** (issue #49, owner review R47): from the post-run screen, the drill's run played back
 *   on the road from its recorded snapshots (`src/ui/replayViewer.ts`, W6), with the telemetry
 *   strip; Esc or "Back to the results" returns to the post-run screen;
 * - **pause** (Esc, or the tab hidden while driving): resume, retry (restart in free drive; also R),
 *   the drill list (drills only), settings, home;
 * - **about**: the disclaimer (spec 13; issue #32, owner review R35), shown first on a first launch
 *   until acknowledged, then reachable from home's "About and safety".
 *
 * A gamepad works the same actions (owner review R59; `src/input/padButtons.ts`): A presses the
 * focused button or starts a run in its ready hold, B goes back as Esc does, X retries as R does,
 * Start pauses and resumes, and the D-pad moves the focus through a menu's buttons.
 *
 * Settings also hold "clear my data" (spec 13), which empties `localStorage` and IndexedDB through
 * `AppStorage.clearMyData`. On a phone or tablet (`src/ui/device.ts`) the shell starts with the
 * desktop-only notice instead (`data-screen="desktopOnly"`), and boots only if the person goes on.
 *
 * The screen shows on `#app` as `data-screen`, the start-up state as `data-boot` (`loading`,
 * `ready`), the camera as `data-camera`, and free drive's resets to a safe point as `data-resets`
 * (a count) and `data-reset-reason`, and a drill's part as `data-drill-part` and its score, once
 * it is over, as `data-drill-score` (0 to 100, rounded) and `data-drill-outcome`, for the
 * Playwright tests (tests/e2e/app.spec.ts, tests/e2e/highway.spec.ts, tests/e2e/drills.spec.ts).
 */

import { browserIsTouchOnly } from '../ui/device';
import { createAppStorage, defaultSettings, type AppStorage, type Settings } from '../ui/storage';
import { DEFAULT_BINDINGS, cloneBindings } from '../input/bindings';
import {
  buildAbout,
  buildControls,
  buildDesktopOnly,
  buildDrills,
  buildFreeDrive,
  buildHome,
  buildPause,
  buildSettings,
  el,
  type MenuId,
} from '../ui/menus';
import { buildEndOfSession, buildPostRun, postRunPrimary, postRunView } from '../ui/postRun';
import { PAD_BUTTON, PadButtonEdges } from '../input/padButtons';
import { browserGetGamepads } from '../input/gamepad';
import { ReplayViewer, type ReplaySource } from '../ui/replayViewer';
import { STRINGS } from '../ui/strings';
import { drillInfo } from '../ui/drillGuide';
import type { SpeedUnit } from '../ui/units';
import { DRILLS, type DrillEntry, type DrillRegistry } from '../scenarios/drills';
import type { DrillResult } from '../coach/drillResult';
import { replaySource } from './replay';
import { drillSlots, nextDrill } from './drills';
import { FREE_DRIVE_CHOICES, freeDriveChoice, type FreeDriveChoiceId } from './freeDrive';
import { DriveSession, NoWebglError } from './session';

export type Screen = MenuId | 'driving' | 'ended' | 'replay' | 'error' | 'no-webgl' | 'desktopOnly';

/** Screens shown over the road with the HUD. */
const ON_ROAD: ReadonlySet<Screen> = new Set<Screen>(['driving', 'ended']);
/** Screens that show the road with no menu over it. */
const NO_MENU: ReadonlySet<Screen> = new Set<Screen>([...ON_ROAD, 'replay']);

/** What a menu focuses when it opens: its first enabled button, unless listed here. */
const FIRST_BUTTON = 'button:not([disabled])';
const FIRST_CONTROL: Partial<Record<MenuId, string>> = {
  // The checked quality preset (the first field), not Back at the bottom.
  settings: 'input[type="radio"]:checked, input:not([type="radio"]), select',
  controls: 'input',
  // The first drill's Start, not Back pinned at the top or a "What to do" summary, so the first
  // gamepad A or Enter starts a drill.
  drills: '.drill-start:not([disabled])',
};

export interface AppOptions {
  storage?: AppStorage;
  drills?: DrillRegistry;
  /** Whether to show the desktop-only notice first; by default, on touch-only devices. */
  touchOnly?: boolean;
}

export function startApp(host: HTMLElement, options: AppOptions = {}): void {
  if (!(options.touchOnly ?? browserIsTouchOnly())) {
    startShell(host, options);
    return;
  }
  // Phones and tablets: the notice only, without the 3D view or the worker, unless the person
  // goes on (a tablet with a keyboard or a gamepad).
  document.body.classList.add('scene-mode');
  const layer = el('div', 'menu-layer');
  const notice = buildDesktopOnly();
  layer.append(notice.root);
  host.replaceChildren(layer);
  host.dataset['screen'] = 'desktopOnly';
  notice.continueAnyway.addEventListener('click', () => startShell(host, options));
  notice.continueAnyway.focus();
}

function startShell(host: HTMLElement, options: AppOptions): void {
  const storage = options.storage ?? createAppStorage();
  const drills = options.drills ?? DRILLS;
  let settings: Settings = storage.loadSettings();
  document.body.classList.add('scene-mode');

  // Menus.
  const layer = el('div', 'menu-layer');
  const home = buildHome();
  const drillRows = drillSlots(drills).map((s) => ({
    number: s.number,
    id: s.id,
    title: s.title,
    available: s.drill !== undefined,
  }));
  const drillScreen = buildDrills(drillRows);
  // What each drill asks and how it scores, in the settings' speed unit (issue #163).
  const showDrillInfo = (unit: SpeedUnit): void => {
    for (const slot of drillSlots(drills)) {
      const info = slot.drill ? drillInfo(slot.drill, unit) : null;
      if (info !== null) drillScreen.setInfo(slot.id, info);
    }
  };
  showDrillInfo(settings.speedUnit);
  const freeDrive = buildFreeDrive(
    FREE_DRIVE_CHOICES.map((c) => c.id),
    Object.fromEntries(FREE_DRIVE_CHOICES.map((c) => [c.id, c.label])) as Record<
      FreeDriveChoiceId,
      string
    >,
  );
  const pause = buildPause();
  const postRun = buildPostRun();
  const replayViewer = new ReplayViewer();
  replayViewer.setSpeedUnit(settings.speedUnit);
  const endOfSession = buildEndOfSession();
  endOfSession.hidden = true;
  drillScreen.back.before(endOfSession);
  const about = buildAbout();
  const settingsScreen = buildSettings({
    quality: (quality) => updateSettings({ ...settings, quality }),
    fieldOfView: (camera, deg) =>
      updateSettings({
        ...settings,
        fieldOfViewDeg: { ...settings.fieldOfViewDeg, [camera]: deg },
      }),
    speedUnit: (speedUnit) => updateSettings({ ...settings, speedUnit }),
    sound: (change) => updateSettings({ ...settings, ...change }),
    clearData: clearMyData,
  });
  const controlsScreen = buildControls({
    bindings: (bindings) => updateSettings({ ...settings, bindings }),
    mouseSteering: (mouseSteering) => updateSettings({ ...settings, mouseSteering }),
    reset: () =>
      updateSettings({
        ...settings,
        bindings: cloneBindings(DEFAULT_BINDINGS),
        mouseSteering: false,
      }),
  });
  freeDrive.setKeys(settings.bindings, settings.mouseSteering);
  const menus: Record<MenuId, HTMLElement> = {
    home: home.root,
    drills: drillScreen.root,
    freeDrive: freeDrive.root,
    settings: settingsScreen.root,
    controls: controlsScreen.root,
    pause: pause.root,
    about: about.root,
    postRun: postRun.root,
  };
  layer.append(...Object.values(menus));
  if (storage.status().settingsAndScores === 'session')
    settingsScreen.setNote(STRINGS.settings.sessionOnly);

  // The driving session (3D view, worker, input, loop).
  let session: DriveSession | null = null;
  let screenValue: Screen = 'home';
  /** Where the settings screen goes back to (home or pause). */
  let settingsReturn: MenuId = 'home';
  let ready = false;
  /** Free drive's resets to a safe point so far (`data-resets`). */
  let resets = 0;
  /** The drill being driven, or null (free drive). */
  let drill: DrillEntry | null = null;
  /** The result of the drill just over, while the post-run screen may show it. */
  let result: DrillResult | null = null;

  const startButtons = (): HTMLButtonElement[] => [freeDrive.start, ...drillScreen.starts.values()];

  const show = (next: Screen): void => {
    screenValue = next;
    host.dataset['screen'] = next;
    for (const [id, root] of Object.entries(menus)) root.hidden = id !== next;
    // Error and no-WebGL show their text on the home screen.
    if (next === 'error' || next === 'no-webgl') home.root.hidden = false;
    layer.hidden = NO_MENU.has(next);
    replayViewer.root.hidden = next !== 'replay';
    session?.setOnRoad(ON_ROAD.has(next));
    if (session) host.dataset['camera'] = session.cameraMode;
    const menu = menus[next as MenuId] as HTMLElement | undefined;
    if (menu) {
      // Focus the first control (settings) or the first enabled button, so the menus work from
      // the keyboard.
      menu.querySelector<HTMLElement>(FIRST_CONTROL[next as MenuId] ?? FIRST_BUTTON)?.focus();
    } else if (document.activeElement instanceof HTMLElement) {
      // Leave the focus on the page, not on a hidden button.
      document.activeElement.blur();
    }
  };

  const setBoot = (step: keyof typeof STRINGS.boot.steps, value: number): void => {
    home.progress.value = value;
    home.status.textContent = STRINGS.boot.steps[step];
  };

  const fail = (text: string, screen: 'error' | 'no-webgl'): void => {
    home.progress.hidden = true;
    home.status.textContent = text;
    for (const b of [...startButtons(), home.drills, home.freeDrive]) b.disabled = true;
    session?.pause();
    show(screen);
  };

  function updateSettings(next: Settings): void {
    settings = next;
    session?.applySettings(settings);
    replayViewer.setSpeedUnit(settings.speedUnit);
    showDrillInfo(settings.speedUnit);
    freeDrive.setKeys(settings.bindings, settings.mouseSteering);
    const saved = storage.saveSettings(settings);
    if (!saved.ok && saved.reason !== 'unavailable')
      settingsScreen.setNote(STRINGS.settings.saveFailed);
  }

  // Navigation.
  home.drills.addEventListener('click', () => show('drills'));
  home.freeDrive.addEventListener('click', () => show('freeDrive'));
  home.settings.addEventListener('click', () => openSettings('home'));
  drillScreen.back.addEventListener('click', () => show('home'));
  freeDrive.back.addEventListener('click', () => show('home'));
  settingsScreen.back.addEventListener('click', () => show(settingsReturn));
  settingsScreen.controls.addEventListener('click', () => {
    controlsScreen.show(settings);
    show('controls');
  });
  controlsScreen.back.addEventListener('click', backToSettings);

  /** From the controls screen back to settings, with the focus on its Controls button. */
  function backToSettings(): void {
    settingsScreen.show(settings);
    show('settings');
    settingsScreen.controls.focus();
  }

  /** Opens the disclaimer; on first launch it stays until acknowledged. */
  function openAbout(): void {
    about.setFirstLaunch(!settings.disclaimerAcknowledged);
    show('about');
  }
  about.close.addEventListener('click', () => {
    if (!settings.disclaimerAcknowledged)
      updateSettings({ ...settings, disclaimerAcknowledged: true });
    show('home');
  });
  home.about.addEventListener('click', openAbout);

  /**
   * "Clear my data": empties both stores, then runs on the defaults for the rest of the visit
   * without writing them back, so nothing is stored again until the person changes a setting.
   */
  async function clearMyData(): Promise<void> {
    const result = await storage.clearMyData();
    settings = defaultSettings();
    session?.applySettings(settings);
    freeDrive.setKeys(settings.bindings, settings.mouseSteering);
    settingsScreen.show(settings);
    settingsScreen.setNote(
      storage.status().settingsAndScores === 'session' ? STRINGS.settings.sessionOnly : null,
    );
    settingsScreen.setDataNote(
      result.ok
        ? STRINGS.myData.cleared
        : result.reason === 'blocked'
          ? STRINGS.myData.blocked
          : STRINGS.myData.failed,
    );
  }

  function openSettings(from: MenuId): void {
    settingsReturn = from;
    settingsScreen.show(settings);
    show('settings');
  }

  /**
   * The last drill run's outcome and score on `#app` (`data-run-outcome`, `data-run-score`), for
   * the Playwright tests (the post-run screen shows them to the driver).
   */
  const clearRunReport = (): void => {
    delete host.dataset['runOutcome'];
    delete host.dataset['runScore'];
  };

  // Driving.
  freeDrive.start.addEventListener('click', () => {
    if (!session || !ready) return;
    drill = null;
    result = null;
    session.drive(freeDriveChoice(freeDrive.surface()).scenario());
    show('driving');
  });
  /** Loads `entry` and shows it in its ready hold (it starts on the start key). */
  const startDrill = (entry: DrillEntry): void => {
    if (!session || !ready) return;
    clearRunReport();
    drill = entry;
    result = null;
    session.driveDrill(entry);
    show('driving');
  };
  for (const [id, start] of drillScreen.starts) {
    start.addEventListener('click', () => {
      const entry = drills.get(id);
      if (entry) startDrill(entry);
    });
  }

  /** Shows the post-run screen of the drill just over, its primary action focused (R59). */
  const showPostRun = (): void => {
    if (drill === null || result === null) return;
    const next = nextDrill(drill.id, drills);
    postRun.setReplayAvailable(replayFor(drill, result) !== null);
    postRun.setNavigation(
      next === null ? null : STRINGS.drills.planned[next.titleKey],
      postRunPrimary(result.outcome, next !== null),
    );
    postRun.show(
      postRunView({
        drillTitle: STRINGS.drills.planned[drill.titleKey],
        partIds: drill.parts.map((p) => p.id),
        result,
        speedUnit: settings.speedUnit,
      }),
    );
    show('postRun');
    postRun.primaryButton().focus();
  };
  /** The drill list, with the focus on the drill just driven (or the first button). */
  const showDrills = (): void => {
    show('drills');
    if (drill !== null) drillScreen.starts.get(drill.id)?.focus();
  };
  /** From the post-run screen to the drill list, with the end-of-session message. */
  const leavePostRun = (): void => {
    // The run is over, so this changes nothing on the car: it keeps the session's clock stopped
    // while the driver is in the menus, as every other way into a menu does.
    session?.pause();
    endOfSession.hidden = false;
    showDrills();
  };
  /** From the post-run screen to the next drill in the list, in its ready hold. */
  const goNextDrill = (): void => {
    const next = drill === null ? null : nextDrill(drill.id, drills);
    if (next !== null) startDrill(next);
  };
  postRun.retry.addEventListener('click', () => restart());
  postRun.next.addEventListener('click', goNextDrill);
  postRun.drillList.addEventListener('click', leavePostRun);

  /** The replay of the drill just over, or null when its parts left no replay (#49). */
  function replayFor(entry: DrillEntry, over: DrillResult): ReplaySource | null {
    if (!session) return null;
    return replaySource(entry, over, session.drillReplays, STRINGS.drills.planned[entry.titleKey]);
  }
  /** From the post-run screen to the replay of the run (#49, R47). */
  const openReplay = (): void => {
    if (!session || drill === null || result === null) return;
    const source = replayFor(drill, result);
    if (source === null) return;
    // In the page only while it shows, so its texts never mix with the menus'.
    if (!replayViewer.root.isConnected) layer.after(replayViewer.root);
    show('replay');
    replayViewer.open(source);
    session.startReplay(replayViewer);
  };
  /** From the replay back to the post-run screen, its Replay button focused. */
  const closeReplay = (): void => {
    replayViewer.close();
    replayViewer.root.remove();
    session?.stopReplay();
    showPostRun();
    postRun.replay.focus();
  };
  postRun.replay.addEventListener('click', openReplay);
  replayViewer.onExit = closeReplay;

  const openPause = (): void => {
    session?.pause();
    pause.setDrill(drill !== null);
    show('pause');
  };
  const resume = (): void => {
    if (!session) return;
    session.resume();
    if (session.runEnded && result !== null) showPostRun();
    else show(session.runEnded ? 'ended' : 'driving');
  };
  const restart = (): void => {
    clearRunReport();
    result = null;
    session?.restart();
    show('driving');
  };
  pause.resume.addEventListener('click', resume);
  pause.restart.addEventListener('click', restart);
  pause.drillList.addEventListener('click', () => {
    session?.pause();
    showDrills();
  });
  pause.settings.addEventListener('click', () => openSettings('pause'));
  pause.menu.addEventListener('click', () => {
    session?.pause();
    show('home');
  });

  /**
   * The app's keys, by `KeyboardEvent.code`, on the screen showing; the gamepad's buttons come here
   * as the keys they stand for. Returns whether the key did something.
   */
  const command = (code: string, s: Screen): boolean => {
    if (ON_ROAD.has(s)) {
      if (code === 'Space') return session?.startHeld() ?? false;
      if (code === 'KeyR') restart();
      else if (code === 'KeyC') {
        session?.cycleCamera();
        if (session) host.dataset['camera'] = session.cameraMode;
      } else if (code === 'Escape') openPause();
      else return false;
      return true;
    }
    if (s === 'postRun') {
      if (code === 'KeyR') restart();
      else if (code === 'KeyN' && !postRun.next.hidden) goNextDrill();
      else if (code === 'KeyP' && !postRun.replay.disabled) openReplay();
      else if (code === 'Escape') leavePostRun();
      // Enter with no button focused (after a click on the page) presses the primary action.
      else if (code === 'Enter' && !(document.activeElement instanceof HTMLButtonElement))
        postRun.primaryButton().click();
      else return false;
      return true;
    }
    if (s === 'pause' && code === 'KeyR') {
      restart();
      return true;
    }
    if (code !== 'Escape') return false;
    if (s === 'pause') resume();
    else if (s === 'settings') show(settingsReturn);
    // A key button waiting for a key takes Esc itself (cancel), before this listener.
    else if (s === 'controls' && !controlsScreen.capturing()) backToSettings();
    else if (s === 'drills' || s === 'freeDrive') show('home');
    // The first-launch disclaimer stays until "I understand".
    else if (s === 'about' && settings.disclaimerAcknowledged) show('home');
    else return false;
    return true;
  };

  window.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const s = screenValue;
    // Key repeat only steps the replay (a held arrow); every other key acts once.
    if (event.repeat && s !== 'replay') return;
    const handled = s === 'replay' ? replayViewer.handleKey(event) : command(event.code, s);
    if (handled) event.preventDefault();
  });

  /**
   * The gamepad's buttons (owner review R59): polled every animation frame, each press acts once.
   * A presses the focused button (or starts a run in its ready hold), B goes back as Esc does, X
   * retries as R does, Start pauses and resumes, the D-pad moves the focus through a menu.
   */
  const pad = new PadButtonEdges(browserGetGamepads());
  const padPress = (button: number): void => {
    const s = screenValue;
    if (s === 'replay') {
      if (button === PAD_BUTTON.b)
        replayViewer.handleKey(new KeyboardEvent('keydown', { code: 'Escape' }));
      else if (button === PAD_BUTTON.a)
        replayViewer.handleKey(new KeyboardEvent('keydown', { code: 'Space' }));
      return;
    }
    if (button === PAD_BUTTON.start) {
      if (ON_ROAD.has(s) || s === 'pause') command('Escape', s);
      return;
    }
    if (button === PAD_BUTTON.x) {
      command('KeyR', s);
      return;
    }
    if (ON_ROAD.has(s)) {
      if (button === PAD_BUTTON.a) command('Space', s);
      return;
    }
    if (button === PAD_BUTTON.b) command('Escape', s);
    else if (button === PAD_BUTTON.a) {
      const focused = document.activeElement;
      const menu = menus[s as MenuId] as HTMLElement | undefined;
      if (menu && focused instanceof HTMLElement && menu.contains(focused)) focused.click();
    } else if (button === PAD_BUTTON.up || button === PAD_BUTTON.down) {
      moveFocus(s, button === PAD_BUTTON.down ? 1 : -1);
    }
  };
  /** Moves the focus to the next (1) or previous (-1) control of the menu showing. */
  const moveFocus = (s: Screen, step: 1 | -1): void => {
    const menu = menus[s as MenuId] as HTMLElement | undefined;
    if (!menu) return;
    const controls = [
      ...menu.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), summary, a[href]',
      ),
    ].filter((c) => c.offsetParent !== null);
    if (controls.length === 0) return;
    const at = controls.indexOf(document.activeElement as HTMLElement);
    const next = at < 0 ? 0 : (at + step + controls.length) % controls.length;
    controls[next]?.focus();
  };
  const pollPad = (): void => {
    if (document.visibilityState === 'visible') for (const b of pad.poll()) padPress(b);
    requestAnimationFrame(pollPad);
  };
  requestAnimationFrame(pollPad);

  // A hidden tab pauses the drive (the keyboard adapter already releases the keys).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && screenValue === 'driving') openPause();
  });

  // Boot: the 3D view, then the physics worker.
  host.replaceChildren();
  setBoot('view', 0);
  try {
    session = new DriveSession(
      {
        onRunEnd: () => show('ended'),
        onRunReport: (report) => {
          host.dataset['runOutcome'] = report.result.outcome;
          host.dataset['runScore'] = report.score.total.toFixed(1);
        },
        onReset: (reason) => {
          resets += 1;
          host.dataset['resets'] = String(resets);
          host.dataset['resetReason'] = reason;
        },
        onError: (reason) => fail(STRINGS.common.errors[reason], 'error'),
        onDrillPart: (partId) => {
          host.dataset['drillPart'] = partId;
          delete host.dataset['drillScore'];
          delete host.dataset['drillOutcome'];
        },
        onHold: (holding) => {
          if (holding) host.dataset['hold'] = 'ready';
          else delete host.dataset['hold'];
        },
        onDrillResult: (drillResult) => {
          host.dataset['drillScore'] = String(Math.round(drillResult.total));
          host.dataset['drillOutcome'] = drillResult.outcome;
          result = drillResult;
          // Over the road at the run's end; behind the pause menu it waits for Resume.
          if (screenValue === 'ended') showPostRun();
        },
      },
      settings,
    );
  } catch (error) {
    if (!(error instanceof NoWebglError)) throw error;
    host.append(layer);
    fail(STRINGS.common.noWebgl, 'no-webgl');
    return;
  }
  session.view.append(layer);
  host.append(session.view);
  session.attach();
  host.dataset['boot'] = 'loading';
  if (settings.disclaimerAcknowledged) show('home');
  else openAbout();
  setBoot('physics', 1 / 3);
  void session.boot().then(() => {
    if (screenValue === 'error') return;
    ready = true;
    host.dataset['boot'] = 'ready';
    setBoot('ready', 1);
    freeDrive.start.textContent = STRINGS.freeDrive.start;
    for (const b of startButtons()) b.disabled = false;
  });
}
