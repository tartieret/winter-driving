# Winter Driving: technical spec (MVP)

**Status:** draft for owner review · **Date:** 2026-12-17

This spec turns the concept, the Claude Doc
[Winter driving simulator: concept](https://claude.ai/artifact/NwSoxzdzCL1U4QB7xFZTT5), into what
the MVP builds and how it is checked. It covers Phase 1 only. Decisions it takes are logged in
`docs/decisions.md` (W2 to W12); a change to anything here goes through that log
(`docs/workflow.md`, section 10).

Values marked **(calibration)** are starting points that the physics work may tune, recording each
change in `docs/owner-review.md`. Values marked **(sourced)** come from the source cited next to them
and change only with a new source and a decision log entry.

## 1. Scope

**In the MVP (Phase 1):**

- One generic mid-size front-wheel-drive sedan on winter tires, with ABS, TCS and ESC, each
  switchable in drills.
- Two surfaces: packed snow, and dry asphalt for comparison.
- Drills 1 to 7 of the concept, on a training area.
- Free drive on one fictional mountain highway, 8 to 10 km.
- Keyboard and gamepad input, mouse steering as an option.
- Coaching: live HUD, replay with telemetry, score.
- Basic audio cues (tire scrub, ABS chatter, engine) and gamepad rumble where supported.
- Disclaimer and links to ICBC guidance and DriveBC.

**Not in the MVP:** fresh snow, slush, black ice, drills 8 and 9, city hill, random events, night
and falling snow (Phase 2); other drivetrains, replay links, French, touch input, instructor mode
(Phase 3); accounts, a backend, analytics.

**Platforms:** current desktop Chrome, Edge, Firefox and Safari. Phones and tablets show a "desktop
only" notice.

## 2. Architecture

A static single-page app. Two threads:

```text
 main thread                                   physics worker
 ┌──────────────────────────────┐              ┌────────────────────────────────┐
 │ input   (keyboard, gamepad,  │  inputs at   │ fixed-step loop, 1000 Hz       │
 │          mouse) -> DriverInput├─────────────>│  vehicle model (src/physics)   │
 │ render  (Three.js, interpol.)│  display rate│  Rapier world (contacts only)  │
 │ ui      (HUD, menus, charts) │<─────────────┤  aids (ABS, TCS, ESC)          │
 │ coach   (replay, scoring)    │  snapshots   │  replay recorder               │
 │ audio   (Web Audio)          │  at 60 Hz    │  scenario runtime              │
 └──────────────────────────────┘              └────────────────────────────────┘
```

- **Physics never runs on the main thread** in the app. In tests it runs directly, without the
  worker (`CLAUDE.md`, Testing Guidelines).
- **Messages use `postMessage` with transferable buffers, not `SharedArrayBuffer`.** Shared memory
  needs cross-origin isolation headers (COOP and COEP); Netlify could set them (W13), but nothing
  needs shared memory at the snapshot rate (W8).
- **Input is sampled on the main thread** (the Gamepad API is not available in workers) and posted
  raw with a timestamp, independently of the frame rate: each key event as it is dispatched,
  stamped with the event's time, and the gamepad and mouse every 4 ms (owner review R45). The
  worker applies each sample at its timestamp plus a fixed input latency (8 ms, two worker timer
  periods, since the app posts each sample as it takes it; never later than its arrival plus the
  latency), mapped onto simulation time, and holds it until the next one; an input that arrives
  after its step has run applies from the next step and is counted (W16). The input smoothing of
  section 7 (`src/input/`) runs in the worker, once per physics step, with the simulated speed;
  the snapshots carry what it shows to the HUD.
- **The worker loop** runs on a short timer, advances as many 1 ms steps as wall-clock time
  requires, and caps the catch-up at 100 ms. If it falls behind for more than a second, the
  simulation slows down rather than skipping steps, and the HUD shows a "running slow" warning.
- **Rendering interpolates** between the two latest snapshots, one snapshot behind real time (about
  17 ms of added latency).

Module layout and contracts are those of `CLAUDE.md` (Code Organisation) and `docs/workflow.md`
(section 6). The contracts are written and merged before parallel work starts.

## 3. Conventions

- **Units:** SI everywhere (m, s, kg, N, N·m, rad). A non-SI variable carries its unit in its name
  (`speedKmh`, `steerDeg`).
- **World frame:** Three.js convention, right-handed, Y up, metres.
- **Vehicle frame:** ISO 8855, x forward, y left, z up, origin at the centre of gravity. Conversion
  between the two frames lives in one module (`src/physics/frames.ts`) and nowhere else.
- **Signs:** positive steering angle, yaw rate and lateral force turn or push the car to the left
  (ISO 8855). The normalised driver input uses the same sign: `steer = +1` is full left.
- **Driver input:** `steer` in -1..1 (steering wheel, mapped to road-wheel angle by the steering
  ratio), `throttle` 0..1, `brake` 0..1, `handbrake` boolean (not used by MVP drills), and aid
  switches `abs`, `tcs`, `esc`.
- **Determinism:** the physics uses no `Math.random` (a seeded generator where needed), no
  `Date` or `performance.now`, and iterates in a fixed order. Same inputs and same start state give
  bit-identical states on the same browser.

## 4. Vehicle model

A custom model in TypeScript (W3). Rapier provides contacts only (W4).

### 4.1 Body and suspension

- The sprung body is a 6-degree-of-freedom rigid body.
- Each corner has a spring and damper along the suspension axis. A ray (Rapier query) along that
  axis finds the road point, normal and surface under the wheel; the compression gives the spring
  and damper force, which is also the tire's vertical load `Fz` (never negative).
- Anti-roll bars add roll stiffness per axle. Weight transfer in braking, acceleration and
  cornering comes out of these forces; nothing is added by hand.
- Unsprung masses are not simulated as separate bodies in the MVP; each wheel has only its spin
  degree of freedom.

### 4.2 Tires

- **Slip definitions** (Pacejka, *Tire and Vehicle Dynamics*, 3rd ed., chapter 7): transient slip
  through relaxation lengths, which stays defined at low speed and at rest:
  - longitudinal: `σx · dκ'/dt + |Vx| · κ' = -(Vx - ω·R)`
  - lateral: `σy · dα'/dt + |Vx| · α' = -Vy`

  where `Vx` and `Vy` are the wheel centre velocity in the wheel frame, `ω` the spin rate and `R`
  the rolling radius. The relaxation length is the slip curve's local slope over the tire's
  carcass stiffness (Pacejka, chapter 7), so it depends on the surface, the load and the slip, and
  falls to a small floor at the peak; when a slide ends, the carcass unloads elastically from the
  force it held, so the stored deflection never exceeds the one at the friction limit
  (owner-review R11). Below 0.5 m/s a damping term keeps the car still on a slope with the brake
  held (V12).
- **Pure slip forces:** the Magic Formula, `F = D·sin(C·atan(B·x - E·(B·x - atan(B·x))))`, with
  one set of `B, C, E` per surface for longitudinal and one for lateral force.
- **Peak force and load sensitivity:** `D = μ(Fz)·Fz`, with
  `μ(Fz) = μ0·(1 - kμ·(Fz - Fz0)/Fz0)`, `Fz0` the static corner load and `kμ = 0.1`
  (calibration).
- **Combined slip:** normalised slip vector. With `sx = κ/κpeak` and `sy = α/αpeak`, the total force
  uses the Magic Formula at `s = |(sx, sy)|` and, up to the peak (`s ≤ 1`), is split along
  `(sx, sy)`. Past the peak the contact patch slides, and a sliding patch pushes against its slide
  velocity, which points along `(κ, α)` in the wheel frame (Pacejka, chapter 3, brush model in full
  sliding): the force direction blends from the split to `(κ, α)` with the weight
  `w = clamp(s - 1, 0, 1)`, its magnitude unchanged (W15). A locked wheel therefore gives no
  steering force, whatever its steer angle. Under pure longitudinal or pure lateral slip this
  reduces to the pure-slip curve, which a unit test checks. The result never exceeds the friction
  ellipse.
- **Aligning moment** is not modelled in the MVP (no force feedback to show it on).
- **Rolling resistance** 0.012 on dry, 0.02 on packed snow (calibration).

### 4.3 Surface parameters (`src/physics/surfaces.ts`)

| Surface     | μ0 (peak) | Longitudinal B, C, E       | Lateral (slip angle in rad)                 | Basis |
| ----------- | --------- | -------------------------- | ------------------------------------------- | ----- |
| Dry asphalt | 0.95      | 10, 1.9, 0.97 (peak κ ≈ 0.18) | C 1.3, E 0, B so the peak sits near 7°    | Longitudinal shape: MathWorks "dry tarmac" (sourced); μ0 calibrated to V1 |
| Packed snow | 0.38      | 5, 2.0, 1.0 (peak κ ≈ 0.3)   | C 1.3, E 0, B so the peak sits near 10°   | Longitudinal shape: MathWorks "snow" (sourced); μ0 from Svendenius 2007, calibrated to V2; lateral shape consistent with Shoop and Coutermarsh, SAE 2006-01-1627 (gradual rise, no drop to about 17°; owner-review R27) |

The MathWorks table gives longitudinal shapes only, so the lateral shapes and peak slip angles are
calibration values, checked against V4 to V9. The peak friction of packed snow on winter tires sits
in 0.36 to 0.41 (Svendenius 2007, brush-model fits to winter-tire measurements on snow); the final
value is the one that meets V2. Each value in the file carries its source in a comment.

### 4.4 Vehicle parameters (`src/physics/vehicles/sedan.ts`)

A generic car, not a real model (no brand). Starting values, all calibration:

| Parameter                              | Value                         |
| -------------------------------------- | ----------------------------- |
| Mass with driver                       | 1450 kg                       |
| Yaw inertia                            | 2400 kg·m²                    |
| Wheelbase, track front/rear            | 2.70 m, 1.57 m / 1.56 m       |
| Centre of gravity height               | 0.55 m                        |
| Static front axle load                 | 61 %                          |
| Tire 215/55 R17, rolling radius        | 0.33 m                        |
| Wheel spin inertia (incl. driveline)   | 1.2 kg·m² front, 0.9 rear     |
| Suspension natural frequency, damping  | 1.4 Hz front, 1.6 Hz rear, ζ 0.3 |
| Roll stiffness split                   | 60 % front                    |
| Steering ratio, max road-wheel angle   | 15:1, 35°                     |
| Engine peak torque                     | 200 N·m at 4000 rpm, 6500 rpm limit |
| Gearbox                                | 6-speed automatic, fixed shift schedule, launch clutch, no torque converter |
| Differential                           | open, front                   |
| Brake torque max per wheel             | 1700 N·m front, 750 N·m rear  |
| Drag area Cd·A                         | 0.65 m²                       |

### 4.5 Driver aids (`src/physics/aids/`)

Aids act only through brake pressure per wheel and engine torque, as a real car's do. Each reports
its activity in the vehicle state for the HUD lights and telemetry.

- **ABS:** per wheel, a pressure modulator with build, hold and release phases driven by wheel
  slip and wheel deceleration, cycling at 5 to 15 Hz so it pulses. It targets the slip just below
  the surface's peak. Brake pressure has a finite build and release rate (calibration: full
  pressure in 0.15 s).
- **TCS:** when a driven wheel's slip exceeds a threshold (calibration: 0.15 on snow), it brakes
  that wheel and cuts engine torque.
- **ESC:** compares the yaw rate with the intended yaw rate from a linear bicycle model,
  `r_target = Vx·δ / (L + K·Vx²)`, capped at `μ·g/Vx` with `μ` the car's own estimate from recent
  peak use (not the true surface value). Against oversteer it brakes the outer front wheel; against
  understeer the inner rear, and cuts torque (Transport Canada, Electronic Stability Control).
  While the driver brakes, against oversteer it also releases the inner rear wheel's brake. It
  also acts on a body slip angle above a threshold (calibration: 6°). While the body slip grows
  with the tail out past 35 % of that threshold (a slide, not a steady corner), it acts on it from
  there and drops a demand that would add rotation (van Zanten, SAE 2000-01-1633: body slip and its
  rate come first). Its yaw rate dead band is narrower against oversteer than against understeer
  (calibration, owner-review R21 and R27).
- **Off means off.** With an aid switched off, nothing replaces it.

## 5. Simulation loop

- **Fixed step of 1 ms (1000 Hz)**, semi-implicit Euler for the body and the wheel spin (W3). The
  transient slip states use the exact solution of their linear equations over the step, with the
  step's velocities and spin held (unconditionally stable, exact for a step change in slip). The concept's floor of 500 Hz is kept as a margin: if the reference
  laptop cannot hold 1000 Hz, the step may move to 2 ms by a decision log entry, after V11 to V13
  pass at that step.
- **Budget:** one step costs under 0.1 ms on average on the reference laptop (section 10), so the
  physics uses under 10 % of a core.
- **Order within a step:** read input, compute contacts, suspension forces, tire forces, aids,
  integrate wheels, integrate body, record.

## 6. World and scenarios

### 6.1 Format (`src/scenarios/types.ts`)

A scenario is data:

- **Road:** a centreline as a sequence of segments (straight, constant radius, clothoid transition),
  each with length, grade, bank and width. A builder turns it into the render mesh and the Rapier
  collider.
- **Terrain:** a heightfield around the road, generated from a seed, with snowbanks along the edge.
- **Surface patches:** surface type by station range and lateral offset along the road (the whole
  road is one patch in the MVP, except drill 1).
- **Objects:** cones, a stopped car, guard rails, each a static Rapier collider.
- **Start state:** position on the road, speed, gear, aid switches.
- **Run rules:** time limit, end conditions (stopped, crossed a line, left the road, collision),
  and the scoring criteria of section 8. A "crossed a line" condition may carry a heading
  tolerance, so a car sliding over the line sideways or tail first does not meet it (R29, R42).
  A "left the road" condition is met when every wheel centre is past the paved edges or ends; it
  may instead ask for any one wheel, and may add a margin past the edge in metres, so a drill can
  fail on a wheel reaching the snowbank (R42). Without these options the rule is unchanged.

A drill never applies a force, a grip change or an input of its own to the car (Product Rule 1):
it sets speed, surface and geometry, and the physics does the rest.

### 6.2 Contents

- **Training area:** a flat pad, a 100 m radius curve, a lane-change lane, and an 8 % grade, all
  packed snow, with a dry strip for drill 1. Drills 1 to 7 of the concept run there.
- **Mountain highway:** fictional, 8 to 10 km, two lanes, grades up to 7 %, curves from 150 m to
  600 m radius, one bridge, shaded corners (visual only in the MVP: the surface stays packed
  snow). Not modelled on a real road.

### 6.3 Collisions

Rapier holds static colliders for the road, terrain and objects. The car's body is a Rapier
kinematic body moved by the vehicle model each step; contacts between it and static colliders
produce an impulse in the vehicle model (simple restitution and friction). A collision ends a drill
run; in free drive the car stops and can reset.

## 7. Input

All smoothing happens in `src/input/` and is visible on the HUD (Product Rule 2). Default values
are calibration values; changes are recorded in `docs/owner-review.md`.

- **Gamepad:** left stick steers, right trigger throttle, left trigger brake. Dead zone 0.05,
  response curve `y = sign(x)·|x|^1.5`. Steering wheel rate limited to 720°/s at the wheel (about
  48°/s at the road wheels).
- **Keyboard:** arrows or WASD. Steering ramps toward the held direction and returns to centre at a
  set rate; the range shrinks with speed (full lock below 20 km/h, 25 % of lock at 100 km/h).
  Throttle and brake reach full in 0.5 s; Shift caps both at 50 %.
- **Mouse (optional):** horizontal position maps linearly to steering, with the centre marked.
- **Bindings** are remappable and stored in `localStorage`.
- **No auto counter-steer and no stability help** outside the car's ABS, TCS and ESC.

## 8. Coaching

### 8.1 Live

- Grip meter per tire: the share of available friction in use, `|F|/(μ·Fz)`, shown as a bar and a
  colour (the bar length carries the information, so it reads without colour).
- ABS, TCS and ESC lights when they act.
- Top-down inset showing heading against direction of travel.
- Steering wheel angle and pedal positions.
- Drill prompts, off in free drive: a bar at the bottom of the view with the drill's goal and what
  to do and when as each part starts, then a short cue at each action point ("Brake now: press hard
  and hold.", "ease off", "look and steer where you want to go"); owner-review R58.

### 8.2 Events

The coach detects, from the vehicle state:

- **Skid onset:** front axle friction use above 0.95 with yaw rate under the bicycle-model target
  by more than 20 % (front-wheel skid), or body slip angle above 4° and growing (rear-wheel skid).
- **Driver reaction:** the first input change after onset, classified as correct or not per drill
  (section 8.4).
- **Recovery:** body slip angle back under 2° and both axles under 0.9 friction use.
- **Overcorrection:** a second skid in the opposite direction within 3 s of recovery.
- **Pumping:** brake released and reapplied more than once within 2 s during an ABS stop.

Thresholds are calibration values.

### 8.3 Replay and telemetry

- The worker records the driver input every step and a full state snapshot at 60 Hz (W6).
- Replay plays the snapshots back (scrub, slow motion, chase and top-down cameras). It does not
  re-simulate, so a replay always matches what the driver saw.
- The telemetry strip shows speed, steering, throttle, brake, front and rear slip angle, yaw rate
  against target, and aid activity, with markers at the events of 8.2.
- Drills overlay a reference input trace, recorded once by the developers and stored with the
  drill, one per drill part (`DrillPart.referenceTrace`). In the MVP the traces come from the
  test suite's scripted correct-technique drivers; a skid-course driver re-records them in the
  beta (R48).
- The last replay of each drill and the best score are kept in IndexedDB; settings and scores in
  `localStorage`.

### 8.4 Score

Out of 100, per run. Weights (calibration, ranked as the concept requires, outcome lowest):

| Component         | Weight | Measure                                                        |
| ----------------- | ------ | -------------------------------------------------------------- |
| Correct technique | 30     | Per drill: no pumping with ABS, brake released in a rear skid, steering toward the intended path, no added lock in understeer |
| Prevention        | 25     | Speed against the drill's safe speed; following distance where relevant |
| Reaction time     | 15     | Skid onset to first correct input                              |
| Smoothness        | 15     | Rate and size of steering and pedal changes                    |
| Overcorrection    | 10     | Size of any secondary skid                                     |
| Outcome           | 5      | Stayed on the road, stopped short of the obstacle              |

A run that ends failed (a hit, off the road, stopped short, the time limit) scores at most 60 in
every drill, so it never outranks finishing (owner-review R51); a drill of several parts that
fails scores at most 60 too, whatever the mean of its parts. The components stay as computed, and
the post-run screen says what the run would have scored.

### 8.5 Coaching text

Every message follows the official technique and cites its source in a comment next to the
string: ICBC *Learn to Drive Smart* (rear-wheel skid, ABS use), Transport Canada (ESC), Canada
Safety Council (do not pump ABS), Manitoba Public Insurance skid control (straighten the wheels as
the car straightens). See the Sources list of the concept. All strings sit in one module
(`src/ui/strings.ts`) so a French version can be added later (W10).

## 9. Rendering and audio

- **Three.js with the WebGL renderer** (W2). WebGPU is not used in the MVP.
- Low-poly style, snow-covered terrain, partly covered road markings, distance fog. Visual quality
  is secondary to frame-rate stability.
- **Later: photorealistic graphics** (#108, owner request). The MVP keeps the light look, but its
  rendering must not block the upgrade: materials are built in one module per object type, surfaces
  keep their type from scenario data to the mesh, and cost stays behind the quality presets.
- **Cameras:** driver (default, since the technique is "look where you want to go"), chase,
  top-down for replay. Field of view adjustable.
- **Quality presets** (low, medium, high) change shadows, draw distance, pixel ratio, and the
  detail of materials and lighting (#108: physically based ground and sky light at medium and
  high, snow sparkle at high, colour-only ground at low; owner review R52), and the cost of the
  car's and the roadside objects' materials and meshes (#108, owner review R53), how far the
  tire tracks in snow last and how much snow spray the wheels throw (#108, owner review R54),
  and the sky and image quality (#108, owner review R56: clouds at medium and high, distant
  mountains on every preset, bloom and SMAA anti-aliasing at high), never the physics. Tracks
  and spray are drawn from the render state and never read back.
- **Audio** (Web Audio): tire scrub driven by friction use, ABS chatter driven by ABS phase, engine
  note from rpm. Assets ship in the build.
- **Rumble** (Gamepad API `vibrationActuator`, where the browser supports it) on ABS activity and
  wheelspin.

## 10. Performance and size

- **Reference laptop:** a five-year-old laptop with integrated graphics (Intel Iris Xe class or
  equivalent), 1920x1080. The lead picks a concrete machine for driver tests and records it.
- **Frame rate:** 60 fps on the reference laptop at the medium preset, on the mountain highway.
  Main-thread work under 12 ms per frame.
- **Physics:** real time at 1000 Hz with under 10 % of a core (section 5).
- **Download:** under 10 MB compressed for the first drill, including Rapier's WebAssembly. Nothing
  is loaded from a CDN at runtime (`docs/workflow.md`, section 8).
- **Low frame rate warning** when the display rate stays under 30 fps for 5 s.

## 11. Validation targets

The validation suite (`tests/validation/`) runs each manoeuvre on the model directly, at the
production step, with a scripted input, and checks the result. Each test cites its source in a
comment. A range is never widened without a source and a decision log entry.

| ID  | Manoeuvre                                                    | Target                                                         | Basis |
| --- | ------------------------------------------------------------ | -------------------------------------------------------------- | ----- |
| V1  | Dry asphalt, ABS on, full brake from 100 km/h to 0           | 42 to 48 m                                                     | Sourced: Auto Bild 2024 winter tire test, dry braking 100 to 0 km/h, 43.0 to 46.4 m across winter tires |
| V2  | Packed snow, ABS on, full brake from 50 km/h to 0            | 27 to 33 m                                                     | Sourced: same test, snow braking 50 to 0 km/h, 29.1 to 30.9 m |
| V3  | Same stop from 50 km/h on dry and on snow                    | Snow distance 2 to 3.5 times dry                               | Derived from V1 and V2; ICBC asks for at least twice the normal braking distance |
| V4  | Packed snow, ABS off, full brake from 50 km/h, steering 90° at the wheel once all four wheels are locked (W15) | Heading change under 3° from the steering input to the stop (locked wheels do not steer) | Combined slip; ICBC, Canada Safety Council |
| V5  | Same as V4 with ABS on, the steering applied at the same time after the pedal as in V4 | Heading change over 15°, and the car's path bends toward the steering | Combined slip; Canada Safety Council (ABS keeps steering) |
| V6  | Steady state on a 100 m radius, speed raised slowly, ESC off | Max lateral acceleration 0.30 to 0.40 g on snow, 0.80 to 0.95 g on dry | Derived from μ of section 4.3 and V1 |
| V7  | Same as V6 on snow                                           | Front axle saturates first: understeer gradient positive, front friction use reaches 1 before rear | FWD sedan with 61 % front load (Milliken, *Race Car Vehicle Dynamics*); concept drill 5 |
| V8  | Snow, 100 m radius, steady at 0.25 g, ESC off, steering held still, throttle lifted in 0.1 s (ISO 9816 power-off in a turn, adapted to snow) | The car tucks in: ISO 9816 yaw velocity ratio at 1 s after the lift above 1, and the body slip grows in the tail-out direction, both more than in a control run that holds the throttle. With brake 0.2 to 0.5 added in the same 0.1 s (ISO 7975 braking in a turn), the largest tail-out body slip within 2 s is larger than with the lift alone (W18) | ISO 9816 (method and characteristic values); ISO 7975; weight transfer onto the front axle (lift), combined slip at the braked rear tires (brake); ICBC skid causes (braking while steering, sudden speed change). No measured lift-off magnitude on packed snow found, so no magnitude is asserted (W18) |
| V9  | Same as V8's braked run with brake 0.3, ESC on | Body slip angle stays under 3°; ESC braking on the outer front wheel; with each brake level, no more body slip than ESC off (within 0.05°) | Transport Canada, Electronic Stability Control |
| V10 | Snow, 8 % grade, start from rest                             | Gentle throttle (0.3) with TCS on: moves off; full throttle with TCS off: front slip over 0.3, and with the road wheels at 5° from 3 s (ESC off) a heading change per metre travelled under 85 % of that at gentle throttle with TCS on and at full throttle with TCS on (W17) | Concept drill 4; derived (`tan θ ≤ μ·front load share`); combined slip, friction ellipse (4.2; Pacejka, ch. 4); ICBC Learn to Drive Smart, ch. 8 ("Accelerate gently"); no drop past the peak on packed snow (Shoop, CRREL 93-9, 1993; Svendenius 2007, sect. 2.3) |
| V11 | Any 60 s scripted run, twice                                 | Bit-identical final state                                      | Product Rule 4 |
| V12 | Snow, 8 % grade, brake 0.5 held, 60 s                        | Drift under 1 cm, speed under 1 mm/s throughout                | Numerics |
| V13 | Same 30 s scripted run with the same input samples delivered at 30 fps and at 144 fps | Same trajectory within 1 cm (same input samples, only their delivery differs) | Product Rule 4; W16 |

V2 and V1 come from a European magazine test on prepared test tracks with current premium and
mid-range tires; real BC roads vary more. They anchor the model to measured data; the closed beta
(section 12) checks the feel. Phase 2 adds black ice with ICBC's "up to 10 times the normal
distance".

Sources:

- [Auto Bild winter tire test 2024, as reported by tyrereviews.com](https://tyrereviews.com/Article/2024-Auto-Bild-Winter-Tyre-Test.htm)
- [J. Svendenius, *Validation of the Brush Model towards VTI-measurement data recorded in Arjeplog 2006*, Lund University, TFRT-7617, 2007](https://lup.lub.lu.se/search/files/4590032/8627412.pdf)
- [MathWorks, Tire-Road Interaction (Magic Formula), typical coefficients](https://www.mathworks.com/help/sdl/ref/tireroadinteractionmagicformula.html)
- H. B. Pacejka, *Tire and Vehicle Dynamics*, 3rd ed., Butterworth-Heinemann, 2012
- W. F. Milliken and D. L. Milliken, *Race Car Vehicle Dynamics*, SAE, 1995
- The ICBC, Transport Canada, Canada Safety Council and Manitoba Public Insurance sources listed in
  the concept

## 12. Testing beyond the validation suite

- **Unit tests** (Vitest) for the tire model, slip definitions, frames, aids, input mapping,
  scoring and event detection.
- **Browser smoke tests** (Playwright): the app loads, a drill starts and ends with a score, the
  worker runs, no console errors, nothing fetched from another origin.
- **Release QA** (`docs/release-qa.md`) for feel, keyboard and gamepad use, and weak-laptop
  performance.
- **Closed beta** before public launch, with drivers who have taken a skid-control course (concept,
  launch gate). Their feedback can change calibration values only through the decision log.

## 13. Privacy, storage and hosting

- No accounts, cookies, analytics or error tracking in the MVP (W9). The app makes no request to
  another origin.
- Settings, scores and replays stay in the browser (`localStorage`, IndexedDB), with a "clear my
  data" button.
- **Hosting:** Netlify, deployed from the release branch `release/web` (W13, W14), with its headers (Content Security Policy) in
  `netlify.toml`. Creating the Netlify site needs the owner's account.
- The disclaimer (practice aid, not instruction or certification) shows on first launch and stays
  reachable from the menu, with links to ICBC winter driving guidance and DriveBC.

## 14. Open questions for the owner

1. Hosting: decided, Netlify (W13).
2. The closed beta: who, and how many drivers?
3. French at launch, or in Phase 3 as the concept plans?
