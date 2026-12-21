/**
 * Where each coaching message comes from (spec 8.5; Product Rule 3; owner-review R34).
 *
 * `COACH_SOURCES` lists the official sources the coaching text may cite, with their address and
 * the date the wording was checked against them. `COACH_MESSAGE_SOURCES` gives, for every string of
 * `STRINGS.coach` (src/ui/strings.ts), the sources it follows and the topics it speaks to. The
 * quotes themselves are in the comments next to each string.
 *
 * `sources.test.ts` checks that every string has an entry here and every entry a string, and that
 * no message contradicts the technique: no pumping with ABS, no braking in a rear-wheel skid, no
 * steering away from where the driver wants to go, and releasing a locked brake only with ABS off.
 *
 * Pure data, no DOM.
 */

/** An official source the coaching text may cite (spec 8.5). */
export interface CoachSource {
  publisher: 'ICBC' | 'Transport Canada' | 'Canada Safety Council' | 'Manitoba Public Insurance';
  title: string;
  url: string;
  /** Date the wording was checked against the page, ISO 8601. */
  checked: string;
}

export const COACH_SOURCES = {
  icbcLtds8: {
    publisher: 'ICBC',
    title: 'Learn to Drive Smart, chapter 8: Challenging conditions',
    url: 'https://icbc.com/assets/en/78p0sfcDF4A7jbd0zXgpB3/drivers8.pdf',
    checked: '2026-12-18',
  },
  icbcTuneUp: {
    publisher: 'ICBC',
    title: 'Tune-up for drivers',
    url: 'https://icbc.com/assets/en/7piwqMyGnoxb1F6ONZSMqr/tuneup-complete.pdf',
    checked: '2026-12-18',
  },
  icbcWinter: {
    publisher: 'ICBC',
    title: 'Newsroom: winter driving, 2025-11-26',
    url: 'https://icbc.com/about-icbc/newsroom/2025-11-26-winter-driving',
    checked: '2026-12-18',
  },
  tcEsc: {
    publisher: 'Transport Canada',
    title: 'Electronic Stability Control (ESC)',
    url: 'https://tc.canada.ca/en/electronic-stability-control-esc',
    checked: '2026-12-18',
  },
  cscAbs: {
    publisher: 'Canada Safety Council',
    title: 'Who has your back on the road this winter? II',
    url: 'https://canadasafetycouncil.org/who-has-your-back-on-the-road-this-winter-ii/',
    checked: '2026-12-18',
  },
  mpiSkid: {
    publisher: 'Manitoba Public Insurance',
    title: "Driver's Handbook: skid control",
    url: 'https://apps.mpi.mb.ca/comms/drivershandbook/skid-control.html',
    checked: '2026-12-18',
  },
} as const satisfies Readonly<Record<string, CoachSource>>;

export type CoachSourceId = keyof typeof COACH_SOURCES;

/** One citation: a source and where in it (a page of a PDF, a section). */
export interface CoachCitation {
  source: CoachSourceId;
  where?: string;
}

/**
 * What a message speaks to, for the technique checks of `sources.test.ts`:
 * - `abs`: braking with ABS on (pumping or releasing the brake is wrong);
 * - `absOff`: braking with ABS off (easing off a locked brake and re-applying it is right);
 * - `rearSkid`: a rear-wheel skid (braking is wrong);
 * - `frontSkid`: a front-wheel skid (adding steering is wrong).
 */
export type CoachTopic = 'abs' | 'absOff' | 'rearSkid' | 'frontSkid';

export interface CoachMessageSource {
  cites: readonly CoachCitation[];
  topics: readonly CoachTopic[];
  /**
   * Part of the message is the project's own wording, not the source's (owner-review R34): what,
   * in a few words.
   */
  ownWording?: string;
}

const LTDS = (where: string): CoachCitation => ({ source: 'icbcLtds8', where });
const MPI: CoachCitation = { source: 'mpiSkid' };
const CSC: CoachCitation = { source: 'cscAbs' };
const WINTER: CoachCitation = { source: 'icbcWinter' };

/**
 * Citations of every string of `STRINGS.coach`, by its path under `STRINGS.coach` (array items by
 * index: `endOfSession.lines.0`).
 */
export const COACH_MESSAGE_SOURCES: Readonly<Record<string, CoachMessageSource>> = {
  'drills.feelTheGrip.brief': {
    cites: [LTDS('p. 122'), { source: 'icbcTuneUp', where: 'p. 29' }],
    topics: [],
  },
  'drills.feelTheGrip.steps': {
    cites: [LTDS('p. 116')],
    topics: ['abs'],
    ownWording: '"At the stop line" (drill 1 set-up, R58)',
  },
  'drills.feelTheGrip.cue': { cites: [LTDS('p. 116')], topics: ['abs'] },
  'drills.absStop.brief': { cites: [LTDS('p. 116'), CSC], topics: ['abs'] },
  'drills.absStop.steps': {
    cites: [LTDS('p. 116')],
    topics: ['abs'],
    ownWording: '"At the painted line" (drill 2 set-up, R58)',
  },
  'drills.absStop.cue': { cites: [LTDS('p. 116'), CSC], topics: ['abs'] },
  'drills.absOff.brief': { cites: [LTDS('p. 116'), LTDS('p. 123')], topics: ['absOff'] },
  'drills.absOff.steps': {
    cites: [LTDS('p. 116'), LTDS('p. 123')],
    topics: ['absOff'],
    ownWording: '"At the painted line" (drill 3 set-up, R58)',
  },
  'drills.absOff.cue': { cites: [LTDS('p. 116')], topics: ['absOff'] },
  'drills.hillStart.brief': { cites: [LTDS('p. 122'), CSC], topics: [] },
  'drills.hillStart.steps': {
    cites: [LTDS('p. 122')],
    topics: [],
    ownWording: '"drive up past the line at the top" (drill 4 set-up, R58)',
  },
  'drills.hillStart.cue': { cites: [LTDS('p. 122')], topics: [] },
  'drills.understeer.brief': {
    cites: [LTDS('p. 123'), MPI],
    topics: ['frontSkid'],
    ownWording: '"Do not add more steering" (concept, drill 5)',
  },
  'drills.understeer.steps': {
    cites: [MPI],
    topics: ['frontSkid'],
    ownWording: '"Follow the curve to the left" (drill 5 set-up, R58); "do not add more steering"',
  },
  'drills.understeer.cue': { cites: [MPI], topics: ['frontSkid'] },
  'drills.liftOff.brief': {
    cites: [LTDS('p. 117'), LTDS('p. 118'), LTDS('p. 123')],
    topics: ['rearSkid'],
    ownWording:
      '"Keep your speed into the curve, and brake when the cue tells you to" (drill 6 set-up)',
  },
  'drills.liftOff.steps': {
    cites: [LTDS('p. 117')],
    topics: ['rearSkid'],
    ownWording: '"At the first cue, brake, for this drill only" (drill 6 set-up, R43, R58)',
  },
  'drills.liftOff.cue': { cites: [LTDS('p. 117')], topics: ['rearSkid'] },
  // The drill's set-up before the skid, not technique: shown before the cue, never with it.
  'drills.liftOff.brakeCue': {
    cites: [LTDS('p. 123')],
    topics: [],
    ownWording: '"For this drill only: brake now" (drill 6 set-up, R43)',
  },
  'drills.overcorrection.brief': {
    cites: [{ source: 'tcEsc' }, LTDS('p. 117'), MPI],
    topics: ['rearSkid'],
  },
  'drills.overcorrection.steps': {
    cites: [LTDS('p. 117'), MPI],
    topics: ['rearSkid'],
    ownWording: '"Change to the left lane before the cones" (drill 7 set-up, R58)',
  },
  'drills.overcorrection.cue': {
    cites: [MPI],
    topics: ['rearSkid'],
    ownWording: '"Change lanes now" (drill 7 set-up, R58)',
  },

  'events.frontSkid': {
    cites: [LTDS('p. 118'), LTDS('p. 123')],
    topics: ['frontSkid'],
    ownWording: '"braking hard while steering, uses up the grip"',
  },
  'events.frontSkidAbsStop': { cites: [LTDS('p. 116')], topics: ['frontSkid', 'abs'] },
  'events.rearSkid': { cites: [LTDS('p. 123'), MPI], topics: ['rearSkid'] },
  'events.recovered': { cites: [LTDS('p. 117')], topics: [] },
  'events.overcorrection': { cites: [MPI], topics: ['rearSkid'] },
  'events.pumping': { cites: [LTDS('p. 116'), CSC], topics: ['abs'] },

  'checks.progressiveBraking': { cites: [LTDS('p. 116'), LTDS('p. 122')], topics: [] },
  'checks.gentleThrottle': { cites: [LTDS('p. 122')], topics: [] },
  'checksWithAbs.progressiveBraking': { cites: [LTDS('p. 116'), LTDS('p. 122')], topics: ['abs'] },
  'checks.pressAndHoldWithAbs': { cites: [LTDS('p. 116'), CSC], topics: ['abs'] },
  'checks.noAbsPumping': { cites: [LTDS('p. 116'), CSC], topics: ['abs'] },
  'checks.steerAroundObstacle': { cites: [LTDS('p. 116')], topics: ['abs'] },
  'checks.releaseLockedBrakesToSteer': { cites: [LTDS('p. 123')], topics: ['absOff'] },
  'checks.easeOffInSkid': { cites: [MPI], topics: [] },
  'checks.noAddedLockInUndersteer': {
    cites: [MPI],
    topics: ['frontSkid'],
    ownWording: '"Do not add more steering" (concept, drill 5)',
  },
  'checks.brakeReleasedInRearSkid': { cites: [LTDS('p. 117')], topics: ['rearSkid'] },
  'checks.steerTowardIntendedPath': { cites: [LTDS('p. 117')], topics: ['rearSkid'] },
  'checks.straightenAsCarRecovers': { cites: [MPI], topics: ['rearSkid'] },

  'components.prevention': { cites: [LTDS('p. 117'), MPI], topics: [] },
  'components.reactionTime': {
    cites: [LTDS('p. 117')],
    topics: [],
    ownWording: '"As soon as you feel the car slide"',
  },
  'components.smoothness': { cites: [MPI, LTDS('p. 123')], topics: [] },
  'components.failed': { cites: [LTDS('p. 122'), LTDS('p. 123')], topics: [] },
  'components.stoppingDistance': { cites: [LTDS('p. 122')], topics: [] },

  allGood: { cites: [LTDS('p. 117')], topics: [] },

  'endOfSession.title': { cites: [WINTER], topics: [] },
  'endOfSession.lines.0': {
    cites: [WINTER],
    topics: [],
    ownWording: '"This simulator is a practice aid, not driving instruction"',
  },
  'endOfSession.lines.1': { cites: [WINTER], topics: [] },
  'endOfSession.lines.2': {
    cites: [WINTER],
    topics: [],
    ownWording: '"take a skid-control course to feel a real slide" (concept, Product Rule 6)',
  },
  'endOfSession.icbcLabel': { cites: [WINTER], topics: [] },
  'endOfSession.icbcUrl': { cites: [WINTER], topics: [] },
  'endOfSession.driveBcLabel': { cites: [WINTER], topics: [] },
  'endOfSession.driveBcUrl': { cites: [WINTER], topics: [] },
};
