/**
 * Every user-facing string of the app (W10; docs/spec.md, section 8.5), in English, so a French
 * version can be added later without touching the UI code. The UI modules (`src/ui/`, `src/app/`)
 * write no literal text into the page: `src/ui/strings.test.ts` fails on a literal in a DOM write
 * outside this file.
 *
 * Text that depends on a value is a function. Coaching messages (`STRINGS.coach`) cite their source
 * in a comment next to the string (spec 8.5), and `COACH_MESSAGE_SOURCES` (src/coach/sources.ts)
 * holds the same citations as data, checked by `src/coach/sources.test.ts`.
 *
 * Pure data, no DOM: safe to import from any module.
 */

import type { ScoreComponentId } from '../coach/score';
import type { KeyboardAction } from '../input/bindings';
import type { CameraMode } from '../render/cameras';
import type { QualityPresetId } from '../render/quality';
import type { TechniqueCheckId } from '../scenarios/types';
import type { SpeedUnit } from './units';

/** Why the app stopped: a key of `STRINGS.common.errors`. */
export type ErrorReason = keyof typeof STRINGS.common.errors;

/** Key of a planned drill's title (`STRINGS.drills.planned`). */
export type DrillTitleKey = keyof typeof STRINGS.drills.planned;

/** Surfaces offered in free drive, by surface id. */
type FreeDriveSurfaceLabels = Readonly<Record<'packedSnow' | 'dryAsphalt', string>>;

/** The four tires, as the HUD's grip meter names them. */
const WHEEL_NAMES = {
  FL: 'Front left',
  FR: 'Front right',
  RL: 'Rear left',
  RR: 'Rear right',
} as const;

/** Names of keys whose `KeyboardEvent.code` does not read well as it is (US layout positions). */
const KEY_NAMES: Readonly<Record<string, string>> = {
  ArrowUp: 'Up arrow',
  ArrowDown: 'Down arrow',
  ArrowLeft: 'Left arrow',
  ArrowRight: 'Right arrow',
  ShiftLeft: 'Left Shift',
  ShiftRight: 'Right Shift',
  CapsLock: 'Caps Lock',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  NumpadEnter: 'Numpad Enter',
};

/** A key's name for the screen, from its `KeyboardEvent.code` (`KeyW` reads "W"). */
function keyName(code: string): string {
  const named = KEY_NAMES[code];
  if (named !== undefined) return named;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1] as string;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1] as string;
  const numpad = /^Numpad(.+)$/.exec(code);
  if (numpad) return `Numpad ${numpad[1] as string}`;
  return code;
}

export const STRINGS = {
  appName: 'Winter Driving',

  common: {
    back: 'Back',
    loading: 'Loading...',
    /**
     * Why the app stopped, by reason (`ErrorReason`). The technical detail goes to the browser
     * console only, never on the page (W10).
     */
    errors: {
      workerCrashed: 'The physics engine stopped unexpectedly. Reload the page to try again.',
      workerMessage:
        'The physics engine sent a message the app did not expect. Reload the page to try again.',
      workerError: 'The physics engine reported an error. Reload the page to try again.',
    },
    noWebgl:
      'This browser could not start WebGL, which the simulator needs. Try another browser, or turn on hardware acceleration.',
  },

  boot: {
    /** Steps of the start-up, in order, shown with a progress bar on the home screen. */
    steps: {
      view: 'Preparing the 3D view',
      physics: 'Loading the physics engine',
      ready: 'Ready to drive',
    },
    progressLabel: 'Start-up progress',
  },

  home: {
    unvalidated:
      'Unvalidated preview. The handling is not calibrated yet; this is a progress check, not practice.',
    disclaimer:
      'This is a practice aid, not driving instruction or certification. A screen cannot reproduce the feel of a real slide: take a skid-control course.',
    drills: 'Drills',
    freeDrive: 'Free drive',
    settings: 'Settings',
    about: 'About and safety',
    notYet:
      'Not in yet: coaching messages, replays, scores and reverse. A gamepad works if one is connected (left stick, triggers).',
  },

  drills: {
    title: 'Drills',
    intro:
      'Short exercises on a training area. Each one sets the speed, surface and road; the car does the rest.',
    /** The drills of the MVP (concept, drills 1 to 7), in order. */
    planned: {
      feelTheGrip: 'Feel the grip',
      absStop: 'ABS emergency stop',
      absOff: 'Braking without ABS',
      hillStart: 'Gentle start on a hill',
      understeer: 'Too fast into a curve (understeer)',
      liftOff: 'Lift-off in a curve (oversteer)',
      overcorrection: 'Overcorrection',
    },
    number: (n: number): string => `Drill ${n}`,
    start: (title: string): string => `Start: ${title}`,
  },

  freeDrive: {
    title: 'Free drive',
    intro:
      "Drive as you like: a closed loop of about 1.4 km with two hairpins, a mountain highway of about 9 km on packed snow, or the drills' training area.",
    surface: 'Road',
    /** The practice loop on each surface. */
    surfaces: {
      packedSnow: 'Loop on packed snow',
      dryAsphalt: 'Loop on a dry road',
    } satisfies FreeDriveSurfaceLabels,
    /** The other roads of free drive (src/app/freeDrive.ts). */
    roads: {
      mountainHighway: 'Mountain highway',
      trainingArea:
        "Training area: the drills' pad, lane, curves and hill (packed snow, a dry strip on the pad)",
    },
    start: 'Start',
    aids: 'ABS, traction control and stability control are on (lights on the HUD).',
  },

  controls: {
    title: 'Keys',
    /** What each driving action does, in the key list (the keys come from the bindings). */
    actions: {
      throttle: 'accelerate',
      brake: 'brake',
      steerLeft: 'steer left',
      steerRight: 'steer right',
      halfPedal: 'half throttle or half brake (held)',
    } satisfies Readonly<Record<KeyboardAction, string>>,
    /** One action's keys, as the key list shows them. */
    keys: (names: readonly string[]): string => names.join(' or '),
    mouse: 'Mouse, left and right of the mark',
    mouseAction: 'steer (mouse steering is on)',
    /** The app's own keys (src/app/app.ts), fixed. */
    fixed: [
      ['R', 'restart'],
      ['C', 'change camera (chase, top-down, driver)'],
      ['Esc', 'pause'],
    ] as const satisfies readonly (readonly [string, string])[],
    changeHint: 'Change the keys in Settings, Controls.',
  },

  /** The controls screen (issue #27, owner review R37): mouse steering and key bindings. */
  bindings: {
    open: 'Controls',
    title: 'Controls',
    mouseTitle: 'Mouse steering',
    mouseToggle: 'Steer with the mouse',
    mouseHelp:
      'Move the mouse left or right of the mark at the bottom of the screen: the further from it, the more the wheel turns, up to full lock near the edge. The pedals stay on their keys. A steering key or the gamepad takes the steering back.',
    keysTitle: 'Keys',
    keysHelp:
      'Select a key, then press the new one. A key already used by another action swaps places with it.',
    actions: {
      throttle: 'Accelerate',
      brake: 'Brake',
      steerLeft: 'Steer left',
      steerRight: 'Steer right',
      halfPedal: 'Half pedal (held)',
    } satisfies Readonly<Record<KeyboardAction, string>>,
    keyName,
    none: 'None',
    /** The accessible name of a key button. */
    slotLabel: (action: string, n: number, key: string): string =>
      `${action}, key ${n}: ${key}. Select to change.`,
    pressKey: 'Press a key... (Esc to cancel)',
    pressKeyLabel: (action: string, n: number): string =>
      `${action}, key ${n}: press the new key, or Esc to cancel.`,
    reserved: (key: string): string =>
      `${key} cannot drive: it is one of the app's own keys, a menu key (Tab, Enter, Space) or a modifier.`,
    invalid: 'That key cannot be used. Try another one.',
    onlyKey: (key: string, action: string): string =>
      `${key} is the only key for ${action}. Give ${action} another key first.`,
    /** `other`: the key `action` got in place of `key`, or null when it only lost `key`. */
    moved: (key: string, action: string, other: string | null): string =>
      other === null
        ? `${key} moved here from ${action}.`
        : `${key} moved here from ${action}, which now uses ${other}.`,
    saved: (key: string, action: string): string => `${action} now uses ${key}.`,
    reset: 'Reset to defaults',
    resetDone: 'The default keys are back, and mouse steering is off.',
    gamepad:
      'Gamepad: left stick steers, right trigger accelerates, left trigger brakes. Gamepad controls cannot be changed yet.',
  },

  settings: {
    title: 'Settings',
    quality: 'Graphics quality',
    qualityHelp:
      'Changes shadows, draw distance and sharpness only, never the handling. Lower it if the picture stutters.',
    qualities: {
      low: 'Low',
      medium: 'Medium',
      high: 'High',
    } satisfies Readonly<Record<QualityPresetId, string>>,
    fieldOfView: 'Field of view',
    fieldOfViewFor: (camera: string, deg: number): string => `${camera} camera: ${deg}°`,
    units: 'Speed unit',
    unitNames: {
      kmh: 'km/h',
      mph: 'mph',
    } satisfies Readonly<Record<SpeedUnit, string>>,
    sessionOnly:
      'This browser does not keep data for this site: your settings last until you close the page.',
    saveFailed: 'Your settings could not be saved; they last until you close the page.',
  },

  /**
   * Sound and rumble settings (spec 9; issue #34, owner review R36): a section of the settings
   * screen.
   */
  sound: {
    title: 'Sound and rumble',
    help: 'Tire scrub, ABS chatter and the engine note follow what the car does. Sound starts when you start driving.',
    mute: 'Mute sound',
    volume: (pct: number): string => `Volume: ${pct}%`,
    rumble: 'Gamepad rumble',
    rumbleHelp:
      'The gamepad rumbles while the ABS works and when a driven wheel spins, if your browser and gamepad support it.',
  },

  /**
   * The disclaimer (spec 1 and 13, Product Rule 6; issue #32, owner review R35): shown on first
   * launch, then from the home screen's "About and safety". Links go to official pages only, as
   * plain links (W9: the app itself requests nothing from another origin).
   */
  about: {
    title: 'About this simulator',
    paragraphs: [
      'Winter Driving is a free practice aid. It is not driving instruction, and it is not a test or a certification of any kind.',
      'A screen and a keyboard cannot reproduce the feel of a real car sliding on snow. Use the simulator to rehearse what to look for and what to do with your hands and feet, then learn it for real with a qualified instructor.',
      'Before a winter trip, check the road conditions and get your car ready for winter.',
    ],
    linksTitle: 'Where to learn more',
    /** Official pages only (each checked when added: docs/owner-review.md, R35). */
    links: [
      {
        label: 'ICBC: winter driving',
        href: 'https://www.icbc.com/road-safety/safety-and-road-conditions/winter-driving',
        note: 'How to prepare yourself and your car, from the Insurance Corporation of British Columbia.',
      },
      {
        label: 'DriveBC',
        href: 'https://www.drivebc.ca/',
        note: 'Road conditions, closures and highway cameras across British Columbia.',
      },
      {
        label: 'ICBC: choosing your driving school',
        href: 'https://icbc.com/driver-licensing/driver-training/Choosing-your-driving-school',
        note: 'Find a licensed driving school, and ask it about a winter or skid-control course.',
      },
    ],
    newTab: '(opens in a new tab)',
    acknowledge: 'I understand',
  },

  /** Shown instead of the app on phones and tablets (spec 1, "Platforms"; owner review R35). */
  desktopOnly: {
    title: 'Desktop only, for now',
    text: 'Winter Driving needs a keyboard or a gamepad and a larger screen. It does not support phones and tablets yet: open it on a desktop or laptop computer.',
    continueAnyway: 'Continue anyway',
    continueHelp: 'Only if this device has a keyboard or a gamepad connected.',
  },

  /** Clearing what the app stored (spec 13, W9), in Settings. */
  myData: {
    title: 'Your data',
    help: 'Settings, best scores and replays stay in this browser only. Clearing them cannot be undone.',
    clear: 'Clear my data',
    confirm: 'This removes your settings, scores and replays from this browser. Clear them?',
    confirmYes: 'Yes, clear my data',
    confirmNo: 'Cancel',
    cleared: 'Your data was cleared. The disclaimer shows again on your next visit.',
    blocked:
      'Your data was cleared here. Replays are removed once the simulator is closed in your other tabs.',
    failed:
      "Your data could not be fully cleared. Try again, or clear this site's data in your browser settings.",
  },

  pause: {
    title: 'Paused',
    resume: 'Resume',
    /** Free drive: back to the road's start, at rest. */
    restart: 'Restart',
    /** A drill: the drill again from its first part (issue #165, owner review R59). */
    retry: 'Retry',
    drillList: 'Drill list',
    settings: 'Settings',
    menu: 'Home',
    /** The keys of the pause menu. */
    keys: (drill: boolean): string =>
      `Esc: resume. R: ${drill ? 'retry' : 'restart'}. Gamepad: Start or B resumes, A presses the highlighted button, X ${drill ? 'retries' : 'restarts'}.`,
  },

  drive: {
    canvasLabel: 'The car on the road',
    /** Tooltip of the mouse steering mark (src/app/session.ts). */
    mouseCentre: 'Mouse steering: the centre mark is straight ahead, the end marks full lock.',
    /** The `?perf` frame-cost readout before a run goes on the road (developer-facing, #53). */
    perfWaiting: 'Frame cost: measured while driving.',
    camera: (name: string): string => `${name} camera. C: change camera. R: restart. Esc: pause.`,
    recordingLimit: 'This drive reached the 10 minute recording limit. Press R to drive again.',
    /**
     * A drill run reached its end (src/app/session.ts): shown while its result is computed, then
     * replaced by the post-run screen (src/ui/postRun.ts), or alone if no result can be built.
     */
    drillEnded: 'The run is over. Press R to try again.',
    /**
     * Shown while free drive puts the car back on the road (src/app/session.ts), by why the run
     * ended. Plain statements of what happens, not coaching.
     */
    reset: {
      leftRoad: 'You left the road. The car goes back in its lane, a little behind.',
      collision: 'You hit something. The car goes back in its lane, a little behind.',
      endOfRoad: 'End of the road. The car goes back to the start.',
    },
  },

  /**
   * A drill run's notices in the app shell (src/app/session.ts; owner-review R38). Plain
   * statements of what happens, not coaching.
   */
  drillRun: {
    /** Shown while a drill of several parts moves on to its next part, by that part's id. */
    nextPart: {
      // Drill 1 (src/scenarios/drill1FeelTheGrip.ts): the same stop on packed snow.
      snow: 'Now the same stop on packed snow, from the same speed.',
    } as Readonly<Record<string, string>>,
    /** For a next part with no line of its own. */
    nextPartOther: 'Next part of the drill.',
    /**
     * The ready hold (issue #165, owner review R59): the car waits at its start pose, the clock
     * stopped, until the driver presses the start key. Under the part's brief in the bar.
     */
    pressToStart: 'Press Space (or A on a gamepad) to start.',
    /** A part's name in the end notice's stopping distances, by part id. */
    partName: {
      dry: 'dry',
      snow: 'packed snow',
    } as Readonly<Record<string, string>>,
    /**
     * The stopping distances of a drill's parts side by side, before the drill-end notice
     * (`drive.drillEnded`); drill 1: "Stopping distance: dry 12 m, packed snow 27 m."
     */
    stoppingDistances: (stops: readonly { name: string; metres: number }[]): string =>
      `Stopping distance: ${stops.map((s) => `${s.name} ${Math.round(s.metres)} m`).join(', ')}.`,
    /**
     * The sign of a stop mark (issue #167; src/render/stopMarks.ts): where an earlier part's car
     * stopped, drawn across a later part's lane ("Your dry stop", "9 m past the line"). The
     * distance is the car's nose from the lane's stop line, not the stopping distance.
     */
    stopMark: {
      label: (partName: string): string => `Your ${partName} stop`,
      detail: (pastLine: number): string => {
        const metres = Math.round(Math.abs(pastLine));
        if (metres === 0) return 'At the line';
        return pastLine > 0 ? `${metres} m past the line` : `${metres} m before the line`;
      },
    },
  },

  /**
   * What each drill asks and how it is scored, in the drill list and in the instruction bar at the
   * bottom of the view (src/ui/drillGuide.ts, src/ui/drillPrompts.ts; issue #163, owner-review
   * R58). Plain drill instructions and score labels, not coaching: the technique each drill
   * teaches comes from `coach.drills` below, where each line cites its source.
   */
  drillGuide: {
    /** The drill's goal, one sentence, by drill (keys of `drills.planned`). */
    goals: {
      feelTheGrip: 'Feel how much further the car needs to stop on packed snow than on a dry road.',
      absStop: 'Stop with ABS before the cones that close your lane, or steer around them.',
      absOff: 'Stop without ABS, keeping the wheels turning so the car still steers.',
      hillStart: 'Pull away up a snowy hill without spinning the wheels.',
      understeer: 'Get round a curve that you reach a little too fast.',
      liftOff: 'Catch the rear of the car when it slides in a curve.',
      overcorrection: 'Change lanes at speed, catch the slide, and do not let it swing back.',
    } as Readonly<Record<string, string>>,
    /** Where the drill's speed limit applies (the score's prevention zone), by drill. */
    zones: {
      feelTheGrip: 'before the stop line',
      absStop: 'before the painted line',
      absOff: 'before the painted line',
      hillStart: 'on the climb',
      understeer: 'before the curve',
      liftOff: 'before the brake cue',
      overcorrection: 'before the cones',
    } as Readonly<Record<string, string>>,
    /** Which part of a drill of several parts is running: "Part 1 of 2: dry road". */
    part: (n: number, total: number, name: string): string => `Part ${n} of ${total}: ${name}`,
    /** A part's name in the instruction bar and the score line, by part id. */
    partNames: {
      dry: 'dry road',
      snow: 'packed snow',
    } as Readonly<Record<string, string>>,
    /** The speed to keep up to the drill's action point. */
    keepSpeed: (speed: string): string => `Hold about ${speed}, no faster.`,
    /**
     * The same, in a drill whose speed is set high on purpose so the skid happens (drills 5 and 6):
     * said as the drill's set-up, so it does not read as advice against "slow down before
     * entering curves" (icbcLtds8 p. 123), which the drill's technique text keeps.
     */
    keepSpeedSetup: (speed: string): string => `For this drill, hold about ${speed}, no faster.`,
    /** The drills whose speed to hold is the set-up of the skid (`keepSpeedSetup`). */
    speedIsSetup: ['understeer', 'liftOff'] as readonly string[],
    /** An aid the drill switches off, said before the instructions. */
    aidOff: {
      abs: 'ABS is off in this drill.',
      tcs: 'Traction control is off in this drill.',
      esc: 'Stability control is off in this drill.',
    },
    /** The drill list: what opens a drill's steps, score line and technique. */
    moreTitle: 'What to do, and how it is scored',
    /** The drill list: heading of the drill's technique (the cited coaching brief). */
    techniqueTitle: 'The technique, from the official guides:',
    /** The last joins of a list: "a, b and c", "a, b or c". */
    and: 'and',
    or: 'or',
    /** The drill list: what the score rewards, from the drill's scoring (src/ui/drillGuide.ts). */
    score: {
      title: 'Score out of 100:',
      technique: (points: number, checks: string): string =>
        `Correct technique ${points}: ${checks}.`,
      /**
       * How a check is passed in a drill run with ABS on, after its name, by check id. Our
       * paraphrase of icbcLtds8 p. 116: "Press down hard on the brake pedal, and hold it down
       * until you come to a complete stop." "Do not pump the brakes." With ABS on, that keeps
       * the wheels from locking, which is what `progressiveBraking` measures (src/coach/score.ts).
       */
      withAbs: {
        progressiveBraking: 'with ABS on: press hard and hold, do not pump',
      } as Readonly<Record<string, string>>,
      /** A technique check that weighs more than the others. */
      weighted: (check: string, weight: number): string =>
        weight === 2 ? `${check} (counts twice)` : `${check} (counts ${weight} times)`,
      prevention: (points: number, speed: string, zone: string): string =>
        `Prevention (speed) ${points}: ${speed} or less ${zone}.`,
      skidControl: (points: number): string =>
        `Reaction time, smoothness and overcorrection ${points}: smooth steering and pedals, and any skid caught quickly without swinging the other way (with no skid, reaction time and overcorrection score in full).`,
      outcome: (points: number): string => `Outcome ${points}: finish the drill.`,
      /** The outcome with the drill's reference stopping distances, from where braking began. */
      outcomeStop: (points: number, stops: string): string =>
        `Outcome ${points}: finish the drill, and stop within ${stops}, measured from where you start braking.`,
      /** One reference stopping distance: "12 m (dry road)", "33 m from 50 km/h". */
      stopOnPart: (metres: number, part: string): string => `${Math.round(metres)} m (${part})`,
      stopFrom: (metres: number, speed: string): string => `${Math.round(metres)} m from ${speed}`,
      meanOfParts: 'Each part is scored, and the drill score is their mean.',
      /** The failed-run cap (owner-review R51), with the ways the drill's run can fail. */
      capped: (reasons: string, cap: number): string =>
        `A failed run (${reasons}) scores ${Math.round(cap)} at most.`,
      /** The ways a run fails, by end condition kind; `timeLimit` for the time limit. */
      failReasons: {
        collision: 'a hit',
        leftRoad: 'off the road',
        stopped: 'stopping before the end',
        crossedLine: 'not stopped before the clear line',
        timeLimit: 'out of time',
      } as Readonly<Record<string, string>>,
    },
  },

  /**
   * The post-run screen after a drill (src/ui/postRun.ts; issue #48, owner-review R46). Plain
   * statements of what happened, not coaching: the coaching lines it shows come from
   * `coach` below, where each cites its source.
   */
  postRun: {
    /** Heading: the drill's title. */
    title: (drill: string): string => `${drill}: results`,
    outcome: {
      completed: 'Completed.',
      /** A failed run, by why it ended (`RunEndReason`). */
      failed: {
        stopped: 'Not completed: the car stopped before the drill was done.',
        crossedLine: 'Not completed: the car crossed a line the drill does not allow.',
        leftRoad: 'Not completed: the car left the road.',
        collision: 'Not completed: the car hit an obstacle.',
        timeLimit: 'Not completed: the time ran out.',
        recordLimit: 'Not completed: the run reached the 10 minute recording limit.',
      },
      /** A drill of several parts that ended before its last part. */
      partsNotRun: (run: number, total: number): string =>
        `${run} of ${total} parts driven: a part not driven scores 0.`,
    },
    score: (points: number): string => `Score: ${Math.round(points)} / 100`,
    /** The score's table (spec 8.4). */
    scoreTitle: 'Score breakdown',
    scoreCaption: 'Points earned out of the points available for each part of the score.',
    /** Column heading of a drill of one part. */
    pointsColumn: 'Points',
    /** First column heading. */
    componentColumn: 'Measure',
    components: {
      technique: 'Correct technique',
      prevention: 'Prevention (speed)',
      reactionTime: 'Reaction time',
      smoothness: 'Smoothness',
      overcorrection: 'Overcorrection',
      outcome: 'Outcome',
    } satisfies Readonly<Record<ScoreComponentId, string>>,
    /** The technique checks under "Correct technique", by `TechniqueCheckId`. */
    checks: {
      // What the check measures (the share of braking with no wheel locked, src/coach/score.ts),
      // so it reads right with ABS on (drill 1: press hard and hold) and off (drill 3).
      progressiveBraking: 'No wheel locked while braking',
      gentleThrottle: 'Gentle on the accelerator',
      pressAndHoldWithAbs: 'Press and hold with ABS',
      noAbsPumping: 'No pumping with ABS',
      steerAroundObstacle: 'Steer around the obstacle',
      releaseLockedBrakesToSteer: 'Ease off locked brakes to steer',
      easeOffInSkid: 'Ease off in the skid',
      noAddedLockInUndersteer: 'No added steering in understeer',
      brakeReleasedInRearSkid: 'Brake released in a rear skid',
      steerTowardIntendedPath: 'Steer where you want to go',
      straightenAsCarRecovers: 'Straighten as the car recovers',
    } satisfies Readonly<Record<TechniqueCheckId, string>>,
    /** A component's or a part's points out of what it could earn. */
    points: (points: number, weight: number): string => `${points.toFixed(1)} / ${weight}`,
    /** A technique check's share earned. */
    checkShare: (share: number): string => `${Math.round(share * 100)} %`,
    /** The row of each part's total, in a drill of several parts. */
    partTotal: 'Part total',
    notRun: 'not driven',
    /** In a drill of several parts: how the drill's score comes from them. */
    meanOfParts: 'The drill score is the mean of its parts.',
    /** The total of a failed run is capped, in every drill (owner-review R51). */
    capped: (cap: number, uncapped: number): string =>
      `A failed run scores at most ${Math.round(cap)}: this run would have scored ${Math.round(uncapped)}.`,
    /**
     * The stops of a drill of several parts compared at the top of the screen, as bars drawn to
     * scale (issue #167; drill 1: dry road, then packed snow). The distances are the stopping
     * distances, from where braking began to the stop; the tick on each bar is the distance the
     * drill allows (the validation references, spec 11: V1 scaled to 50 km/h, V2).
     */
    compare: {
      title: 'Stopping distance, from where you started braking',
      label: {
        dry: 'Dry road',
        snow: 'Packed snow',
      } as Readonly<Record<string, string>>,
      /** The last stop against the first, in times the distance (one decimal). */
      ratio: (last: string, first: string, ratio: number): string => {
        const times = ratio.toFixed(1);
        if (times === '1.0')
          return `On ${last} the car needed about the same distance as on the ${first}.`;
        return ratio > 1
          ? `On ${last} the car needed ${times} times the distance it needed on the ${first}.`
          : `On ${last} the car needed ${times} times the distance it needed on the ${first}: less, this time.`;
      },
      /**
       * When the speeds at braking differ by more than `COMPARISON_SAME_SPEED_KMH` (owner-review
       * R60): the last stop brought to the first stop's speed (the square of the speeds), with the
       * two speeds, so the ratio compares the surfaces rather than how fast the driver arrived.
       */
      sameSpeedRatio: (
        last: string,
        first: string,
        ratio: number,
        firstSpeed: string,
        lastSpeed: string,
      ): string => {
        const times = ratio.toFixed(1);
        const speeds = `You braked at ${firstSpeed} on the ${first} and ${lastSpeed} on ${last}.`;
        const why = '(braking distance grows with the square of speed)';
        if (times === '1.0')
          return `${speeds} At the same speed, the car would need about the same distance on ${last} ${why}.`;
        return ratio > 1
          ? `${speeds} At the same speed, the car would need about ${times} times the distance on ${last} ${why}.`
          : `${speeds} At the same speed, the car would need about ${times} times the distance on ${last}, less this time ${why}.`;
      },
      /** Under a row's name: the speed where braking began ("from 44 km/h"). */
      fromSpeed: (speed: string): string => `from ${speed}`,
      /**
       * Under the panel: the distances and the sign on the snow lane count from different places
       * (owner-review R60), so one stop can show two numbers.
       */
      measuredFrom:
        'These distances count from where you started braking. The sign on the road counted from the stop line, so its number can differ.',
      /** What the tick on each bar is, with the distances. */
      references: (refs: readonly { name: string; metres: number }[]): string =>
        `The white tick on each bar is the distance this drill allows, from published brake tests: ${refs
          .map((r) => `${r.name} ${Math.round(r.metres)} m`)
          .join(', ')}.`,
      /** The accessible label of a bar. */
      bar: (name: string, metres: number, speed: string | null): string =>
        `${name}: ${Math.round(metres)} m${speed === null ? '' : `, braking from ${speed}`}`,
    },
    /** The stops of the drill, side by side. */
    stopsTitle: 'Stops',
    speedAtBraking: 'Speed at braking',
    stoppingDistance: 'Stopping distance',
    referenceDistance: 'Distance this drill allows',
    /** Column heading of the stops of a drill of one part. */
    thisRun: 'This run',
    speed: (value: number, unit: string): string => `${Math.round(value)} ${unit}`,
    metres: (value: number): string => `${Math.round(value)} m`,
    noStop: 'no stop',
    /** The coach events of the run (spec 8.2), with their times. */
    eventsTitle: 'What happened, and when',
    eventsPart: (part: string): string => `Part: ${part}`,
    /** Above the run's end, when the coach found no event and nothing was hit. */
    noEvents: 'No skid or other event.',
    time: (seconds: number): string => `${seconds.toFixed(1)} s`,
    moreEvents: (count: number): string => `and ${count} more`,
    events: {
      frontSkid: 'Front skid: the front tires slid and the car went straighter than steered.',
      rearSkid: 'Rear skid: the rear of the car slid out.',
      /**
       * A reaction to a skid (`ReactionEvent`), timed from the skid's onset: the first one, the
       * first correct one after a wrong one, or the first one after the slide grew again
       * (owner-review R44).
       */
      reaction: (
        which: 'first' | 'corrected' | 'again',
        after: number,
        what: string,
        correct: boolean,
      ): string => {
        const lead = {
          first: 'Your first reaction',
          corrected: 'Your first correct reaction',
          again: 'The slide grew again. Your next reaction',
        }[which];
        const verdict = correct ? "matches the drill's technique" : "not the drill's technique";
        return `${lead}, ${after.toFixed(1)} s after the skid began (${what}): ${verdict}.`;
      },
      recovered: (after: number): string =>
        `Back in control, ${after.toFixed(1)} s after the skid began.`,
      overcorrection: 'Skid the other way: an overcorrection.',
      pumping: 'Brake let off and pressed again during the ABS stop.',
      hit: 'The car hit an obstacle.',
      end: {
        completed: 'End of the run: completed.',
        failed: 'End of the run: not completed.',
      },
    },
    /** The input changes of a reaction, as a short list ("eased off the brake, steered left"). */
    inputs: {
      steerLeft: 'steered left',
      steerRight: 'steered right',
      brakeOn: 'braked',
      brakeOff: 'eased off the brake',
      throttleOn: 'accelerated',
      throttleOff: 'eased off the accelerator',
      none: 'no input change',
    },
    /** The coaching lines (from `coach`, each with its source). */
    coachingTitle: 'Coaching',
    tones: {
      info: 'What happened',
      fix: 'To work on',
      good: 'Well done',
    },
    /** A line's label with the parts it came from, in a drill of several parts. */
    toneParts: (tone: string, parts: readonly string[]): string => `${tone} (${parts.join(', ')})`,
    retry: 'Retry',
    replay: 'Replay',
    /** Shown next to the replay button when the run left no replay to show. */
    replaySoon: 'No replay was recorded for this run.',
    drillList: 'Drill list',
    /** The drill after this one in the list (issue #165, owner review R59). */
    next: 'Next drill',
    /** The Next drill button, with the next drill's name. */
    nextTitle: (drill: string): string => `Next drill: ${drill}`,
    /**
     * The keys of the post-run screen; Enter presses the focused button, which is the primary
     * action when the screen opens (`postRunPrimary`).
     */
    keys: (hasNext: boolean, hasReplay: boolean): string =>
      [
        'Enter: the highlighted button.',
        'R: retry.',
        ...(hasNext ? ['N: next drill.'] : []),
        ...(hasReplay ? ['P: replay.'] : []),
        'Esc: drill list.',
      ].join(' '),
    /** The gamepad's buttons on the post-run screen and the pause menu (owner review R59). */
    padKeys: 'Gamepad: A presses the highlighted button, X retries, B goes back.',
  },

  /**
   * The replay viewer and its telemetry strip (src/ui/replayViewer.ts, src/ui/telemetry.ts; spec
   * 8.3; issue #49, owner-review R47). Labels and plain statements, not coaching.
   */
  replay: {
    title: (drill: string): string => `Replay: ${drill}`,
    /** The part buttons of a drill of several parts. */
    partsLabel: 'Part',
    play: 'Play',
    pause: 'Pause',
    speedLabel: 'Speed',
    speed: (speed: number): string => `${speed}x`,
    speedTitle: (speed: number): string =>
      speed === 1 ? 'Real time' : `Slow motion, ${speed} times real time`,
    cameraLabel: 'Camera',
    exit: 'Back to the results',
    scrubLabel: 'Replay time',
    /** The time readout and the scrubber's spoken value. */
    time: (now: number, total: number): string => `${now.toFixed(1)} s / ${total.toFixed(1)} s`,
    keys: 'Space: play or pause. Left and right arrows: 1 s back or forward (Shift: 0.1 s). C: camera. Esc: back to the results.',
  },

  /** The telemetry strip of the replay viewer (src/ui/telemetry.ts; spec 8.3). */
  telemetry: {
    label:
      'Telemetry of the run: speed, steering, pedals, slip angles, yaw rate against target and driver aids over time, with event markers. Drag across it to move through the replay.',
    speed: (unit: string): string => `Speed (${unit})`,
    steering: 'Steering (left up)',
    pedals: 'Throttle, brake',
    pedalRange: '0 to 1',
    slip: 'Slip angle (°)',
    yaw: 'Yaw rate (°/s)',
    aids: 'Aids',
    abs: 'ABS',
    tcs: 'TCS',
    esc: 'ESC',
    /** Legend entries. */
    legend: {
      throttle: 'throttle',
      brake: 'brake',
      front: 'front',
      rear: 'rear',
      yawRate: 'actual',
      yawTarget: 'target',
      yawEscTarget: 'ESC target',
      // "scripted" until a person records the traces (owner review R48; #57).
      reference: 'reference (scripted)',
    },
    /** The scale of a row: its top value. */
    scale: (value: number): string => `±${value < 10 ? value.toFixed(1) : Math.round(value)}`,
    max: (value: number): string => `max ${Math.round(value)}`,
    seconds: (t: number): string => `${t} s`,
    markers: {
      skid: 'Skid',
      reaction: 'Reaction',
      recovery: 'Back in control',
      overcorrection: 'Overcorrection',
      pumping: 'Pumping',
      hit: 'Hit',
    },
    markersTitle: 'Markers',
    reactionCorrect: 'Reaction, technique',
    reactionWrong: 'Reaction, not the technique',
  },

  cameras: {
    driver: 'Driver',
    chase: 'Chase',
    topDown: 'Top-down',
  } satisfies Readonly<Record<CameraMode, string>>,

  /**
   * The HUD while driving (src/ui/hud.ts, spec 8.1 and 10; issue #33, owner review R33). Not
   * coaching text: labels, tooltips and the two performance warnings.
   */
  hud: {
    abs: 'ABS',
    tcs: 'TCS',
    esc: 'ESC',
    absTitle: 'Lights while ABS is regulating a wheel',
    tcsTitle: 'Lights while traction control is limiting wheel spin',
    escTitle: 'Lights while stability control is braking a wheel',
    aidOff: (name: string): string => `${name} is switched off for this drive`,
    steering: 'Steering',
    throttle: 'Throttle',
    brake: 'Brake',
    legend: 'Bar: what the car gets. Line: what you ask for (before smoothing).',
    wheelAngle: (deg: number, side: 'left' | 'right' | 'centre'): string =>
      side === 'centre' ? 'Wheel centred' : `Wheel ${deg}° ${side}`,
    grip: 'Grip in use',
    gripTitle:
      "How much of each tire's grip is in use. A full red bar: the tire is at its limit or past it, and slides. Dashed and empty: the wheel is off the ground.",
    wheels: {
      FL: 'FL',
      FR: 'FR',
      RL: 'RL',
      RR: 'RR',
    },
    wheelNames: WHEEL_NAMES,
    wheelOffGround: (wheel: 'FL' | 'FR' | 'RL' | 'RR'): string =>
      `${WHEEL_NAMES[wheel]}: off the ground, no grip`,
    travel: 'Heading and travel',
    travelTitle:
      'Seen from above, the car points up. The arrow shows where it is actually going; the gap between them is the slide.',
    runningSlow: 'Running slow: this computer cannot keep up, the simulation slows down.',
    lowFrameRate:
      "Low frame rate: under 30 frames per second. Try a lower graphics quality in Settings (Esc). The car's physics is not affected.",
    gear: (gear: string): string => `Gear ${gear}`,
    neutral: 'N',
    reverse: 'R',
  },
  /**
   * Coaching text (spec 8.5; Product Rule 3; owner-review R34): drill prompts, post-run feedback
   * and the end-of-session message. Every string follows the official technique and cites its
   * source in a comment, quoting the source's own words; `COACH_MESSAGE_SOURCES`
   * (src/coach/sources.ts) holds the same citations as data, with each source's address.
   *
   * A quote's dash is written "[dash]" (no em dash in the repository). Sources, by the ids of
   * src/coach/sources.ts:
   * - icbcLtds8: ICBC, Learn to Drive Smart, chapter 8 "Challenging conditions" (page numbers of
   *   the PDF).
   * - icbcTuneUp: ICBC, Tune-up for drivers.
   * - icbcWinter: ICBC newsroom, winter driving, 2025-11-26.
   * - tcEsc: Transport Canada, Electronic Stability Control.
   * - cscAbs: Canada Safety Council, "Who has your back on the road this winter? II".
   * - mpiSkid: Manitoba Public Insurance, Driver's Handbook, skid control.
   */
  coach: {
    /**
     * Shown before a drill and, as `cue`, while it runs (spec 8.1). Off in free drive
     * (`drillPrompt`, src/coach/feedback.ts). Keyed like `STRINGS.drills.planned`.
     */
    drills: {
      feelTheGrip: {
        // icbcLtds8 p. 122: "Allow extra space margins (including more following distance)."
        // icbcTuneUp p. 29: "In poor road or weather conditions, go to four." (seconds)
        brief:
          'Stop from the same speed on a dry road, then on packed snow, and compare where the car stops. On snow, allow extra space margins, including more following distance: four seconds in poor road or weather conditions.',
        // What to do and when, in the instruction bar (issue #163). The car has ABS.
        // icbcLtds8 p. 116: "Press down hard on the brake pedal, and hold it down until you come
        // to a complete stop." "At the stop line" is the drill's set-up (R58).
        steps: 'At the stop line, press the brake hard and hold it down until the car stops.',
        // The cue at the stop line (issue #163).
        // icbcLtds8 p. 116: "Press down hard on the brake pedal, and hold it down".
        cue: 'Brake now: press hard and hold.',
      },
      absStop: {
        // icbcLtds8 p. 116: "Press down hard on the brake pedal, and hold it down until you come
        // to a complete stop." "Do not pump the brakes." "ABS which allows you to brake and steer
        // at the same time". "Look and steer in the direction you want to go."
        // cscAbs: "You will feel the brake pedal rapidly pulse back against your foot and may hear
        // some mechanical noise."
        brief:
          'An obstacle appears: stop. Press down hard on the brake pedal, and hold it down until you come to a complete stop. Do not pump the brakes. You will feel the pedal pulse and may hear a mechanical noise: that is ABS working. ABS lets you brake and steer at the same time, so look and steer in the direction you want to go.',
        // icbcLtds8 p. 116: "Press down hard on the brake pedal, and hold it down until you come
        // to a complete stop." "Do not pump the brakes." "ABS which allows you to brake and steer
        // at the same time". "At the painted line" is the drill's set-up (R58).
        steps:
          'At the painted line, press the brake hard and hold it down until you stop, and steer around the cones. Do not pump the brakes.',
        // icbcLtds8 p. 116: "Press down hard ... and hold it down". "Do not pump the brakes."
        cue: 'Brake now: press hard and hold. Do not pump.',
      },
      absOff: {
        // icbcLtds8 p. 116 (without ABS): "Press down hard on the brake pedal, but not hard enough
        // to lock the wheels." "Quickly release the brake and press hard again to regain control
        // if you start to skid."
        // icbcLtds8 p. 123: "Ease off the brakes and then re-apply them to maintain steering
        // control".
        brief:
          'The same stop with ABS switched off. Press down hard on the brake pedal, but not hard enough to lock the wheels. Locked wheels do not steer: if the wheels lock, ease off the brakes and then re-apply them to maintain steering control.',
        // icbcLtds8 p. 116 (without ABS): "Press down hard on the brake pedal, but not hard enough
        // to lock the wheels."
        // icbcLtds8 p. 123: "Ease off the brakes and then re-apply them to maintain steering
        // control". "At the painted line" is the drill's set-up (R58).
        steps:
          'At the painted line, press the brake hard, but not hard enough to lock the wheels. If they lock, ease off the brakes and then re-apply them to keep steering.',
        // The cue at the painted line (issue #163).
        // icbcLtds8 p. 116: "but not hard enough to lock the wheels."
        cue: 'Brake now: firm, but not hard enough to lock the wheels.',
      },
      hillStart: {
        // icbcLtds8 p. 122: "Sudden starts can send a vehicle into a skid or cause the wheels to
        // spin." "Accelerate gently."
        // cscAbs: TCS "monitor the speed of your propulsion wheels"; "the system slows that wheel
        // down to help it regain traction".
        brief:
          'Stop on the hill, then pull away. Accelerate gently: sudden starts can cause the wheels to spin. The TCS light shows when traction control slows a spinning wheel down to help it regain traction.',
        // icbcLtds8 p. 122: "Accelerate gently." "Sudden starts can send a vehicle into a skid or
        // cause the wheels to spin." "The line at the top" is the drill's set-up (R58).
        steps:
          'Accelerate gently and drive up past the line at the top. Sudden starts can cause the wheels to spin.',
        // icbcLtds8 p. 122: "Accelerate gently."
        cue: 'Accelerate gently.',
      },
      understeer: {
        // icbcLtds8 p. 123: "Slow down before entering curves and corners."
        // mpiSkid: "Take your foot off the accelerator or the brake." "Look and steer in the
        // direction you would like to go."
        // Concept, drill table (drill 5): "do not add more steering" (our wording, R34).
        brief:
          'The curve comes up a little too fast for packed snow. If the front of the car slides wide, take your foot off the accelerator or the brake, and look and steer in the direction you would like to go. Do not add more steering. Next time, slow down before entering curves and corners.',
        // mpiSkid: "Take your foot off the accelerator or the brake." "Look and steer in the
        // direction you would like to go."
        // Concept, drill table (drill 5): "do not add more steering" (our wording, R34).
        steps:
          'Follow the curve to the left. If the front slides wide, take your foot off the accelerator or the brake, look and steer where you would like to go, and do not add more steering.',
        // mpiSkid: "Take your foot off the accelerator or the brake." "Look and steer in the
        // direction you would like to go."
        cue: 'Ease off. Look and steer where you want to go.',
      },
      liftOff: {
        // icbcLtds8 p. 123: "Braking in curves may cause you to skid."
        // icbcLtds8 p. 118: skids happen when drivers "go around a corner too fast".
        // icbcLtds8 p. 117: "Ease off the accelerator, and look and steer smoothly in the
        // direction you want to go." "Don't brake [dash] this will make the situation worse."
        // Drill 6 runs with ESC off (#42), as drill 7 does. "Keep your speed into the curve, and
        // brake when the cue tells you to" is our wording (the drill's set-up, R43).
        brief:
          'Stability control is off in this drill. Keep your speed into the curve, and brake when the cue tells you to. Braking in a curve, or going around it too fast, can make the rear of the car skid. If the rear slides, ease off the accelerator, and look and steer smoothly in the direction you want to go. Do not brake: this will make the situation worse.',
        // icbcLtds8 p. 117: "Ease off the accelerator, and look and steer smoothly in the
        // direction you want to go." "Don't brake [dash] this will make the situation worse."
        // "At the first cue, brake, for this drill only" is the drill's set-up (R43, R58).
        steps:
          'At the first cue, brake, for this drill only. When the rear slides, ease off, do not brake, and look and steer smoothly where you want to go.',
        // icbcLtds8 p. 117: "Ease off the accelerator" ... "Don't brake".
        cue: 'Ease off. Do not brake. Look and steer where you want to go.',
        // The drill's set-up, shown before `cue` and never with it (R34 review, R43): our
        // wording, which says it is this drill's set-up, not advice for a real curve.
        // icbcLtds8 p. 123: "Braking in curves may cause you to skid."
        brakeCue: 'For this drill only: brake now.',
      },
      overcorrection: {
        // tcEsc: ESC "brakes the outer front wheel to counter the drift".
        // icbcLtds8 p. 117: "steer smoothly in the direction you want to go." "You may need to
        // repeat Steps 2 and 3 until you regain control."
        // mpiSkid: "As the vehicle straightens out (assuming the brakes haven't locked)" straighten
        // the front wheels "to prevent a skid in the opposite direction."
        brief:
          'Stability control is off in this drill, so no wheel is braked for you. When the rear slides, look and steer smoothly in the direction you want to go. As the car straightens out, straighten the front wheels to prevent a skid in the opposite direction. You may need to repeat this until you regain control.',
        // icbcLtds8 p. 117: "look and steer smoothly in the direction you want to go."
        // mpiSkid: straighten the front wheels "As the vehicle straightens out".
        // "Change to the left lane before the cones" is the drill's set-up (R58).
        steps:
          'Change to the left lane before the cones. When the rear slides, look and steer smoothly where you want to go, and straighten the front wheels as the car straightens out.',
        // The cue at the painted line, 35 m before the cones (issue #163).
        // mpiSkid: straighten the front wheels as the vehicle straightens out. "Change lanes now"
        // is the drill's set-up (R58).
        cue: 'Change lanes now. As the car straightens, straighten the wheels.',
      },
    },

    /** Post-run feedback on what the coach saw (spec 8.2 events), `feedbackLines`. */
    events: {
      // Fires on a curve taken too fast and on steered locked front wheels (drill 3), so it names
      // both causes and leaves "slow down" to the prevention line. Drill 2 (press and hold with
      // ABS) gets `frontSkidAbsStop` instead.
      // icbcLtds8 p. 118: skids happen when drivers "go around a corner too fast".
      // icbcLtds8 p. 123: "Braking in curves may cause you to skid."
      // "braking hard while steering uses up the grip" is our wording (R34).
      frontSkid:
        'The front tires slid, and the car went straighter than you steered: they had no grip left to turn. Going around a corner too fast, or braking hard while steering, uses up the grip.',
      // The front skid of a drill that teaches press and hold with ABS (drill 2): braking hard
      // while steering is what the drill asks for, so the line does not blame it.
      // icbcLtds8 p. 116: "Press down hard on the brake pedal, and hold it down until you come to
      // a complete stop." "ABS which allows you to brake and steer at the same time". "Look and
      // steer in the direction you want to go."
      frontSkidAbsStop:
        'The front tires slid during the stop, and the car went straighter than you steered. With ABS, press down hard on the brake pedal and hold it down: ABS lets you brake and steer at the same time, so look and steer in the direction you want to go.',
      // icbcLtds8 p. 123: "Braking in curves may cause you to skid."
      // mpiSkid: "Driving too fast often results in skidding, regardless of weather conditions."
      rearSkid:
        'The rear of the car skidded. Braking in a curve, or driving too fast for the grip, often results in skidding.',
      // icbcLtds8 p. 117: "Once you've regained control, continue driving with caution."
      recovered:
        'You regained control. Once you have regained control, continue driving with caution.',
      // mpiSkid: "As the vehicle straightens out (assuming the brakes haven't locked)" straighten
      // the front wheels "to prevent a skid in the opposite direction."
      overcorrection:
        'The car skidded the other way: an overcorrection. As the car straightens out, straighten the front wheels to prevent a skid in the opposite direction.',
      // icbcLtds8 p. 116: "Do not pump the brakes because this turns the system off." "Press down
      // hard on the brake pedal, and hold it down until you come to a complete stop."
      // cscAbs: "DO NOT lift your foot from the brake or pump the pedal."
      pumping:
        'You let the brake off and pressed it again during the ABS stop. Do not pump the brakes: press down hard on the brake pedal, and hold it down until you come to a complete stop.',
    },

    /**
     * Post-run feedback per technique check that lost marks (spec 8.4, owner-review R2 and R30),
     * keyed by `TechniqueCheckId`. Worded as what to do, so it also reads right when the driver
     * never did the action the drill teaches.
     */
    checks: {
      // icbcLtds8 p. 116 (without ABS): "Press down hard on the brake pedal, but not hard enough
      // to lock the wheels."
      // icbcLtds8 p. 122: "Lack of traction causes the wheels ... to lock when braking."
      progressiveBraking:
        'Brake progressively: on snow, lack of traction makes the wheels lock when braking. Press firmly, but not hard enough to lock the wheels.',
      // icbcLtds8 p. 122: "Accelerate gently." "Sudden starts can send a vehicle into a skid or
      // cause the wheels to spin."
      gentleThrottle:
        'Accelerate gently. Sudden starts can send a vehicle into a skid or cause the wheels to spin.',
      // icbcLtds8 p. 116: "Press down hard on the brake pedal, and hold it down until you come to
      // a complete stop."
      // cscAbs: "DO NOT lift your foot from the brake or pump the pedal."
      pressAndHoldWithAbs:
        'With ABS, press down hard on the brake pedal, and hold it down until you come to a complete stop. Do not lift your foot from the brake.',
      // Same text as the pumping event: the feedback shows one of the two.
      // icbcLtds8 p. 116: "Do not pump the brakes"; cscAbs: "DO NOT ... pump the pedal."
      noAbsPumping:
        'Do not pump the brakes with ABS: press down hard on the brake pedal, and hold it down until you come to a complete stop.',
      // icbcLtds8 p. 116: "ABS which allows you to brake and steer at the same time". "Look and
      // steer in the direction you want to go."
      steerAroundObstacle:
        'ABS lets you brake and steer at the same time: keep the brake down, and look and steer in the direction you want to go, around the obstacle.',
      // icbcLtds8 p. 123: "Ease off the brakes and then re-apply them to maintain steering
      // control". ABS off only (drill 3).
      releaseLockedBrakesToSteer:
        'The front wheels locked, and locked wheels do not steer. Without ABS, ease off the brakes and then re-apply them to maintain steering control.',
      // mpiSkid: "Take your foot off the accelerator or the brake."
      // Not scored for a skid under an ABS stop (src/coach/score.ts), so it never contradicts
      // "press and hold".
      easeOffInSkid: 'In a skid, take your foot off the accelerator or the brake.',
      // mpiSkid: "Take your foot off the accelerator or the brake." "Look and steer in the
      // direction you would like to go."
      // Concept, drill table (drill 5): "do not add more steering" (our wording, R34).
      noAddedLockInUndersteer:
        'When the front tires slide, do not add more steering. Take your foot off the accelerator or the brake, and look and steer in the direction you would like to go.',
      // icbcLtds8 p. 117: "Don't brake [dash] this will make the situation worse."
      brakeReleasedInRearSkid:
        'When the rear of the car skids, do not brake: this will make the situation worse. Take your foot off the brake.',
      // icbcLtds8 p. 117: "look and steer smoothly in the direction you want to go."
      steerTowardIntendedPath:
        'When the rear of the car skids, look and steer smoothly in the direction you want to go.',
      // mpiSkid: "As the vehicle straightens out (assuming the brakes haven't locked)" straighten
      // the front wheels "to prevent a skid in the opposite direction."
      straightenAsCarRecovers:
        'As the car straightens out, straighten the front wheels to prevent a skid in the opposite direction.',
    },

    /**
     * The feedback of a check in place of `checks` when the run had ABS on (`feedbackLines`,
     * `FeedbackOptions.abs`): `checks.progressiveBraking` teaches the technique without ABS,
     * which is wrong in drill 1, where ABS is on (Product Rule 3).
     */
    checksWithAbs: {
      // icbcLtds8 p. 116: "Press down hard on the brake pedal, and hold it down until you come to
      // a complete stop." "Do not pump the brakes."
      // icbcLtds8 p. 122: "Lack of traction causes the wheels ... to lock when braking."
      progressiveBraking:
        'On snow, lack of traction makes the wheels lock when braking. With ABS, press down hard on the brake pedal, and hold it down until you come to a complete stop. Do not pump the brakes.',
    },

    /** Post-run feedback per score component that lost marks (spec 8.4), `feedbackLines`. */
    components: {
      // icbcLtds8 p. 117: "In slippery conditions, slow down."
      // mpiSkid: "Driving too fast often results in skidding, regardless of weather conditions."
      prevention:
        'You were faster than the safe speed for this road. In slippery conditions, slow down: driving too fast often results in skidding.',
      // icbcLtds8 p. 117: "Ease off the accelerator, and look and steer smoothly in the direction
      // you want to go." "As soon as" is our wording (R34).
      reactionTime:
        'Your correction came late. As soon as you feel the car slide, ease off, and look and steer smoothly in the direction you want to go.',
      // mpiSkid: "don't accelerate, brake or change direction quickly."
      // icbcLtds8 p. 123: "Use a gentle, smooth steering motion."
      smoothness:
        'Your steering or pedals moved quickly or back and forth. Do not accelerate, brake or change direction quickly: use a gentle, smooth steering motion.',
      // icbcLtds8 p. 123: "Slow down before entering curves and corners."
      // icbcLtds8 p. 122: "Allow extra space margins (including more following distance)."
      failed:
        'The run ended off the road or in a collision. Slow down before entering curves and corners, and allow extra space margins.',
      // icbcLtds8 p. 122: "It can take you 10 times the normal braking distance to stop on ice."
      // "Allow extra space margins (including more following distance)."
      stoppingDistance:
        'You needed more distance to stop than this drill allows. On ice it can take 10 times the normal braking distance to stop: allow extra space margins.',
    },

    // icbcLtds8 p. 117: "In slippery conditions, slow down." "Once you've regained control,
    // continue driving with caution."
    allGood: 'Nothing to correct in this run. On a real road, in slippery conditions, slow down.',

    /** End of a practice session (concept, risks: overconfidence after practice). */
    endOfSession: {
      // icbcWinter: winter driving advice for drivers (the lines below).
      title: 'Before you drive in winter',
      // icbcWinter: "Slow down, increase your following distance, and avoid sudden movements."
      // "check drivebc.ca for road conditions and potential road closures along your route."
      // Concept, principles: "points people to real skid-control courses" (Product Rule 6).
      // The first sentence of the first line is our wording (R34, Product Rule 6).
      lines: [
        'This simulator is a practice aid, not driving instruction. On a real winter road, slow down, increase your following distance, and avoid sudden movements.',
        'Check drivebc.ca for road conditions and potential road closures along your route.',
        'Read ICBC winter driving tips, and take a skid-control course to feel a real slide.',
      ],
      // icbcWinter (related links): ICBC winter driving page.
      icbcLabel: 'ICBC winter driving tips',
      // icbcWinter (related links): the page's address.
      icbcUrl: 'https://www.icbc.com/road-safety/safety-and-road-conditions/winter-driving',
      // icbcWinter: "check drivebc.ca for road conditions".
      driveBcLabel: 'DriveBC road conditions',
      // icbcWinter: "check drivebc.ca".
      driveBcUrl: 'https://www.drivebc.ca/',
    },
  },
} as const;
