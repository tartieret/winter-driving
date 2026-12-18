# Validation suite

The tests here check the vehicle model against the targets of `docs/spec.md`, section 11 (V1 to
V13). Each runs a scripted manoeuvre on the model directly, at the production step (1 ms), without
the worker, rendering or Rapier, and makes no network call (`CLAUDE.md`, Testing Guidelines). The
exceptions are V11 and V13 (`determinism.test.ts`) and the step-cost benchmark
(`physicsBudget.test.ts`), which are about the worker loop and the Rapier world themselves.

`npm test` runs them with the unit tests (`vitest.config.ts` includes `tests/validation/**`).

## The harness (`harness/`)

Import everything from `./harness`.

- **Worlds** (`worlds.ts`): `flatPad(surface)`, `circlePad(surface, radius = 100)` (a level pad
  with a circle to follow, the car starting on it, tangent, turning left by default) and
  `grade(surface, riseOverRun = 0.08)` (climbing in the start direction). Analytic ground planes,
  no Rapier. The car starts at the origin facing world -Z.
- **Inputs** (`inputs.ts`): `timeline(phases, aids)`. A phase starts at a time (`at`), on a
  condition (`when`, such as `speedAtMost(v)`), or both, and ramps the channels it sets (`steer`,
  `throttle`, `brake`) from their current values over `ramp` seconds. Phases start in order.
  `steerForSteeringWheelDeg` and `steerForRoadWheelAngle` convert angles to the normalised steer.
  `AIDS_ON` and `AIDS_OFF` are the aid switches.
- **Test driver** (`driver.ts`): `pathDriver({ path, base, speed?, release? })` holds the car on a
  path (the circle) with a closed-loop steering law, and optionally a target speed with the
  throttle. It exists for the constant-radius runs only and is never shipped: the app never steers
  for the driver (Product Rule 2). `release` makes it let go and hold the steering wheel still
  (the fixed-steer convention of the lift-off test, V8 and V9); `releaseRamp` then moves the pedals
  from the driver's last values to the base input over that time ("throttle lifted in 0.1 s"). The
  driver needs about 10 s to settle on the circle: act on the car (lift, brake) only once it is
  steady, and check that it is (`liftOff.test.ts`), or the result measures the driver's correction
  instead of the car.
- **Runner** (`runner.ts`): `runManoeuvre({ world, input, speed?, aids?, startBrake?, duration,
  until?, recordEvery?, probes? })` builds the sedan, settles it on the ground, gives it its start
  speed and steps it. `aids` takes the `DriverAids` object (ABS, TCS and ESC once #15 to #17 merge;
  until then the vehicle's default, which never intervenes); the switches come from the input. It
  returns the vehicle and a `Trace`.
- **Trace** (`trace.ts`): the time series (position, heading, speed, velocities, accelerations,
  yaw rate, body slip, friction use per axle, road-wheel angle, and the input held from each
  sample on). `probes` add channels, such as one wheel's load, or ABS activity as 0 or 1.
- **Worker runs** (`workerRun.ts`), for the targets about the worker loop rather than the model
  alone (V11 and V13) and for the step-cost benchmark: `drivePadScenario()` (a 200 m wide test road
  with a dry start, packed snow, a grade and a few objects), `scriptedDrive(t, out)` (a continuous
  60 s driver that brings ABS, TCS and ESC into play), and `runThroughLoop({ scenario, seconds, fps,
  sampleHz?, tickRhythm? })`, which runs the real `PhysicsLoop` on a fake clock and sends the
  driver's input at a frame rate through its `input` message: one sample per frame, or with
  `sampleHz` every sample taken since the last frame, each with its own timestamp. These use Rapier and the loop; the other tests do
  not.
- **Scenario drives** (`scenarioDrive.ts`): `driveScenario({ scenario, input, duration, until?,
  onStep? })` steps the car in a scenario's Rapier world with its collisions and run rules, the
  input reading the state every step (closed loop); `RoadPath(geometry, offset)` is a road as a
  path for the test driver, and `holdSpeed(target, aids)` holds a speed with throttle and brake.
  Used by `trainingArea.test.ts`.
- **Metrics** (`metrics.ts`): `stoppingDistance`, `headingChange`, `displacementFrom`,
  `maxLateralAcceleration`, `centripetalAcceleration`, `maxBodySlip`, `firstTimeAbsAtLeast`,
  `axleSaturation`, `understeerGradient`, `drift`, `maxTrajectoryDeviation`, `linearFit`. Each is
  unit-tested on synthetic data in `harness/metrics.test.ts`.

## Adding a validation test

One file per target or per group of close targets, named after the manoeuvre
(`straightLineStop.test.ts`, `steadyStateCircle.test.ts`), with the V-number in the test name.

1. **Cite the source in a comment** above the test: the spec row (`docs/spec.md`, section 11, V2),
   and the source it names, with the figure the range comes from ("Auto Bild 2024 winter tire
   test, snow braking 50 to 0 km/h, 29.1 to 30.9 m"). A range comes from the spec; it is never
   widened without a source and a decision log entry (spec 11).
2. **Script the manoeuvre** with a world, a timeline (or the test driver) and the aids, as the spec
   row describes it. Trigger an action on the car's state rather than on a guessed time when the
   target is stated at a speed ("brake when the speed reaches 50 km/h": start a little faster and
   use `when: speedAtMost(v)`).
3. **Measure with the metrics**, not ad hoc loops, so the measurement itself is tested. Add a
   metric to `metrics.ts` with its synthetic test if none fits.
4. **Print the measured value** with `process.stdout.write` (Vitest hides `console.log` for passing
   tests), so a run shows where the model sits inside its range.
5. **Keep it fast**: a step costs a few microseconds; record every 10th step (`recordEvery: 10`)
   for long runs unless the metric needs every step. Stop a run with `until` when the manoeuvre is
   over.

`straightLineStop.test.ts` is a worked example.
