/**
 * Every user-facing string of the app (W10; docs/spec.md, section 8.5), in English, so a French
 * version can be added later without touching the UI code. The UI modules (`src/ui/`, `src/app/`)
 * write no literal text into the page: `src/ui/strings.test.ts` fails on a literal in a DOM write
 * outside this file.
 *
 * Text that depends on a value is a function. Coaching messages added here cite their source in a
 * comment next to the string (spec 8.5); none are here yet.
 *
 * Pure data, no DOM: safe to import from any module.
 */

import type { CameraMode } from '../render/cameras';
import type { QualityPresetId } from '../render/quality';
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
    notYet:
      'Not in yet: coaching, scores, sound and reverse. A gamepad works if one is connected (left stick, triggers).',
  },

  drills: {
    title: 'Drills',
    intro:
      'Short exercises on a training area. Each one sets the speed, surface and road; the car does the rest.',
    comingSoon: 'Coming soon',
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
    list: [
      ['Up arrow or W', 'accelerate'],
      ['Down arrow or S', 'brake'],
      ['Left and right arrows, or A and D', 'steer'],
      ['Shift (held)', 'half throttle or half brake'],
      ['R', 'restart'],
      ['C', 'change camera (chase, top-down, driver)'],
      ['Esc', 'pause'],
    ] as const satisfies readonly (readonly [string, string])[],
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

  pause: {
    title: 'Paused',
    resume: 'Resume',
    restart: 'Restart',
    settings: 'Settings',
    menu: 'Back to the menu',
  },

  drive: {
    canvasLabel: 'The car on the road',
    camera: (name: string): string => `${name} camera. C: change camera. Esc: pause.`,
    recordingLimit: 'This drive reached the 10 minute recording limit. Press R to drive again.',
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
} as const;
