/**
 * The scenario runtime's run rules (docs/spec.md, section 6.1; issue #35): after every physics
 * step the worker loop (./loop.ts) asks `ScenarioRunMonitor.check` whether the run is over, and
 * passes it each collision the body starts. The monitor ends the run at the first condition met,
 * in this order:
 *
 * 1. The scenario's end conditions, in list order:
 *    - `stopped`: speed below the threshold for `holdTime`, counted in steps, once the car has been
 *      at or above the threshold during the run;
 *    - `crossedLine`: the centre of gravity crossed the marker's station in the direction of
 *      increasing station, between the marker's offsets (once, until the car has gone
 *      `MARKER_REARM_DISTANCE` back behind it), and, with a `headingTolerance`, with the car's
 *      heading within it of the road's direction there (a car sliding over tail first does not
 *      meet it, owner-review R29);
 *    - `leftRoad`: no wheel is on any road (every wheel beyond the edges or the ends), or, with
 *      `wheels: 'any'`, one wheel is on no road; with an `edgeMargin`, a wheel counts as on a road
 *      until its centre is that far past the edge (a drill that fails on reaching the snowbank,
 *      owner-review R42);
 *    - `collision`: the body started touching an object during the step (`CollisionEvent`).
 * 2. The run rules' time limit, counted in steps.
 *
 * It also reports run events (`RUN_EVENT` in src/scenarios/run.ts): each marker crossing, each
 * collision and the end condition met. The loop posts them and records them in the replay.
 *
 * Product Rule 1: the monitor only reads the state the physics produced. It never sets an input, a
 * force or a grip, and holds no reference to the vehicle (the tests check that a run with the
 * monitor follows the same trajectory as one without it, step for step).
 *
 * Where the car is: the centre of gravity is located on each road once per step (`stationAt`, with
 * last step's station as a hint, so the search stays local). Off a road's paving the whole road is
 * searched every `FULL_SEARCH_INTERVAL` steps instead (a switchback's other leg may be nearer), and
 * `leftRoad` is decided on those steps. The wheel contact points (the wheel
 * centres in plan, from the wheelbase, load share and tracks) are placed in that road frame by
 * their offset from the centre of gravity, a flat approximation that is off by d^2/(2R) laterally
 * (under 0.12 m for the 1.5 m from the centre of gravity to a wheel on the tightest 10 m radius,
 * about 1 cm on a 100 m curve). Heights are ignored: the road frame is in plan.
 */

import type { ReplayEvent } from '../coach/replay';
import { wrapAngle } from '../physics/frames';
import type { VehicleState } from '../physics/types';
import { VEHICLE_STEP } from '../physics/vehicle';
import type { VehicleParams } from '../physics/vehicles/params';
import {
  sampleRoad,
  stationAt,
  type CentrelineSample,
  type RoadGeometry,
} from '../scenarios/geometry';
import { RUN_EVENT } from '../scenarios/run';
import type { EndCondition, LeftRoadWheels, Marker, Scenario } from '../scenarios/types';
import type { CollisionEvent } from './world/carCollisions';

/** What the run rules need besides the scenario. */
export interface RunRulesContext {
  /** The scenario's road geometries (`LoopWorld.geometries`). */
  readonly geometries: readonly RoadGeometry[];
  /** The car, for where its wheels are. */
  readonly vehicle: Readonly<VehicleParams>;
  /**
   * The placed start state (step 0), read once: a marker crossed during the first step counts. When
   * absent, the first `check` only locates the car.
   */
  readonly start?: Readonly<VehicleState>;
}

/** Half-width of the local station search around last step's station, m. */
export const TRACK_SEARCH_RADIUS = 10;

/**
 * Largest station change between two steps that still counts as crossing a marker, m. At the
 * format's top start speed (60 m/s) the car moves 6 cm per step; a bigger jump means the nearest
 * centreline point moved elsewhere (the car is far from the road, near a circle's centre).
 */
export const MAX_CROSSING_JUMP = 1;

/**
 * Steps between two searches of the whole roads while the car is off a road's paving or lost on it
 * (20 ms: 1.2 m at 60 m/s), so a long road is not scanned every step while the car is off it.
 */
export const FULL_SEARCH_INTERVAL = 20;

/**
 * How far back behind a marker the centre of gravity must go before crossing it again counts, m.
 * A car that stops on a line moves back and forth by fractions of a millimetre as it settles: that
 * is one crossing, not hundreds.
 */
export const MARKER_REARM_DISTANCE = 1;

/** Plan offsets of the wheel centres from the centre of gravity, vehicle frame (x fwd, y left). */
function wheelOffsets(params: Readonly<VehicleParams>): { x: number; y: number }[] {
  const a = params.wheelbase * (1 - params.frontLoadShare);
  const b = params.wheelbase * params.frontLoadShare;
  const tf = params.trackFront / 2;
  const tr = params.trackRear / 2;
  return [
    { x: a, y: tf },
    { x: a, y: -tf },
    { x: -b, y: tr },
    { x: -b, y: -tr },
  ];
}

/** Where the centre of gravity is on one road, refreshed every step. */
class RoadTrack {
  readonly geometry: RoadGeometry;
  /**
   * Markers on this road, with their index in `Scenario.markers` and whether a crossing counts
   * (false from a crossing until the car is `MARKER_REARM_DISTANCE` back behind the marker).
   */
  readonly markers: { marker: Marker; index: number; armed: boolean }[] = [];
  /** Centreline sample at the located station. */
  readonly sample: CentrelineSample;
  /**
   * Station of the point, extended past the ends: below 0 before the start, above the length past
   * the end. NaN before the first `locate`, and while the car is lost (see `locate`).
   */
  station = Number.NaN;
  /** Offset from the centreline, m, + left. */
  offset = 0;
  /** `station` of the step before. */
  previousStation = Number.NaN;
  /** `offset` of the step before. */
  previousOffset = 0;
  /**
   * Whether `station` and `offset` are known to be against the nearest part of the road: on its
   * paving, or from a search of the whole road (see `locate`).
   */
  settled = false;
  constructor(geometry: RoadGeometry) {
    this.geometry = geometry;
    this.sample = sampleRoad(geometry, 0);
  }

  /**
   * Locates the point. Near last step's station first: that answer is `settled` when the point is
   * on the road's paving there. Otherwise (the first call, the nearest point beyond the search
   * window, or the point off the paving, where another part of the road may be nearer: a
   * switchback) the whole road is searched when `mayFullSearch`. When not, the local answer is
   * kept for marker crossings but is not settled (`leftRoad` waits for the next search), and with
   * no local answer the car is lost on this road (`station` NaN) until the next search.
   */
  locate(x: number, z: number, mayFullSearch: boolean): void {
    this.previousStation = this.station;
    this.previousOffset = this.offset;
    this.settled = false;
    const length = this.geometry.length;
    const point = { x, z };
    let placed = false;
    if (Number.isFinite(this.station)) {
      const hint = Math.min(Math.max(this.station, 0), length);
      const local = stationAt(this.geometry, point, hint, TRACK_SEARCH_RADIUS);
      const atWindowEdge =
        Math.abs(local.station - hint) > TRACK_SEARCH_RADIUS - 1 &&
        local.station > 0 &&
        local.station < length;
      if (!atWindowEdge) {
        this.place(x, z, local.station);
        placed = true;
        this.settled =
          this.station >= 0 &&
          this.station <= length &&
          Math.abs(this.offset) <= this.sample.width / 2;
        if (this.settled) return;
      }
    }
    if (mayFullSearch) {
      this.place(x, z, stationAt(this.geometry, point).station);
      this.settled = true;
    } else if (!placed) {
      this.station = Number.NaN;
      this.offset = 0;
    }
  }

  /** Sets `station`, `offset` and `sample` from the nearest centreline station found. */
  private place(x: number, z: number, nearest: number): void {
    const s = sampleRoad(this.geometry, nearest, this.sample);
    const dx = x - s.position.x;
    const dz = z - s.position.z;
    // forward = (-sin ψ, -cos ψ), left = (-cos ψ, sin ψ) in (x, z), as src/scenarios/geometry.ts.
    const along = -Math.sin(s.heading) * dx - Math.cos(s.heading) * dz;
    this.offset = -Math.cos(s.heading) * dx + Math.sin(s.heading) * dz;
    this.station = nearest + along;
  }
}

/** Per-condition state. */
interface StoppedState {
  armed: boolean;
  stepsBelow: number;
  holdSteps: number;
}

/**
 * The run rules of a scenario (see the module doc). One per run: build a new one on `reset`.
 */
export class ScenarioRunMonitor {
  private readonly scenario: Readonly<Scenario>;
  private readonly tracks: RoadTrack[] = [];
  private readonly wheels: { x: number; y: number }[];
  private readonly lastStep: number | null;
  private readonly stopped = new Map<number, StoppedState>();
  private readonly checksRoad: boolean;
  private readonly checksMarkers: boolean;
  private events: ReplayEvent[] = [];
  /** Objects the body started touching since the last check. */
  private hits = 0;
  /** True until the first `check`: the step from the placed start state. */
  private firstCheck = true;
  /** Checks since the roads were last searched whole (see `RoadTrack.locate`). */
  private checksSinceSearch = FULL_SEARCH_INTERVAL - 1;

  constructor(scenario: Readonly<Scenario>, context: RunRulesContext) {
    this.scenario = scenario;
    this.wheels = wheelOffsets(context.vehicle);
    const limit = scenario.run.timeLimit;
    // Counted in steps, so it does not depend on how the simulation time sums.
    this.lastStep = limit === null ? null : Math.ceil(limit / VEHICLE_STEP - 1e-9);
    const conditions = scenario.run.endConditions;
    conditions.forEach((condition, index) => {
      if (condition.kind === 'stopped') {
        this.stopped.set(index, {
          armed: false,
          stepsBelow: 0,
          holdSteps: Math.ceil(condition.holdTime / VEHICLE_STEP - 1e-9),
        });
      }
    });
    this.checksRoad = conditions.some((c) => c.kind === 'leftRoad');
    this.checksMarkers = scenario.markers.length > 0;
    if (this.checksRoad || this.checksMarkers) {
      for (const geometry of context.geometries) this.tracks.push(new RoadTrack(geometry));
      scenario.markers.forEach((marker, index) => {
        this.tracks
          .find((t) => t.geometry.road.id === marker.road)
          ?.markers.push({ marker, index, armed: true });
      });
      const start = context.start;
      if (start !== undefined) {
        for (const track of this.tracks) track.locate(start.position.x, start.position.z, true);
        this.checksSinceSearch = 0;
      }
    }
  }

  /** The body started touching an object (called by the loop during the step). */
  collision(event: CollisionEvent): void {
    this.hits += 1;
    this.events.push({ kind: RUN_EVENT.collision, time: event.time, value: event.objectIndex });
  }

  /** The run events since the last call, in order (the loop posts and records them). */
  takeEvents(): ReplayEvent[] {
    const events = this.events;
    this.events = [];
    return events;
  }

  /** The end reason (`RunEndReason`), or null while the run goes on. */
  check(state: Readonly<VehicleState>): string | null {
    const crossed = this.checksMarkers || this.checksRoad ? this.locate(state) : null;
    this.firstCheck = false;
    const hits = this.hits;
    this.hits = 0;
    const conditions = this.scenario.run.endConditions;
    for (let i = 0; i < conditions.length; i++) {
      const condition = conditions[i] as EndCondition;
      if (this.met(condition, i, state, crossed, hits)) {
        this.events.push({ kind: RUN_EVENT.endCondition, time: state.time, value: i });
        return condition.kind;
      }
    }
    if (this.lastStep !== null && state.step >= this.lastStep) return 'timeLimit';
    return null;
  }

  private met(
    condition: EndCondition,
    index: number,
    state: Readonly<VehicleState>,
    crossed: ReadonlyMap<string, number> | null,
    hits: number,
  ): boolean {
    switch (condition.kind) {
      case 'stopped': {
        const s = this.stopped.get(index) as StoppedState;
        if (state.speed >= condition.speedThreshold) {
          s.armed = true;
          s.stepsBelow = 0;
          return false;
        }
        if (!s.armed) return false;
        s.stepsBelow += 1;
        return s.stepsBelow >= s.holdSteps;
      }
      case 'crossedLine': {
        const headingError = crossed?.get(condition.marker);
        if (headingError === undefined) return false;
        return (
          condition.headingTolerance === undefined || headingError <= condition.headingTolerance
        );
      }
      case 'leftRoad':
        return this.wheelsOffRoad(state, condition.edgeMargin ?? 0, condition.wheels ?? 'all');
      case 'collision':
        return hits > 0;
    }
  }

  /**
   * Locates the car on each road; returns the markers crossed this step, by id, each with the
   * angle between the car's heading and the road's direction there, rad, 0..π.
   */
  private locate(state: Readonly<VehicleState>): Map<string, number> {
    const crossed = new Map<string, number>();
    // Every road may be searched whole on the same steps, so on those steps no road is lost.
    this.checksSinceSearch += 1;
    const search = this.checksSinceSearch >= FULL_SEARCH_INTERVAL;
    if (search) this.checksSinceSearch = 0;
    for (const track of this.tracks) {
      track.locate(state.position.x, state.position.z, search);
      const from = track.previousStation;
      const to = track.station;
      const fromStart = this.firstCheck;
      // Only a continuous move along the road counts, forward to cross and back to re-arm.
      if (!Number.isFinite(from) || !Number.isFinite(to) || Math.abs(to - from) > MAX_CROSSING_JUMP)
        continue;
      for (const entry of track.markers) {
        if (to < entry.marker.station - MARKER_REARM_DISTANCE) entry.armed = true;
      }
      if (to <= from) continue;
      for (const entry of track.markers) {
        const { marker, index } = entry;
        // A marker exactly at the start counts on the first step away from it.
        const after = fromStart ? from <= marker.station : from < marker.station;
        if (!entry.armed || !after || marker.station > to) continue;
        // Offset where the path meets the line, linear between the two steps.
        const f = (marker.station - from) / (to - from);
        const offset = track.previousOffset + (track.offset - track.previousOffset) * f;
        if (offset < marker.offsetMin || offset > marker.offsetMax) continue;
        entry.armed = false;
        crossed.set(marker.id, Math.abs(wrapAngle(state.heading - track.sample.heading)));
        this.events.push({ kind: RUN_EVENT.markerCrossed, time: state.time, value: index });
      }
    }
    return crossed;
  }

  /**
   * Whether the wheels are off the roads, in plan (see the module doc): every wheel (`'all'`) or
   * at least one (`'any'`) has its centre on no road, a road's paving widened by `margin` on each
   * side (m). False while a road is not settled (see `RoadTrack.locate`): not known to be off it,
   * so the run does not end on a guess; the next whole-road search settles it.
   */
  private wheelsOffRoad(
    state: Readonly<VehicleState>,
    margin: number,
    wheels: LeftRoadWheels,
  ): boolean {
    if (this.tracks.some((t) => !t.settled)) return false;
    const sinCar = Math.sin(state.heading);
    const cosCar = Math.cos(state.heading);
    let off = 0;
    for (const w of this.wheels) {
      // Wheel offset from the centre of gravity in world plan (x, z).
      const dx = -sinCar * w.x - cosCar * w.y;
      const dz = -cosCar * w.x + sinCar * w.y;
      const on = this.tracks.some((track) => {
        const s = track.sample;
        const sinRoad = Math.sin(s.heading);
        const cosRoad = Math.cos(s.heading);
        const station = track.station + (-sinRoad * dx - cosRoad * dz);
        const offset = track.offset + (-cosRoad * dx + sinRoad * dz);
        return (
          station >= -margin &&
          station <= track.geometry.length + margin &&
          Math.abs(offset) <= s.width / 2 + margin
        );
      });
      if (!on) {
        if (wheels === 'any') return true;
        off += 1;
      }
    }
    return off === this.wheels.length;
  }
}
