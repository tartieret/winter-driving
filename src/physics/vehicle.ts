/**
 * The assembled car: body, suspension, tires with transient slip, brakes, aids hook and
 * drivetrain, advanced together by one fixed step (docs/spec.md, sections 4 and 5; W3).
 *
 * `createVehicle(params, start)` builds a car at a pose; `settleVehicle` puts it at rest on the
 * ground in static equilibrium, tires already deflected under the static or slope load (spec 11
 * V12 then holds from the first step); `stepVehicle(vehicle, input, dt, ground)` advances it by
 * one step and returns its `VehicleState` (src/physics/types.ts).
 *
 * **Order within a step** (spec 5):
 * 1. **Input.** Pedals clamped to 0..1, steering to -1..1. Road-wheel angle = steer × 35° (spec
 *    4.4), the same on both front wheels (no Ackermann geometry); the steering wheel turns 15 times
 *    as far (steering ratio 15:1, so ±525° at full lock).
 * 2. **Contacts.** One ray per corner along the body's -z axis, through the `GroundQuery`
 *    (../ground: planes in the tests, the Rapier world in the worker).
 * 3. **Suspension forces** (./suspension): spring, damper, bump stop and anti-roll bar; the load Fz
 *    acts along the road normal at the contact point.
 * 4. **Tire forces.** Each wheel's frame lies in the road plane: x along the wheel's heading
 *    projected onto the plane, y to its left. Vx and Vy are the wheel centre's velocity in that
 *    frame. Then, per ./slip: `carryCarcassDeflection` (the load moved), `stepTireSlip`,
 *    `lowSpeedSlip`, `computeTireForces` (./tire). The force acts at the contact point, in the road
 *    plane. Aerodynamic drag, ½·ρ·Cd·A·|v|·v, acts at the centre of gravity against the motion.
 * 5. **Aids** (./aids/hook): they read the wheel speeds, slips, yaw rate, accelerations and
 *    steering, and act only through per-wheel brake pressure targets and an engine torque cut.
 *    Then the brake pressures move toward their targets (./brakes).
 * 6. **Wheels and drivetrain** (./drivetrain): spin of all four wheels with the tire reactions,
 *    brakes, rolling resistance and engine; the low-speed tire damping on the spin is integrated
 *    implicitly, so a free wheel settles without chatter at the 2 ms fallback step too.
 * 7. **Body** (./body): semi-implicit Euler with gravity.
 * 8. **Record** into the preallocated `VehicleState`.
 *
 * **Contacts with obstacles** (spec 6.3) come after the step: the worker finds them with Rapier
 * (src/worker/world/carCollisions.ts) and applies each with `applyContact` (an impulse, ./collision)
 * and `displaceBody` (taking back motion into an obstacle), which refresh the state's pose and
 * motion and set `state.collision`.
 *
 * Nothing in the step allocates, reads a clock or draws a random number: the same start, inputs and
 * steps give bit-identical states (spec 3, Product Rule 4).
 */

import { clearAidActivity, NO_AIDS, type AidsSensors, type DriverAids } from './aids/hook';
import { RigidBody } from './body';
import {
  applyContactImpulse,
  BODY_CONTACT,
  contactResult,
  type BodyContact,
  type ContactResponse,
  type ContactResult,
} from './collision';
import { Brakes } from './brakes';
import { Drivetrain } from './drivetrain';
import {
  angularVelocityVehicleToWorld,
  eulerFromOrientation,
  orientationFromAxes,
  orientationFromEuler,
  vehicleToWorldPosition,
  vehicleToWorldVector,
  worldToVehicleVector,
  type EulerAngles,
} from './frames';
import { groundHit, type GroundQuery } from './ground';
import { copyQuat, copyVec3, vec3 } from './math';
import {
  carryCarcassDeflection,
  createRelaxationLengths,
  createTransientSlip,
  lowSpeedSlip,
  lowSpeedSpinDampingRate,
  resetTransientSlip,
  stepTireSlip,
  type RelaxationLengths,
  type TransientSlip,
} from './slip';
import { SURFACES } from './surfaces';
import { Suspension, wheelCentreVehicle } from './suspension';
import { computeTireForces, createTireForces, type TireForces } from './tire';
import type { AidsState, DriverInput, PerWheel, Vec3, VehicleState, WheelState } from './types';
import { GRAVITY } from './units';
import { deriveChassis, type Chassis, type VehicleParams } from './vehicles/params';

/** Production step, s (spec 5: 1000 Hz). */
export const VEHICLE_STEP = 0.001;

/** Air density, kg/m³ (sea level, 15 °C), for the aerodynamic drag. */
export const AIR_DENSITY = 1.225;

/**
 * Starting value of ESC's friction estimate μ, dimensionless, before ESC has measured any
 * (calibration, owner-review R15; `ESC_FRICTION_ESTIMATE_MAX` of ./aids/esc, R20). It only caps `yawRateTarget`, at μ·g/|Vx|.
 */
export const INITIAL_FRICTION_ESTIMATE = 1;

/**
 * Velocity kept per step while `settleVehicle` relaxes the car to rest, dimensionless. A numerical
 * device of the start-up solve (dynamic relaxation), never applied during a run: it damps the
 * suspension and tire modes in about a second.
 */
const SETTLE_VELOCITY_KEPT = 0.98;

/** Default time `settleVehicle` relaxes the car for, s. */
const SETTLE_SECONDS = 3;

/** Where a run starts. */
export interface VehicleStart {
  /** Centre of gravity, m, world frame. `settleVehicle` keeps its horizontal place. */
  position: Vec3;
  /** Heading ψ, rad, 0 facing world -Z, + counter-clockwise from above (`VehicleState.heading`). */
  heading: number;
  /** Forward speed, m/s, ≥ 0 (default 0). */
  speed?: number;
}

/** Options of `settleVehicle`. */
export interface SettleOptions {
  /** Brake pressure the run starts with, 0..1 (default 0): the pedal the driver holds at t = 0. */
  brake?: number;
  /** Time to relax for, s (default 3). */
  seconds?: number;
}

const UP_VEHICLE: Readonly<Vec3> = { x: 0, y: 0, z: 1 };

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

function createWheelState(): WheelState {
  return {
    steerAngle: 0,
    spinRate: 0,
    spinAngle: 0,
    slipRatio: 0,
    slipAngle: 0,
    load: 0,
    forceLong: 0,
    forceLat: 0,
    frictionUse: 0,
    suspensionCompression: 0,
    inContact: false,
    surface: 'dryAsphalt',
    brakeTorque: 0,
    driveTorque: 0,
  };
}

function createAidsState(): AidsState {
  const off = () => [false, false, false, false] as const;
  return {
    abs: { enabled: false, active: false, wheels: off(), phase: ['off', 'off', 'off', 'off'] },
    tcs: { enabled: false, active: false, wheels: off(), torqueCut: 0 },
    esc: {
      enabled: false,
      active: false,
      wheels: off(),
      torqueCut: 0,
      frictionEstimate: INITIAL_FRICTION_ESTIMATE,
    },
  };
}

/** A zeroed `VehicleState` (identity pose, at rest, no input). */
export function createVehicleState(): VehicleState {
  return {
    time: 0,
    step: 0,
    position: vec3(),
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    velocityWorld: vec3(),
    angularVelocityWorld: vec3(),
    velocity: vec3(),
    angularVelocity: vec3(),
    acceleration: vec3(),
    speed: 0,
    heading: 0,
    bodySlipAngle: 0,
    roll: 0,
    pitch: 0,
    yawRateTarget: 0,
    steeringWheelAngle: 0,
    roadWheelAngle: 0,
    wheels: [createWheelState(), createWheelState(), createWheelState(), createWheelState()],
    frontFrictionUse: 0,
    rearFrictionUse: 0,
    powertrain: { engineRpm: 0, engineTorque: 0, gear: 1, clutch: 0 },
    aids: createAidsState(),
    input: {
      steer: 0,
      throttle: 0,
      brake: 0,
      handbrake: false,
      aids: { abs: false, tcs: false, esc: false },
    },
    collision: false,
  };
}

/**
 * Understeer gradient K of the linear bicycle model, rad/(m/s²): δ = L/R + K·ay, from each axle's
 * cornering stiffness at its static load on dry asphalt, C = 2·B·C·μ(Fz0)·Fz0 (spec 4.2).
 * `yawRateTarget` uses it, r = Vx·δ / (L + K·Vx²) (spec 4.5).
 *
 * With the same tire on every corner and the load sensitivity referred to each corner's own static
 * load (spec 4.2), the cornering stiffness is proportional to the axle load, so the linear model is
 * neutral: K = 0 (to rounding). The car's understeer comes from what the linear model leaves out
 * (front drive force on the combined-slip curve, load transfer), see owner-review R15.
 */
export function understeerGradient(chassis: Chassis): number {
  const lat = SURFACES.dryAsphalt.lateral;
  const mu0 = SURFACES.dryAsphalt.mu0;
  const front = chassis.corners[0].staticLoad;
  const rear = chassis.corners[2].staticLoad;
  const cFront = 2 * lat.B * lat.C * mu0 * front;
  const cRear = 2 * lat.B * lat.C * mu0 * rear;
  const massFront = (2 * front) / GRAVITY;
  const massRear = (2 * rear) / GRAVITY;
  return massFront / cFront - massRear / cRear;
}

/** A car and everything it carries between steps. Build it with `createVehicle`. */
export class Vehicle {
  readonly chassis: Chassis;
  readonly body: RigidBody;
  readonly suspension: Suspension;
  readonly drivetrain: Drivetrain;
  readonly brakes: Brakes;
  /** The state after the last step (or the placement); updated in place every step. */
  readonly state: VehicleState = createVehicleState();
  /** Transient slip states κ', α' per wheel. */
  readonly slip: PerWheel<TransientSlip> = [
    createTransientSlip(),
    createTransientSlip(),
    createTransientSlip(),
    createTransientSlip(),
  ];
  /** Linear bicycle model understeer gradient for `yawRateTarget`, rad/(m/s²). */
  readonly understeerGradient: number;

  private readonly lengths: PerWheel<RelaxationLengths> = [
    createRelaxationLengths(),
    createRelaxationLengths(),
    createRelaxationLengths(),
    createRelaxationLengths(),
  ];
  private readonly tires: PerWheel<TireForces> = [
    createTireForces(),
    createTireForces(),
    createTireForces(),
    createTireForces(),
  ];
  private readonly damped = createTransientSlip();
  private readonly fx = [0, 0, 0, 0];
  private readonly rolling = [0, 0, 0, 0];
  private readonly spinDamping = [0, 0, 0, 0];
  private readonly slipRatio = [0, 0, 0, 0];
  private readonly slipAngle = [0, 0, 0, 0];
  private readonly sensors: AidsSensors;
  private readonly settleInput: DriverInput = {
    steer: 0,
    throttle: 0,
    brake: 1,
    handbrake: false,
    aids: { abs: false, tcs: false, esc: false },
  };
  // Scratch vectors, reused every step.
  private readonly upWorld = vec3();
  private readonly dirVehicle = vec3();
  private readonly forward = vec3();
  private readonly left = vec3();
  private readonly centreVehicle = vec3();
  private readonly centreWorld = vec3();
  private readonly pointVelocity = vec3();
  private readonly force = vec3();
  private readonly velocityVehicle = vec3();
  private readonly accelerationVehicle = vec3();
  private readonly euler: EulerAngles = { heading: 0, pitch: 0, roll: 0 };
  private readonly hit = groundHit();
  private yawRateTarget = 0;

  constructor(
    readonly params: Readonly<VehicleParams>,
    start: VehicleStart,
    readonly aids: DriverAids = NO_AIDS,
  ) {
    this.chassis = deriveChassis(params);
    this.body = new RigidBody(params.mass, this.chassis.inertia);
    this.suspension = new Suspension(this.chassis);
    this.drivetrain = new Drivetrain(params);
    this.brakes = new Brakes(params);
    this.understeerGradient = understeerGradient(this.chassis);
    this.sensors = {
      dt: 0,
      input: this.state.input,
      wheelSpin: this.drivetrain.spinRate,
      slipRatio: this.slipRatio,
      slipAngle: this.slipAngle,
      brakePressure: this.brakes.pressure,
      forwardSpeed: 0,
      lateralSpeed: 0,
      yawRate: 0,
      lateralAcceleration: 0,
      longitudinalAcceleration: 0,
      steeringWheelAngle: 0,
      roadWheelAngle: 0,
      yawRateTarget: 0,
    };
    this.place(start);
  }

  /**
   * Puts the car at a pose, level, moving forward at the start speed, with undeflected tires, the
   * brakes released, the gearbox in the gear the speed asks for, and time 0. It does not look at
   * the ground: `settleVehicle` does.
   */
  place(start: VehicleStart): void {
    const body = this.body;
    copyVec3(start.position, body.position);
    orientationFromEuler(start.heading, 0, 0, body.orientation);
    this.setRest(start.speed ?? 0);
    this.brakes.reset();
    this.copyInput(this.settleInput, 0, 0, 0);
    this.record(0, 0, 0);
  }

  /**
   * Puts the car at rest on the ground under its centre of gravity, in static equilibrium, then
   * gives it the speed it was placed with (see `settleVehicle`).
   */
  settle(ground: GroundQuery, options: SettleOptions = {}): void {
    const body = this.body;
    const p = this.params;
    const speed = this.forwardSpeed();
    const heading = eulerFromOrientation(body.orientation, this.euler).heading;
    // Stand the car on the road under it, aligned with the road's normal.
    const origin = this.centreWorld;
    origin.x = body.position.x;
    origin.y = body.position.y + 10;
    origin.z = body.position.z;
    const down = this.dirVehicle;
    down.x = 0;
    down.y = -1;
    down.z = 0;
    if (!ground.castRay(origin, down, 1000, this.hit)) {
      throw new Error('settleVehicle: no ground under the car');
    }
    const n = this.hit.normal;
    orientationFromEuler(heading, 0, 0, body.orientation);
    vehicleToWorldVector(body.orientation, { x: 1, y: 0, z: 0 }, this.forward);
    orientationFromAxes(this.forward, n, body.orientation);
    body.position.x = this.hit.point.x + n.x * p.cgHeight;
    body.position.y = this.hit.point.y + n.y * p.cgHeight;
    body.position.z = this.hit.point.z + n.z * p.cgHeight;
    this.setRest(0);
    // Dynamic relaxation with every wheel braked: the body sinks onto its springs and tires and
    // the tires take up the slope's pull, while the velocities are damped away each step.
    for (let i = 0; i < 4; i++) this.brakes.pressure[i] = 1;
    const steps = Math.round((options.seconds ?? SETTLE_SECONDS) / VEHICLE_STEP);
    for (let k = 0; k < steps; k++) {
      this.step(this.settleInput, VEHICLE_STEP, ground);
      scale(body.velocity, SETTLE_VELOCITY_KEPT);
      scale(body.angularVelocity, SETTLE_VELOCITY_KEPT);
    }
    // At rest, tires deflected as the equilibrium left them.
    zero(body.velocity);
    zero(body.angularVelocity);
    zero(body.acceleration);
    this.drivetrain.reset(0);
    this.aids.reset();
    const brake = clamp(options.brake ?? 0, 0, 1);
    this.brakes.reset();
    for (let i = 0; i < 4; i++) this.brakes.pressure[i] = brake;
    this.brakes.update(brake, false, 0);
    if (speed > 0) {
      // A moving start: rolling freely at the speed, tires undeflected.
      vehicleToWorldVector(body.orientation, { x: speed, y: 0, z: 0 }, body.velocity);
      this.drivetrain.reset(speed);
      this.resetTires();
    }
    this.copyInput(this.settleInput, 0, 0, brake);
    this.record(0, 0, 0);
  }

  /** Advances the car by one step (see the module doc) and returns its state. */
  step(input: Readonly<DriverInput>, dt: number, ground: GroundQuery): VehicleState {
    const p = this.params;
    const body = this.body;
    const st = this.state;
    const R = p.rollingRadius;
    const carcassLong = p.tireCarcassStiffnessLong;
    const carcassLat = p.tireCarcassStiffnessLat;
    const tau = p.lowSpeedSlipDampingTime;

    // 1. Input.
    const steer = clamp(input.steer, -1, 1);
    const throttle = clamp(input.throttle, 0, 1);
    const brake = clamp(input.brake, 0, 1);
    const roadWheelAngle = steer * p.maxRoadWheelAngle;

    // 2, 3. Contacts and suspension forces.
    body.clearForces();
    this.suspension.measure(body, ground);
    this.suspension.applyForces(body);

    // 4. Tire forces.
    const up = vehicleToWorldVector(body.orientation, UP_VEHICLE, this.upWorld);
    for (let i = 0; i < 4; i++) {
      const c = this.suspension.corners[i as 0];
      const setup = this.chassis.corners[i as 0];
      const w = st.wheels[i as 0];
      const slip = this.slip[i as 0];
      const lengths = this.lengths[i as 0];
      const tire = this.tires[i as 0];
      const steerAngle = i < 2 ? roadWheelAngle : 0;
      // Wheel frame in the road plane.
      const d = this.dirVehicle;
      d.x = Math.cos(steerAngle);
      d.y = Math.sin(steerAngle);
      d.z = 0;
      const f = vehicleToWorldVector(body.orientation, d, this.forward);
      const n = c.inContact ? c.normal : up;
      const along = f.x * n.x + f.y * n.y + f.z * n.z;
      f.x -= along * n.x;
      f.y -= along * n.y;
      f.z -= along * n.z;
      const fl = Math.hypot(f.x, f.y, f.z);
      f.x /= fl;
      f.y /= fl;
      f.z /= fl;
      const l = this.left;
      l.x = n.y * f.z - n.z * f.y;
      l.y = n.z * f.x - n.x * f.z;
      l.z = n.x * f.y - n.y * f.x;
      // Wheel centre velocity in that frame.
      wheelCentreVehicle(setup, c.compression, this.centreVehicle);
      vehicleToWorldPosition(body.position, body.orientation, this.centreVehicle, this.centreWorld);
      const v = body.pointVelocityWorld(this.centreWorld, this.pointVelocity);
      const Vx = v.x * f.x + v.y * f.y + v.z * f.z;
      const Vy = v.x * l.x + v.y * l.y + v.z * l.z;
      const Fz = c.load;
      const Fz0 = setup.staticLoad;
      const surface = SURFACES[c.surface];
      const spin = this.drivetrain.spinRate[i] ?? 0;
      carryCarcassDeflection(slip, surface, Fz, Fz0, carcassLong, carcassLat, lengths);
      stepTireSlip(slip, Vx, Vy, spin, R, surface, Fz, Fz0, carcassLong, carcassLat, dt, lengths);
      lowSpeedSlip(slip, Vx, Vy, spin, R, surface, lengths, tau, this.damped);
      computeTireForces(surface, Fz, Fz0, this.damped.kappa, this.damped.alpha, tire);
      this.fx[i] = tire.fx;
      this.rolling[i] = tire.rollingResistance;
      this.spinDamping[i] = lowSpeedSpinDampingRate(Vx, R, carcassLong, tau, Fz);
      this.slipRatio[i] = slip.kappa;
      this.slipAngle[i] = slip.alpha;
      if (Fz > 0) {
        const F = this.force;
        F.x = f.x * tire.fx + l.x * tire.fy;
        F.y = f.y * tire.fx + l.y * tire.fy;
        F.z = f.z * tire.fx + l.z * tire.fy;
        body.addForceAtPoint(F, c.contactPoint);
      }
      w.steerAngle = steerAngle;
      w.slipRatio = slip.kappa;
      w.slipAngle = slip.alpha;
      w.load = Fz;
      w.forceLong = tire.fx;
      w.forceLat = tire.fy;
      w.frictionUse = tire.frictionUse;
      w.suspensionCompression = c.compression;
      w.inContact = c.inContact;
      w.surface = c.surface;
    }
    // Aerodynamic drag at the centre of gravity.
    const vb = body.velocity;
    const dragPerSpeed = 0.5 * AIR_DENSITY * p.dragArea * Math.hypot(vb.x, vb.y, vb.z);
    const drag = this.force;
    drag.x = -dragPerSpeed * vb.x;
    drag.y = -dragPerSpeed * vb.y;
    drag.z = -dragPerSpeed * vb.z;
    body.addForce(drag);

    // 5. Aids, then the brake pressures.
    const vVehicle = worldToVehicleVector(body.orientation, body.velocity, this.velocityVehicle);
    const aVehicle = worldToVehicleVector(
      body.orientation,
      body.acceleration,
      this.accelerationVehicle,
    );
    const aidsState = st.aids;
    this.yawRateTarget = this.intendedYawRate(vVehicle.x, roadWheelAngle);
    aidsState.abs.enabled = input.aids.abs;
    aidsState.tcs.enabled = input.aids.tcs;
    aidsState.esc.enabled = input.aids.esc;
    const s = this.sensors;
    s.dt = dt;
    this.copyInput(input, steer, throttle, brake);
    s.forwardSpeed = vVehicle.x;
    s.lateralSpeed = vVehicle.y;
    s.yawRate = body.angularVelocity.z;
    s.lateralAcceleration = aVehicle.y;
    s.longitudinalAcceleration = aVehicle.x;
    s.steeringWheelAngle = roadWheelAngle * p.steeringRatio;
    s.roadWheelAngle = roadWheelAngle;
    s.yawRateTarget = this.yawRateTarget;
    this.brakes.clearOverrides();
    this.aids.update(s, this.brakes, aidsState);
    const torqueCut = Math.max(aidsState.tcs.torqueCut, aidsState.esc.torqueCut);
    this.brakes.update(brake, input.handbrake, dt);

    // 6. Wheels and drivetrain.
    this.drivetrain.step(
      throttle,
      torqueCut,
      this.fx,
      this.rolling,
      this.brakes.torque,
      dt,
      this.spinDamping,
    );

    // 7. Body.
    body.integrate(dt);

    // 8. Record.
    this.record(roadWheelAngle, dt, 1);
    return st;
  }

  /**
   * Moves the body by `offsetWorld` (m, world frame) without changing its motion, after a step:
   * the collision query uses it to take the body back along its path to where it first touched
   * an obstacle, so it never passes through one (src/worker/world/carCollisions.ts). The state's
   * pose follows.
   */
  displaceBody(offsetWorld: Readonly<Vec3>): void {
    const p = this.body.position;
    p.x += offsetWorld.x;
    p.y += offsetWorld.y;
    p.z += offsetWorld.z;
    this.recordBody();
  }

  /**
   * Applies a contact between the body and an obstacle after a step (spec 6.3; ./collision): the
   * push out of any penetration, then the restitution and friction impulses. Sets
   * `state.collision` when the body presses on or overlaps the obstacle, and refreshes the state's pose and motion; the wheels, tires and aids see
   * the new motion from the next step.
   */
  applyContact(
    contact: Readonly<BodyContact>,
    response: Readonly<ContactResponse> = BODY_CONTACT,
    out: ContactResult = contactResult(),
  ): ContactResult {
    applyContactImpulse(this.body, contact, response, out);
    this.recordBody();
    if (out.normalImpulse > 0 || contact.depth > 0) this.state.collision = true;
    return out;
  }

  /** Forward speed of the centre of gravity, m/s, vehicle frame x. */
  private forwardSpeed(): number {
    return worldToVehicleVector(this.body.orientation, this.body.velocity, this.velocityVehicle).x;
  }

  /**
   * Intended yaw rate of the linear bicycle model, r = Vx·δ / (L + K·Vx²), capped at μ·g/|Vx| with
   * ESC's friction estimate; 0 below 1 m/s (`VehicleState.yawRateTarget`, spec 4.5).
   */
  private intendedYawRate(Vx: number, delta: number): number {
    const speed = Math.abs(Vx);
    if (speed < 1) return 0;
    const L = this.params.wheelbase;
    const r = (Vx * delta) / (L + this.understeerGradient * Vx * Vx);
    const cap = (this.state.aids.esc.frictionEstimate * GRAVITY) / speed;
    return clamp(r, -cap, cap);
  }

  private copyInput(input: Readonly<DriverInput>, steer: number, throttle: number, brake: number) {
    const to = this.state.input;
    to.steer = steer;
    to.throttle = throttle;
    to.brake = brake;
    to.handbrake = input.handbrake;
    to.aids.abs = input.aids.abs;
    to.aids.tcs = input.aids.tcs;
    to.aids.esc = input.aids.esc;
  }

  /** Body at rest (or rolling at `speed` along its heading), wheels and tires to match. */
  private setRest(speed: number): void {
    const body = this.body;
    zero(body.angularVelocity);
    zero(body.acceleration);
    vehicleToWorldVector(body.orientation, { x: speed, y: 0, z: 0 }, body.velocity);
    this.drivetrain.reset(speed);
    this.aids.reset();
    clearAidActivity(this.state.aids);
    this.resetTires();
    this.yawRateTarget = 0;
  }

  private resetTires(): void {
    for (let i = 0; i < 4; i++) {
      resetTransientSlip(this.slip[i as 0]);
      const l = this.lengths[i as 0];
      const fresh = createRelaxationLengths();
      l.sigmaX = fresh.sigmaX;
      l.sigmaY = fresh.sigmaY;
      l.sigmaX0 = fresh.sigmaX0;
      l.sigmaY0 = fresh.sigmaY0;
    }
  }

  /**
   * Fills the state from the body, wheels, drivetrain and brakes.
   *
   * @param steps 1 after a step (time and step count advance), 0 at a placement (both reset;
   *   the per-wheel loads and forces keep the values of the last step, if any)
   */
  private record(roadWheelAngle: number, dt: number, steps: 0 | 1): void {
    const p = this.params;
    const st = this.state;
    if (steps === 0) {
      st.time = 0;
      st.step = 0;
    } else {
      st.time += dt;
      st.step += 1;
    }
    this.recordBody();
    st.yawRateTarget = this.yawRateTarget;
    st.roadWheelAngle = roadWheelAngle;
    st.steeringWheelAngle = roadWheelAngle * p.steeringRatio;

    const dtSpin = steps === 0 ? 0 : dt;
    for (let i = 0; i < 4; i++) {
      const w = st.wheels[i as 0];
      const spin = this.drivetrain.spinRate[i] ?? 0;
      w.spinRate = spin;
      w.spinAngle = wrapPositive(w.spinAngle + spin * dtSpin);
      w.brakeTorque = this.brakes.torque[i] ?? 0;
      w.driveTorque = this.drivetrain.driveTorque[i] ?? 0;
      if (steps === 0) {
        // A placement: the forces of the last step (if any) no longer apply.
        const slip = this.slip[i as 0];
        w.steerAngle = 0;
        w.slipRatio = slip.kappa;
        w.slipAngle = slip.alpha;
      }
    }
    st.frontFrictionUse = this.axleFrictionUse(0);
    st.rearFrictionUse = this.axleFrictionUse(2);
    const pt = this.drivetrain.state;
    st.powertrain.engineRpm = pt.engineRpm;
    st.powertrain.engineTorque = pt.engineTorque;
    st.powertrain.gear = pt.gear;
    st.powertrain.clutch = pt.clutch;
    st.collision = false;
  }

  /** Fills the body's pose and motion into the state. */
  private recordBody(): void {
    const body = this.body;
    const st = this.state;
    copyVec3(body.position, st.position);
    copyQuat(body.orientation, st.orientation);
    copyVec3(body.velocity, st.velocityWorld);
    angularVelocityVehicleToWorld(body.orientation, body.angularVelocity, st.angularVelocityWorld);
    worldToVehicleVector(body.orientation, body.velocity, st.velocity);
    copyVec3(body.angularVelocity, st.angularVelocity);
    worldToVehicleVector(body.orientation, body.acceleration, st.acceleration);
    const v = st.velocity;
    st.speed = Math.hypot(v.x, v.y, v.z);
    const e = eulerFromOrientation(body.orientation, this.euler);
    st.heading = e.heading;
    st.pitch = e.pitch;
    st.roll = e.roll;
    st.bodySlipAngle = st.speed < 1 ? 0 : Math.atan2(v.y, Math.abs(v.x));
  }

  /** Load-weighted friction use of the axle whose left wheel is `left` (`VehicleState`). */
  private axleFrictionUse(left: 0 | 2): number {
    const a = this.tires[left];
    const b = this.tires[(left + 1) as 1 | 3];
    const loadA = this.state.wheels[left].load;
    const loadB = this.state.wheels[(left + 1) as 1 | 3].load;
    const available = a.mu * loadA + b.mu * loadB;
    if (!(available > 0)) return 0;
    const used = Math.hypot(a.fx, a.fy) + Math.hypot(b.fx, b.fy);
    return Math.min(used / available, 1);
  }
}

function scale(v: Vec3, s: number): void {
  v.x *= s;
  v.y *= s;
  v.z *= s;
}

function zero(v: Vec3): void {
  v.x = 0;
  v.y = 0;
  v.z = 0;
}

/** An angle wrapped to [0, 2π), rad. */
function wrapPositive(angle: number): number {
  const twoPi = 2 * Math.PI;
  return angle - twoPi * Math.floor(angle / twoPi);
}

/**
 * A car at a pose (level, undeflected tires, brakes released, time 0). Call `settleVehicle` to put
 * it at rest on the ground before the first step.
 *
 * @param params the car (./vehicles/sedan for the MVP)
 * @param start pose and speed
 * @param aids the driver aids: `createDriverAids(params)` (./aids/driverAids) for the car's ABS,
 *   TCS and ESC; the default, `NO_AIDS`, never intervenes
 */
export function createVehicle(
  params: Readonly<VehicleParams>,
  start: VehicleStart,
  aids: DriverAids = NO_AIDS,
): Vehicle {
  return new Vehicle(params, start, aids);
}

/**
 * Puts the car on the ground under its centre of gravity in static equilibrium: aligned with the
 * road's normal, its springs compressed and its tires deflected under the static load, or the
 * slope's load with every wheel braked (spec 11 V12 then holds from the first step, owner-review
 * R11). A start-up solve, not part of the run: it steps the car with full brakes for a few seconds
 * while damping its velocities (dynamic relaxation), then sets them to zero, starts the brakes at
 * `options.brake`, gives the car its start speed (tires then undeflected, rolling freely) and
 * resets the time to 0. Deterministic.
 */
export function settleVehicle(
  vehicle: Vehicle,
  ground: GroundQuery,
  options: SettleOptions = {},
): VehicleState {
  vehicle.settle(ground, options);
  return vehicle.state;
}

/**
 * Advances the car by one fixed step (spec 5) and returns its state (the vehicle's own object,
 * updated in place: copy or encode it before the next step if you keep it).
 *
 * @param input the driver's input (src/input), held over the step
 * @param dt step, s (`VEHICLE_STEP` in production)
 * @param ground what the suspension rays hit
 */
export function stepVehicle(
  vehicle: Vehicle,
  input: Readonly<DriverInput>,
  dt: number,
  ground: GroundQuery,
): VehicleState {
  return vehicle.step(input, dt, ground);
}
