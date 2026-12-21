# Owner review

Decisions the lead took under delegated authority, and issues parked at a hard stop, for the product
owner to review from the project's integration branch (see `docs/workflow.md`, sections 1 and 10).
An entry ships when `main` is merged into `release/web`, the release branch (W14).

Entries are numbered R1, R2, ... across projects; blocked issues are B1, B2, ...

**How to review.** For each entry, keep it, or say what to change: the lead turns the change into
an issue or a follow-up PR. Once reviewed, mark the entry "Reviewed" with the date and the outcome,
and remove the `owner-review` label from its PR. Don't delete entries.

**Entry format.**

```markdown
### R1. Title

**Status:** Confirmed by delegation, pending owner review · **Date:** YYYY-MM-DD · **Issue:** #N ·
**PR:** #N

- **Decided:** what was decided, in plain words.
- **Alternatives:** what else was considered.
- **Why:** the reason.
- **Where:** files, decision log entry.
- **To reverse:** what it takes to undo it.
```

## Pending review

### R1. Axle friction use is load-weighted

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #4 ·
**PR:** #64

- **Decided:** the "front axle friction use" that spec 8.2 uses for skid onset (and its rear
  counterpart) is the axle's total tire force over its total available friction,
  (|F_L| + |F_R|) / (μ(Fz_L)·Fz_L + μ(Fz_R)·Fz_R).
- **Alternatives:** the higher of the two wheels' friction use; the mean of the two.
- **Why:** in a corner the inner wheel carries little load and saturates first. Taking the higher
  wheel would report a front-wheel skid while the axle still has grip, and coach the driver too
  early.
- **Where:** `src/physics/types.ts` (`frontFrictionUse`, `rearFrictionUse`); the vehicle model
  computes it.
- **To reverse:** change the definition there and in the model; the coach thresholds (0.95, 0.9)
  may need recalibrating.

### R2. The technique checks a drill can score

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #6 ·
**PR:** #69

- **Decided:** the "Correct technique" part of the score (spec 8.4) is a list of named checks that
  each drill picks from: brake progressively (drill 1), gentle throttle when pulling away (1, 4),
  press and hold the brake with ABS (2), do not pump ABS (2), steer around the obstacle (2), ease
  off a locked brake to steer with ABS off (3), ease off in a skid (5 to 7), no added steering in
  understeer (5), brake released in a rear-wheel skid (6), look and steer where you want to go
  (6, 7), straighten the wheels as the car straightens (7).
- **Alternatives:** only the four checks spec 8.4 names (no pumping, brake released in a rear skid,
  steering toward the intended path, no added lock in understeer), which leave drills 1, 3 and 4
  without a technique check; free-form checks written per drill.
- **Why:** each drill scores the technique it teaches, in the official wording (ICBC Learn to Drive
  Smart, Canada Safety Council, Manitoba Public Insurance), and the scoring (#46) has a fixed list
  to implement and test.
- **Where:** `src/scenarios/types.ts` (`TECHNIQUE_CHECK_IDS`); the scoring implements them.
- **To reverse:** edit the list; the validator and the drills that use a removed check follow.

### R3. Replay snapshots stored in single precision

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #7 ·
**PR:** #75

- **Decided:** the replay record stores its 60 Hz state snapshots with 32-bit floats (about 7
  significant digits), and the driver inputs of every step rounded to 1/32767 (steering) and
  1/65535 (pedals). A 90 s drill run takes about 2.8 MB.
- **Alternatives:** full 64-bit snapshots, exact but about 5.5 MB for 90 s, over the 5 MB budget of
  issue #7; 64-bit with compression, which would need an asynchronous decoder or a new dependency.
- **Why:** the replay never re-simulates (W6): what single precision rounds is what the replay and
  the telemetry strip draw, and the rounding (0.1 mm at 1 km, microseconds of time) is far below
  what a driver can see. The record keeps a flag for 64-bit snapshots, which the determinism tests
  use. The input rounding (3e-5 of full travel) is below what a gamepad or the keyboard ramp can
  resolve, so the worker loop (#20) feeds the rounded input (`quantiseInput`) to the physics and
  records that same value: the recorded input is exactly the one the car used, and re-simulating a
  record from its inputs reproduces its 64-bit snapshots exactly.
- **Where:** `src/coach/replay.ts` (`encodeReplay`, `snapshotPrecision`).
- **To reverse:** make 64-bit the default in `encodeReplay` and raise the size budget, or reduce
  the snapshot rate.

### R4. Keyboard and gamepad smoothing rates the spec does not set

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #26 ·
**PR:** #76

- **Decided:** keyboard steering ramps from centre to the current range in 0.75 s and returns to
  centre in 0.4 s from it, both capped at 720°/s at the steering wheel (the gamepad's limit), so a
  return from full lock at parking speed takes 0.73 s. The range shrinks linearly with speed
  between 20 km/h (full lock) and 100 km/h (25 %). Keyboard pedals reach full in 0.5 s (spec) and
  release from full in 0.2 s. On the gamepad, the dead zone (0.05, rescaled so the output still
  runs from 0 to 1) and the `|x|^1.5` curve apply to the stick and both triggers; only steering is
  rate limited, the triggers are not ramped. The device used last drives the car, switched on a
  change, never on a held value: the gamepad takes over when a stick or trigger value differs by
  more than 0.01 (after dead zone and curve) from its value when the keyboard took over (so a slow
  squeeze counts at any frame rate, and a stick resting off centre does not), the keyboard when a
  driving key is newly pressed. The steering continues from its current value without a jump; the gamepad
  pedals are not ramped, so a switch to a trigger sets the pedal to the trigger's value at once.
  Only pads with the browser's standard mapping are used, and the gamepad reads neutral while the
  page is unfocused or hidden. Default keys: arrows or WASD (physical positions, so
  ZQSD on an AZERTY keyboard), Shift for the 50 % cap; gamepad left stick, right trigger
  throttle, left trigger brake.
- **Alternatives:** steering rates in absolute units (the same wheel speed at every speed, so the
  small high-speed range would be reached almost at once); a pedal release as slow as the apply
  (0.5 s), which delays easing off the brake in a skid; the curve on the stick only.
- **Why:** range-relative ramps keep the keyboard equally fine at every speed; the 720°/s cap keeps
  the keyboard no faster than a gamepad; a quick release lets the driver ease off as the coaching
  asks; the curve on the triggers gives finer control at light pressure for progressive braking.
- **Where:** `src/input/tuning.ts` (`INPUT_TUNING`, every value in one place), `src/input/bindings.ts`
  (`DEFAULT_BINDINGS`).
- **To reverse:** change the values there; `src/input/mapping.test.ts` states the expected timings.

### R5. Look of the scene and the generic sedan

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #28 ·
**PR:** #77

- **Decided:** an overcast winter look: pale blue-grey sky with fog of the same colour, white snow,
  a soft sky light plus a high sun from the front left that casts shadows at the medium and high
  presets. The car is a generic low-poly four-door sedan in a muted red (so it stands out on snow),
  dark tinted glass, black tires with grey rims and a bar across each rim so wheel spin is visible,
  pale headlights and red tail lights. No logo or brand shape. Presets: low (no sun shadows but a
  soft dark contact shadow under the car, 300 m draw distance, pixel ratio 1), medium (shadows,
  600 m, up to 1.5), high (sharper shadows, 1200 m, up to 2); medium is the default. The fog starts
  at 60 m on every preset, so a preset only changes where the fog becomes opaque.
- **Alternatives:** a white or silver car (hard to see on snow); a clear blue sky (less typical of
  snowfall conditions); a loaded 3D model file (adds an asset and a licence to track).
- **Why:** a readable car against snow, a calm low-poly style that holds the frame rate (spec 9,
  10), and nothing to license (W11).
- **Where:** `src/render/scene.ts` (`SCENE_COLOURS`), `src/render/sedan.ts` (`SEDAN_COLOURS`,
  body shape), `src/render/quality.ts` (`QUALITY_PRESETS`).
- **To reverse:** change the colour constants, the body profile or the preset table; nothing else
  depends on them.

### R6. Floor on the friction coefficient under extreme load

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #10 ·
**PR:** #79

- **Decided:** the load-sensitive friction coefficient μ(Fz) = μ0·(1 - kμ·(Fz - Fz0)/Fz0) of spec
  4.2 never drops below 10% of μ0. With kμ = 0.1 the linear law only gets there at about 10 times
  the static corner load, which a car on the road never reaches; the floor only stops a numerical
  spike (a crash, a bad ray cast) from flipping the sign of the grip.
- **How the peak force behaves with load:** the peak force is D = μ(Fz)·Fz. Under the spec's linear
  law it grows with load up to about 5.5 times the static load (D about 3.0 μ0 times the static
  load), then falls as the load rises further, down to μ0 times the static load at 10 times the
  static load. There the floor takes over and D grows again in proportion to the load (1.2 μ0 times
  the static load at 12 times). That shape comes from the spec's law, not from this decision, and
  sits far outside normal driving (a car on the road stays below about 2 times the static load).
- **Alternatives:** no floor (μ turns negative past 11 times the static load and the tire would push
  the wrong way); a floor at 0; clamping the load at 5.5 times the static load in the μ law, so the
  peak force never drops as the load rises.
- **Why:** keeps the tire model well defined for any input without changing any load the car sees
  in normal driving. A floor at 0 would leave a tire with zero grip at a large load, which is no
  more physical and makes friction use undefined.
- **Where:** `src/physics/tire.ts` (`MU_FLOOR_FRACTION`, `frictionCoefficient`).
- **To reverse:** change `MU_FLOOR_FRACTION`; no other code depends on its value.

### R7. Sedan parameters the spec does not set

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #12 ·
**PR:** #80

- **Decided:** starting values, all calibration, for what spec 4.4 leaves open: roll inertia
  550 kg·m²; pitch inertia 2200 kg·m² (below the spec's 2400 kg·m² yaw inertia, as measured on
  most cars, and close enough to mass times the two axle distances that the front and rear still
  ride near their own frequencies); total roll stiffness 100 kN·m/rad (a roll gradient near 5° per
  g with the roll centres at ground level, see R8), split 60 % front as the spec sets, with
  anti-roll bars making up what the springs lack; suspension travel 0.20 m from full droop to the
  bump stop, with a bump stop 10 times the spring rate. For the drivetrain issue (#13): torque
  curve 120 N·m at 1000 rpm rising to the spec's 200 N·m at 4000 rpm and 165 N·m at 6500 rpm; gear
  ratios 4.46, 2.51, 1.56, 1.14, 0.85, 0.67 with a 3.32 final drive (about 55 km/h at the limiter
  in first); idle 800 rpm; shifts up at 5800 rpm and down at 1500 rpm, each shift cutting drive for
  0.3 s; engine inertia 0.15 kg·m²; engine braking with the throttle closed of 15 N·m at idle
  rising to 45 N·m at the limiter; a launch clutch that starts to take up drive at 1000 rpm and
  holds its full 300 N·m by 1800 rpm. The spec's front wheel inertia of 1.2 kg·m² "incl.
  driveline" is taken as the wheel, tire, brake and half-shaft alone: the engine, reflected
  through the gearbox, adds about 33 kg·m² at the front axle in first and under 1 kg·m² in sixth,
  so no single value fits every gear. The drivetrain (#13) adds it through the engaged gear, so
  wheel spin and lock-up on snow depend on the gear, as in a real car.
- **Alternatives:** a stiffer roll setup (flatter, more nervous on snow); softer (more body roll
  than a typical sedan); taller or shorter gearing; a fixed wheel inertia including an average
  engine share (wrong in every gear but one); a softer or later launch clutch (slower pull-away);
  longer shifts.
- **Why:** values typical of a mid-size front-drive sedan, consistent with the spec's numbers, to
  be tuned against the validation targets.
- **Where:** `src/physics/vehicles/sedan.ts` (fields described in `src/physics/vehicles/params.ts`).
- **To reverse:** change the values in that file; the tests derive their expectations from them.

### R8. Suspension load acts along the road normal at the contact point

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #12 ·
**PR:** #80

- **Decided:** each corner's compression is measured along the suspension axis (spec 4.1), and the
  resulting load pushes on the body at the tire's contact point, along the road's normal, as the
  ground's reaction does through the wheel and its links. With the tire forces applied at the same
  point, the roll and pitch centres sit at ground level: the suspension links move no load
  themselves (no geometric load transfer) and do not lift or squat the body under cornering or
  braking forces (no jacking). All load transfer goes through the springs, dampers and anti-roll
  bars, so the body leans a little more, and settles a little later, than on a car with raised
  roll centres. The 100 kN·m/rad roll stiffness of R7 was chosen on that basis. A ground hit at
  more than about 72° to the suspension axis (a curb face or a snowbank wall) does not count as
  a contact: the car's collider handles those.
- **Alternatives:** push along the body's own tilted suspension axis. When the body rolls or
  pitches relative to the road, that adds a sideways push nobody applied (about 8 % of the
  cornering force at 0.3 g). Or model roll centre heights (link geometry), which the spec does not
  give.
- **Why:** correct physics for a simple model: the road's reaction is what loads the car; weight
  transfer then matches the textbook steady-state values within 1 %, and the front axle takes the
  spec's 60 % of the roll moment directly.
- **Where:** `src/physics/suspension.ts` (`applyForces`, `MIN_CONTACT_COSINE`).
- **To reverse:** apply the force along the body's z axis at the hardpoint in `applyForces`.

### R9. Look of the roads and terrain

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #29 ·
**PR:** #81

- **Decided:** roads are marked as a BC two-lane highway: a dashed yellow centre line (3 m dashes,
  6 m gaps) and solid white edge lines 0.3 m inside each edge, all 12 cm wide. The 3 m / 6 m
  centre line follows the Alberta Highway Pavement Marking Guide (2003, broken yellow centre line
  on rural two-lane highways) and the Ontario Traffic Manual Book 11; in Ontario 3 m / 9 m is the
  rural pattern for white lane lines between lanes of the same direction, not for the centre line.
  The BC MoTI Manual of Standard Traffic Signs and Pavement Markings (section 7.2.2) could not be
  read from this environment, so the owner should confirm against it; those guides also give
  10 cm lines, so 12 cm may be slightly wide. On packed snow the
  road is pale grey-white with darker packed wheel tracks in each lane, and the paint shows only
  in patches where the snow cover is thin; on dry asphalt it is dark grey with clear markings and
  a little drifted snow along the edges. The ground beside the road stays at the road's level for
  4 m, with a snowbank (its height comes from the scenario) between about 0.4 m and 3.6 m from the
  edge, then rolls up or down by up to 4 m over the next 16 m (seeded, so the same scenario always
  has the same hills). Under a bridge the ground drops 8 m. The terrain is flat-shaded low-poly
  snow. All textures are generated in code, nothing to license. Where the terrain of one road
  reaches over another road (two roads side by side, the legs of a switchback), it is clamped to
  stay at least 0.1 m under that road's surface and rises from its edge no steeper than 1 in 1, so
  it never shows through a road or becomes a hidden bump for the collider. Known gaps for #18 and
  the highway issue (#44): under a bridge the ground drops right at the paved edge, so the deck
  shows as a sheet with an open side, and there is no terrain beyond station 0 or the road's end.
- **Alternatives:** fully white snow roads with no visible markings (no lane cue for the driver);
  clear markings on snow (unrealistic, and suggests more grip than there is); image textures (an
  asset and a licence to track); a rectangular terrain grid (too many vertices for the 10 km
  highway).
- **Why:** partly covered markings are what spec 9 asks for and what drivers see in BC winters;
  the wheel tracks give a lane cue on snow; the flat zone and snowbank keep the edge readable and
  the terrain never rises into the road.
- **Where:** `src/render/roadMesh.ts` (`ROAD_COLOURS`, `MARKING_PERIOD`, `DASH_LENGTH`,
  `LINE_WIDTH`), `src/scenarios/terrain.ts` (`TERRAIN_RELIEF`, `FLAT_DISTANCE`, `RELIEF_RAMP`,
  `SNOWBANK_PROFILE`, `BRIDGE_DROP`, `ROAD_CLEARANCE`, `ROAD_CLAMP_SLOPE`, `ROAD_CLAMP_REACH`).
- **To reverse:** change those constants; the terrain shape also changes the collider (#18), so
  physics tests that drive off the road may need new expected values.

### R10. Cameras: placement, field of view and chase lag

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #30 ·
**PR:** #82

- **Decided:** the driver camera (the default) sits at the driver's eye in the left seat, 1.2 m
  above the ground, 0.37 m left of the centreline and 1.45 m behind the front axle. It is fixed in
  the car, looks along the car's heading and follows its pitch (nose dive under braking shows),
  but never its roll, so the horizon stays level. The view shows the hood, no dashboard or pillars.
  The chase camera sits 6 m behind and 2.2 m above the car, looks at the car, and its heading lags
  the car's by a 0.2 s time constant, so a skid shows as the car turning in the frame; its
  distance does not lag. The top-down camera is 28 m above the car, does not turn with it (world
  north up), so the car's yaw stays visible in a replay. Vertical field of view: 60 degrees for
  the driver and chase views, 50 for top-down, adjustable from 40 to 90, remembered per camera.
- **Alternatives:** a driver camera that rolls with the body (more literal, more likely to cause
  motion sickness); a chase camera that also lags in distance (the car drifts away at speed); a
  top-down view that turns with the car (hides the yaw the replay is meant to show); a fixed
  field of view.
- **Why:** spec 9 sets the three cameras and an adjustable field of view; a level horizon and
  modest lag are the usual comfort choices in driving games and simulators.
- **Where:** `src/render/cameras.ts` (constants at the top).
- **To reverse:** change the constants; the camera tests check frames and directions, not the
  values.

### R12. Drivetrain and brake behaviour the spec does not set

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #13 ·
**PR:** #86

- **Decided:**
  - **Shift schedule.** The automatic shifts up at 3000 rpm with the throttle closed, rising
    linearly to 5800 rpm at full throttle, and down at 1500 rpm with the throttle closed, rising to
    3000 rpm at full throttle (kickdown). Every upshift lands at least 5 % above the new gear's
    downshift point at the same throttle, so it never hunts at a steady speed; the gearbox refuses
    a schedule that breaks this. It can skip gears (a stop in sixth goes straight to first).
  - **Minimum time in gear.** At a steady pedal the gearbox does not reverse a shift within 5 s
    (no 1-2-1-2 cycling on a climb), unless the engine would drop below 1500 rpm or pass 5800 rpm.
    Moving the pedal by more than 0.1 since the shift lifts the hold, so a kickdown answers at once.
    An upshift after a downshift made while braking is never held (the car slowed, it was not a
    load), so rolling down a hill after braking does not wait 5 s in a low gear.
  - **Road speed for the schedule** comes from the undriven (rear) wheels, as a modern gearbox
    reads it from the ABS wheel speed sensors. Spinning the front wheels on snow therefore does not
    upshift: the engine runs into its limiter instead. The speed it reads never falls faster than
    1.2 g, so wheels locking under the brake do not read as the car stopping. While all four wheels
    are stopped or locked (ABS off), there is no road speed to read: the gearbox holds its gear
    until a stop at 1.2 g from the last speed it read would be over, and only then selects first.
  - **Over-rev guard.** A downshift is refused if, at the speed of the fastest wheel, it would put
    the engine past the upshift point. Rear wheels locked by the handbrake (or slowed by ABS or ESC)
    can then no longer drop the box to first while the fronts still roll at speed. The same guard
    refuses a kickdown while the fronts spin on snow (a lower gear would only spin them more).
  - **During a shift** (0.3 s, R7) no drive reaches the wheels, and the gearbox brings the engine
    speed smoothly to the new gear's speed, never past the 6500 rpm limit. Before the clutch locks
    at the end, it checks the gear again: if the front wheels would put the engine past the upshift
    point, it shifts up instead. The engine therefore never runs past the limit, whatever the
    wheels do.
  - **Engine throttle map.** Part throttle gives a share of the full-throttle torque that is larger
    at low engine speed and smaller at high speed, as in a real engine: share = θ / (θ + (1 - θ)·n /
    4000 rpm). At 0.3 pedal that is about 60 % of full torque at 1200 rpm (about 75 N·m), 30 % at
    4000 rpm and 22 % at 6000 rpm. The closed-throttle drag fades out in the same proportion. This
    is what lets the sedan pull away up an 8 % grade at 0.3 pedal (spec 11 V10), which needs about
    32 N·m at the crank in first. An idle governor opens the throttle over the 100 rpm below idle, so the engine never
    stalls. The rev limiter fades the torque out over the 100 rpm below 6500 rpm instead of a hard
    cut, so the engine settles there instead of bouncing.
  - **Engine torque cut** (TCS, ESC) removes combustion torque only: a full cut at full throttle
    gives no drive and no extra engine braking, and never stalls the engine.
  - **Launch clutch.** Its capacity follows engine speed (R7: from 1000 rpm, full at 1800 rpm),
    with both speeds raised by up to 2000 rpm at full pedal, as an automatic's launch map does: a
    0.3-pedal launch takes up drive near 1800 rpm, a full-throttle launch near 3500 rpm, close to
    the torque peak. It slips at that capacity and locks once engine and gearbox speeds meet, so a
    gentle launch on snow takes up drive without flaring the front wheels. A locked clutch also
    holds on the gearbox input speed (the same 1000 to 1800 rpm ramp), so rolling in gear it stays
    locked whatever the pedal. Rolling in gear with the clutch open and the engine below the
    gearbox speed (after a wheel lock opened it, or coasting off from rest), the gearbox
    rev-matches: it brings the engine up to the gearbox speed over 0.3 s, as in a shift, and then
    locks. Releasing the brake after a four-wheel lock therefore frees the front wheels as fast as
    the rear ones. A driven wheel its brake holds stays held through the lock.
  - **Brakes** release at the same rate as they build (full to zero in 0.15 s). The handbrake adds
    1200 N·m to each rear wheel at once (not used by MVP drills).
- **Alternatives:** shift points on engine speed alone, without throttle (sluggish when cruising or
  late when accelerating); road speed from the driven wheels (on snow the box shifted 1-2-1-2 every
  second while the wheels spun and gripped in turn); part throttle linear in the pedal (the car
  could not pull away up an 8 % grade at 0.3 pedal, and a full-throttle launch locked near
  1360 rpm); a clutch on engine speed alone (it stayed open after a wheel lock until the next
  shift); a clutch that closes on the gearbox speed while slipping (after a four-wheel lock on snow
  the tires had to drag the idling engine up, and the fronts stayed locked for up to 1 s after the
  brake was released; a gentle launch flared the fronts as it locked); a gearbox that reads the
  locked wheels as the car stopping (it dropped to first, then over-revved the engine on
  release); an upshift allowed only when the new gear can still accelerate the car (needs a load
  estimate; the throttle map already stops cycling on 7 to 8 % grades, and the hold covers the
  rest); a hard rev limiter cut; a torque cut that also closes the throttle (adds engine braking
  on snow when TCS acts); faster brake release than build.
- **Why:** typical behaviour of a front-drive automatic, kept simple, with no gear hunting that a
  driver would notice or that would upset a drill. All values are calibration, to be tuned against
  the validation targets.
- **Where:** `src/physics/drivetrain.ts`, `src/physics/brakes.ts`, schedule values in
  `src/physics/vehicles/sedan.ts` (fields in `src/physics/vehicles/params.ts`).
- **To reverse:** change the values in those files; the tests derive their expectations from them.

### R13. Rapier world: object sizes, ground only for the wheels, surface by triangle

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #18 ·
**PR:** #84

- **Decided:** Rapier `@dimforge/rapier3d-compat` 0.21.0 (pinned; W4 chose Rapier) adds about
  1.65 MB gzip to the worker (4.4 MB raw: the WebAssembly is embedded as text, no CDN), well
  inside the 10 MB budget of spec 10. The wheel rays see only the road and the terrain: a wheel
  never climbs onto a cone, a stopped car or a guard rail (the car body meets those, #19). The
  objects are typical real sizes: a 71 cm highway cone (18 cm base radius), a stopped car as a
  4.8 x 1.85 x 1.45 m box, a guard rail 0.75 m high and 0.2 m thick as a chain of boxes at most
  2 m long; each sits flat on the road, following its grade and bank. A wheel reports the
  surface of the road triangle under it, the same one the renderer paints: exact at the start and
  end of a patch (the mesh has a row there), but across the road a patch edge follows the mesh's
  triangles (columns every 1/8 of the width) unless it lies on a column already (the centreline,
  the quarter lines and the edges do). A wheel on the road/terrain seam never loses the ground:
  a hit counts up to 1 mm past a triangle's edge (an absolute distance, so it holds 13 km from
  the origin as well as at it), and a hit Rapier names on the wrong side of the seam is looked
  up in the other ground mesh. Known gap, for #19 and the renderer: a guard rail placed past the
  paved edge stands on the road's plane extended, not on the terrain (the tiny scenario's rail,
  1 m past the edge, has its foot inside the snowbank rise, so part of its 0.75 m is under the
  snow). Harmless for the wheels, which ignore objects; #19 (the car body meeting the rail) and
  whoever draws the rail should place it on the terrain height, or both keep the road plane, so
  the collider and the picture agree.
- **Alternatives:** the patch looked up from the exact station and offset of the hit (exact, but
  the physics could then disagree with what the driver sees by up to half a column); wheel rays
  that also hit objects (a car would drive up a guard rail); Rapier's non-compat package (the
  WebAssembly as a separate file, somewhat smaller, but loaded with a fetch and a bundler
  plugin).
- **Why:** what the driver sees is what the tires feel; objects are obstacles, not ground.
- **Where:** `src/worker/world/objects.ts` (`CONE_SIZE`, `STOPPED_CAR_SIZE`, `GUARD_RAIL_SIZE`,
  `GUARD_RAIL_PIECE`), `src/worker/world/rapierWorld.ts` (`GROUP_GROUND`, `RapierGround`).
- **To reverse:** change the size constants; for exact lateral patch edges, have drill data put
  patch edges on mesh columns, or look the patch up from the hit's station and offset.

### R14. What the browser stores, and how it degrades

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #50 ·
**PR:** #83

- **Decided:** settings (quality preset, field of view per camera, control bindings, master volume,
  disclaimer acknowledged) and the best score of each drill go to `localStorage`, under keys that
  start with `winter-driving:v1:`; the last replay of each drill goes to IndexedDB (database
  `winter-driving`). Everything read back is validated; bad or old-version data is ignored and the
  defaults used, field by field for the settings. The default master volume is 0.8. A replay larger
  than 20 MB (about 11 minutes of driving) is not stored. When the browser blocks storage (private
  mode) or its quota is full, the app keeps the data for the session only and says so to the
  caller, which can tell the driver. "Clear my data" removes every `winter-driving:` key, of any
  version, and deletes the database.
- **Alternatives:** best scores in IndexedDB with the replays (spec 8.3 names both places);
  migrating old-version data instead of ignoring it; resetting all settings when one field is bad.
- **Why:** scores are tiny and needed at startup, which `localStorage` reads synchronously; spec 13
  puts scores in `localStorage`. Nothing is stored yet, so there is nothing to migrate: a future
  format change can add a migration. Field-by-field fallback keeps a driver's other choices when one
  value goes bad. The volume default leaves headroom below full scale; 20 MB covers any drill with a
  wide margin while bounding what one record can take.
- **Where:** `src/ui/storage.ts`, `src/ui/idb.ts`.
- **To reverse:** change `DEFAULT_AUDIO_VOLUME` or `MAX_STORED_REPLAY_BYTES`, or move the scores
  to IndexedDB in `src/ui/storage.ts` (and bump `STORAGE_VERSION`).

### R11. Tire relaxation lengths and low-speed damping

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #11 ·
**PR:** #85

- **Decided:** the tire is a carcass spring (400 kN/m fore and aft, 250 kN/m sideways) in series
  with a contact patch that follows the surface's slip curve. The relaxation lengths follow as the
  slip curve's slope over the carcass stiffness (Pacejka, 3rd ed., chapter 7; MF-Tyre and MF-Swift
  derive theirs the same way), so they depend on the surface, the load and the slip: on dry
  asphalt at the static load 0.20 m long and 0.46 m lateral for a front tire (0.13 and 0.30 m
  rear, within the usual 0.1 to 0.3 m and 0.3 to 0.6 m), about 5 times shorter on packed snow
  (0.04 and 0.13 m front), and falling to 2 mm at the peak of the curve, where the contact patch
  slides. When a slide ends (a locked wheel as the car stops, a car that stops sliding sideways),
  the carcass unloads elastically from the force it held. Below 0.5 m/s a damper of time constant
  0.02 s beside the carcass fades in (fully on at rest, off from 0.5 m/s, MF-Tyre's cosine fade),
  acting through the tire model so it can never give more grip than the friction ellipse or push
  the slip past the peak. The slip ratio is kept between -1 (a wheel locked rolling forward) and 5,
  the slip angle within ±90°.
- **What it does:** the tire stores at most its deflection at the friction limit (about 1 cm fore
  and aft on dry asphalt, 4 mm on snow), so when a slide ends the car rocks back by about that
  much, as a real car does at the end of a hard stop. In the quarter car tests (front corner, flat
  ground) the rebound after a locked-wheel stop is about 0.08 m/s over 5 mm on snow and 0.22 m/s
  over 1.4 cm on dry asphalt, and after a sideways slide 0.11 m/s over 9 mm on snow and 0.27 to
  0.34 m/s over 2 to 3 cm on dry; with one fixed relaxation length it was 1 to 3 m/s over 0.2 to
  0.9 m. The tests bound the rebound by the carcass energy at the friction limit (speed under
  μ·Fz/√(Cc·m), travel under twice μ·Fz/Cc), plus 0.13 m/s on snow and 0.35 m/s on dry. The
  5 cm/s first asked for would need a damping time near 0.2 s (an overdamped release creeps back
  at about μ·Fz/(τ·Cc)), ten times the present one and the limit at which a free wheel chatters
  with an explicit spin update, and a tire far more damped than a real one. On packed snow and an 8 % grade, a car held on half brake sags 1.2 mm
  downhill onto its tires (spec V12 allows 1 cm), at up to about 2 cm/s for a moment, and is below
  1 mm/s within about 0.5 s. Spec V12 asks for under 1 mm/s throughout: the validation scenario
  (#24) should start the car settled, with its tire deflections preloaded to the slope load (the
  slope force over the carcass stiffness), or V12 needs a decision log change.
- **Integration:** the slip states use the exact solution of their linear equations over the step
  (spec 5), not the semi-implicit Euler that W3 names for everything: it is unconditionally stable
  however short the relaxation length gets, and exact for a step change in slip. The body and the
  wheel spin stay on semi-implicit Euler. W3 in `docs/decisions.md` needs a superseding note.
- **Alternatives:** one relaxation length per tire for every surface (then the tire on snow is a 5
  times softer spring that stores the whole slide and throws the car back at 1 to 3 m/s); capping
  the stored slip at the peak only (halves the rebound, but still stores about 3 times the real
  deflection on snow); a stronger damping (less rebound, but a free wheel chatters from about
  0.021 s rear and 0.028 s front with an explicit spin update, unless the wheel model (#13)
  integrates the damping implicitly);
  a damping force added outside the tire model (could exceed the available grip, a hidden help); a
  slip ratio bound of 10 (only changes how much wheel spin at walking pace the HUD shows).
- **Why:** the carcass stiffness is the tire property the relaxation length comes from; with it
  the tire is the same spring on every surface and the energy it gives back is physical. The
  damping is close to the largest that an explicit spin update takes without chatter.
- **Where:** `src/physics/vehicles/sedan.ts` (`tireCarcassStiffnessLong`,
  `tireCarcassStiffnessLat`, `lowSpeedSlipDampingTime`), `src/physics/slip.ts` (`SIGMA_MIN`,
  `KAPPA_MAX`, `LOW_SPEED_DAMPING_SPEED`).
- **To reverse:** change the values there; `src/physics/slip.test.ts` checks the relaxation
  lengths, the settling on a slope, the rebound after a slide and the chatter margin.

### R15. Assembled car: steering, wheel frame, settled start and behaviour the spec does not set

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #14 ·
**PR:** #87

- **Decided:**
  - **Steering.** Both front wheels turn by the same angle, steer × 35° (no Ackermann geometry);
    the steering wheel turns 15 times as far, ±525° at full lock (spec 4.4).
  - **Tire frame and forces.** Each tire's frame lies in the road plane under it: x along the
    wheel's heading projected onto the road, y to its left. The slips come from the wheel centre's
    velocity in that frame (spec 4.2); the tire force acts at the contact point, in the road plane
    (with the load, R8).
  - **Aerodynamic drag** acts at the centre of gravity against the motion, ½·ρ·Cd·A·v² with
    ρ = 1.225 kg/m³ (sea level, 15 °C) and Cd·A = 0.65 m² (spec 4.4). No lift.
  - **Carcass deflection across load changes.** When the load or the surface under a tire changes,
    its slip states are rescaled so its deflection, and so its force, carries over (a carcass at a
    given deflection pushes the same whatever the load); if the new load cannot hold that force,
    the tire slides at its peak. This removes the creep a swinging load caused on a braked car on a
    slope (PR #85 review), in its small-slip, linear form.
  - **Low-speed tire damping on the wheel spin** is integrated implicitly (the wheel update adds
    dt times the damper rate to the wheel's inertia for the step). At the 2 ms fallback step a
    free rear wheel otherwise flipped its spin every step; now it settles at 1 and 2 ms alike. The
    damping time stays 0.02 s (R11).
  - **Settled start.** `settleVehicle` stands the car on the road under it, aligned with the road,
    and lets it sink onto its springs and tires with every wheel braked, damping its velocities
    each step for 3 s (a start-up solve, never applied during a run). It then sets every velocity
    to zero, starts the brakes at the pressure the run asks for, and gives the car its start speed
    (a moving start rolls freely with undeflected tires). On an 8 % snow grade with the brake at
    0.5 the car then holds still from the first step: in the test, under 1 µm/s and 1 µm over 60 s
    (spec 11 V12: under 1 mm/s throughout, under 1 cm). This is the preloaded start R11 asked for.
  - **Gear changes after a long lock** (amends R12, "During a shift"). The gearbox re-checks the
    gear every step of a shift, not only at its end, and moves the engine toward the new gear's
    speed but never past the upshift point at the current pedal (the limiter in sixth). After a
    four-wheel lock of 2 to 4 s on snow, released with the throttle closed, the engine now stays at
    or under 3000 rpm; before, it flared to between 3100 and 4700 rpm.
  - **Yaw rate target** (spec 4.5, `VehicleState.yawRateTarget`). The understeer gradient K of
    the linear bicycle model is computed from the car: each axle's cornering stiffness at its
    static load on dry asphalt. With the same tire on every corner and the load sensitivity
    referred to each corner's own static load (spec 4.2), that gives K = 0. ESC's friction estimate
    starts at 1.0 until ESC (#17) measures its own.
- **Observation for calibration (V7, not changed here):** the assembled car understeers, but only
  a little in the linear range. On dry asphalt at a fixed steering input, the steer beyond the
  geometric angle L/R grows by about 0.07°/g between 0.1 and 0.35 g and 0.23°/g between 0.35 and
  0.55 g. The understeer comes from the front drive force and load transfer, not from the axles'
  cornering stiffness (see the yaw rate target above). If V7 or the driver tests want more, the
  levers are: refer the load sensitivity to one nominal tire load instead of each corner's static
  load (the heavier front tires then have less grip per newton), or give the front and rear tires
  different lateral shapes. Both are spec 4.2 and 4.3 changes for the validation issue.
- **Still open:** the second half of spec 11 V10 (full throttle with TCS off accelerates less than
  gentle throttle on an 8 % snow grade) does not hold without TCS: after 8 s, 8.4 m/s at full
  throttle against 6.2 m/s at 0.3. It belongs with TCS (#16) or a tire calibration.
- **Alternatives:** Ackermann steering (no driver would notice at drill speeds; adds a geometry
  parameter); tire velocities at the contact point (a body roll rate would then show as lateral
  slip); scaling the damping time with the step instead of an implicit update (halves the damping
  at 2 ms); starting runs from an undeflected tire (the car sags onto its tires at about 2 cm/s,
  failing V12's "throughout").
- **Why:** each follows the spec where it speaks and the simplest physical model where it does not;
  none adds grip or acts on the car during a run.
- **Where:** `src/physics/vehicle.ts` (`AIR_DENSITY`, `INITIAL_FRICTION_ESTIMATE`,
  `understeerGradient`, `settleVehicle`), `src/physics/slip.ts` (`carryCarcassDeflection`,
  `lowSpeedSpinDampingRate`), `src/physics/drivetrain.ts` (shifting branch of `Drivetrain.step`).
- **To reverse:** change them there; `src/physics/vehicle.test.ts`, `slip.test.ts` and
  `drivetrain.test.ts` check each behaviour.

### R16. Physics worker: snapshot schedule, running-slow flag, recording cap and start details

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #20 ·
**PR:** #89

- **Decided:**
  - **Snapshots on a simulation-time grid.** The worker posts a snapshot at step 0, at the first
    step of every 1/60 s of simulation time (steps 17, 34, 50, 67, ..., exactly 60 per 1000 steps)
    and at the last step of a run. The replay record holds the same states, so a replay shows
    exactly what the driver saw, and a run of N steps holds 1 + floor(0.06·N) snapshots, plus one
    when the last step is off the grid. When the worker runs slow, fewer arrive per second of wall
    time; never more than 60 per second of simulation.
  - **Running slow.** "Behind" means the worker owed more than the 100 ms catch-up cap at a timer
    tick and dropped the excess (spec 2). The flag goes up after 1 s behind at every tick and comes
    down after 1 s without being behind, so it does not flicker at the edge. A single stall (a
    garbage collection, a hidden tab) drops time once and raises nothing.
  - **Recording cap: 10 minutes.** A run ends with reason `recordLimit` after 600,000 steps. The
    recorder keeps about 30 KB per second and decodes every snapshot once when the run ends; without
    a cap a free drive left running would grow without bound.
  - **Aid switches fixed by the drill.** When a scenario does not let the driver change the aids,
    the worker applies the scenario's switches whatever the input says. Nothing else of the input
    is changed.
  - **Start details.** The car starts with the brakes released (pedal at 0 in `settleVehicle`), and
    the start state's `gear` is not applied: the automatic gearbox picks the gear from the start
    speed.
  - **A non-finite state** stops the run with an `internal` error and no replay; only `reset` or
    `loadScenario` go on from there.
- **Alternatives:** snapshots at the wall-clock frame rate (the replay would then depend on the
  machine); a ring buffer of the last minutes for long drives (needs a replay format change); no
  cap; a hysteresis-free slow flag (flickers on a machine at the edge).
- **Why:** each keeps the run deterministic and the worker's memory bounded, and follows spec 2,
  5 and 8.3 where they speak.
- **Where:** `src/worker/stepClock.ts`, `src/worker/recorder.ts` (`isSnapshotStep`,
  `MAX_RECORDED_STEPS`), `src/worker/loop.ts`, `src/worker/placement.ts`.
- **To reverse:** change the constants or rules there; `stepClock.test.ts`, `recorder.test.ts` and
  `loop.test.ts` check each one.

### R17. How the validation suite measures a run

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #21 ·
**PR:** #88

- **Decided:** the conventions the validation tests (spec 11) measure with, which the spec does
  not set:
  - **Stopping distance** runs from the moment the brake pedal goes down to the moment the car's
    speed falls to 0.01 m/s, along the ground path of the centre of gravity. It includes the brake
    pressure build-up (0.15 s to full pressure, spec 4.5), as a driver's stop does. A stop "from
    50 km/h" starts the car 1 % faster and presses the pedal the step the speed reaches 50 km/h,
    so the brake meets the exact speed in motion rather than at a settled start.
  - **Lateral acceleration** for a peak (V6) is either the measured acceleration averaged over
    0.5 s (to take out suspension and tire vibration) or speed times yaw rate, the steady-state
    value on a circle. Both are available; a test names the one it uses.
  - **Constant-radius runs** (V6 to V9) are driven by a closed-loop test driver that steers to hold
    the 100 m circle and works the throttle to a target speed. It exists in the tests only, is
    never shipped, and only produces the driver's input (steering, pedals), as a person would. For
    the lift-off runs it lets go and holds the steering wheel still, as the standard lift-off test
    (ISO 9816) does.
  - **Understeer gradient** (V7) is the slope of the road-wheel angle beyond the geometric angle
    L/R against the lateral acceleration, on the constant-radius run (SAE J266).
- **Alternatives:** measuring the stop from full brake pressure or from the first locked or
  ABS-regulated wheel (shorter by about 2 m from 100 km/h: some magazine tests do this, and if
  Auto Bild's 43.0 to 46.4 m (V1) is measured that way, the start point should move); ending at
  exactly zero speed (the last centimetres take long and change nothing); a driver that steers
  open loop (the car would drift off the circle as the speed rises, so V6 would measure a
  different radius).
- **Why:** a driver's stop starts when the pedal goes down; the test driver is the only way to hold
  a radius while the speed rises; the two lateral acceleration measures agree on a steady circle
  and differ only in noise.
- **Where:** `tests/validation/harness/metrics.ts` (`stoppingDistance`, `maxLateralAcceleration`,
  `centripetalAcceleration`, `understeerGradient`), `tests/validation/harness/driver.ts`,
  `tests/validation/straightLineStop.test.ts`, `tests/validation/README.md`.
- **To reverse:** pass `from` to `stoppingDistance` (for instance the first sample at full
  pressure, through a probe), or change the default there; the synthetic tests in
  `harness/metrics.test.ts` pin each definition.

### R18. ABS: control cycle, reference speed and how it shares the brakes with TCS and ESC

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #15

- **Decided:**
  - **What ABS reads.** The four wheel speed sensors (speed without direction), the yaw rate sensor
    (the car has ESC; its magnitude only), the pedals and its own brake pressures, plus a nominal
    model of the car (mass, track, brake torque per unit pressure, wheel inertias, drag area), as a
    production ECU carries. It never reads the body's speed, the tire model's slip or the surface's
    friction.
  - **Reference speed** (the ABS's estimate of the car's speed). It follows the fastest wheel up at
    once (a wheel with no engine torque on it cannot turn faster than the road); a driven wheel is
    left out under throttle, and after a lift-off until it is back within 10 % of the car's speed
    (the undriven wheels, or the reference while they are slower). While every wheel is slower it
    ramps down: at most 1.2 g while no wheel is regulated and one still rolls (so it follows a car
    braking gently), and otherwise at an estimated deceleration: the braking force the wheels pass
    to the road (brake torque plus wheel inertia times wheel deceleration, over the radius; a wheel
    turning under a tenth of the reference counts as locked and its brake torque is left out, and so
    are the driven wheels left out above), plus air drag and a dry-road rolling resistance of 0.012,
    over the mass, filtered with 0.05 s and bounded to 0.05 to 1.2 g. When the fastest wheel ends
    its re-acceleration after a release, or rolls with no brake on it, a reference above it comes
    down to it. It keeps measuring while ABS is switched off. On snow the reference runs up to 1.5
    m/s low (the wheels never spin all the way back up between cycles); on dry, about 1 m/s.
  - **Turns.** The inner wheels roll slower than the outer ones by the yaw rate times the track,
    with no slip. The wheel sensors cannot tell forward from backward travel (a car sliding backward
    after a spin), so the ABS does not know which side is inner: each wheel's slip is read against
    the reference less half that spread, within ±|r|·t/(2v) of its true value (about ±4 % at 0.5
    rad/s and 10 m/s). A speed sample taken from a wheel in a turn sets the reference |r|·t above
    it, in case it is an inner wheel, so the outer wheels never read their slip low. Bringing each
    wheel to the centre line with a signed correction was tried and dropped: the sign guessed from
    the wheel speeds flips during ABS cycles and at the end of a spin, and then raises the
    reference.
  - **Control cycle per wheel** (Bosch cycle, thresholds relative to the car's estimated
    deceleration): start regulating when a wheel decelerates 1 g faster than the car with a slip
    above 0.1 (hold), or with a slip above 0.16 (λ1, release), or above 0.5 whatever; release to at
    least 60 % of the break-away pressure and until the wheel picks up 0.5 g faster than the car or
    is back under slip 0.1; hold while it re-accelerates; build at the full rate to 95 % of the
    break-away pressure, then in pulses of 3 ms build and 7 ms hold. Hand the wheel back after
    0.1 s at the full source pressure with no break-away, or under 1.5 m/s (5.4 km/h).
  - **Sharing the brakes** (settles the round-2 review of PR #87 on `src/physics/aids/hook.ts`).
    Each wheel's demand is the highest of the pedal, TCS's and ESC's requests; a pressure ceiling
    from ESC caps it below all of them. ABS regulates every wheel that has a demand, whatever its
    source, and caps it; where ESC asks for a lower release slip on a wheel, that slip replaces
    0.16. With ABS off and TCS or ESC on, each limits its own request. TCS and ESC read one
    another's and ABS's activity of the previous step.
- **Measured (50 to 0 km/h, full brake, `src/physics/aids/abs.test.ts`):** packed snow 27.98 m with
  ABS, 27.58 m without (all four wheels locked); dry asphalt 11.87 m and 11.95 m (only the rear
  wheels lock without ABS: the front brakes cannot lock the fronts on dry). ABS cycles at 5 to 15
  Hz on snow and on the dry rear wheels, from 50 and from 100 km/h (about 5.4 Hz on the dry rear
  wheels from 100 km/h, the closest to the limit); no wheel stays locked longer than 0.2 s. A 90°
  steering input one second into the snow stop turns the car more than 2.5 times as far as with
  the wheels locked. Braking gently (pedal 0.05 to 0.3 from 70 km/h, snow and dry), ABS never
  engages.
- **Still open, for the validation issue (#22):** with ABS off and the steering wheel at 90°, the
  locked car still turns about 24° on snow (spec 11 V4 wants under 3°): the combined-slip model
  leaves a locked tire about 30 % of its lateral grip. That is a tire model question (spec 4.2),
  not an ABS one.
- **Still open, ABS trade-off:** with throttle and brake pressed together (a pad, or the keyboard's
  pedal ramps overlapping), the driven wheels are left out of the deceleration estimate, since
  their brake force and the engine's torque cannot be told apart. The estimate then reads low and
  the reference high, so ABS releases early (the safe side) rather than late. A nominal engine
  torque model would narrow it.
- **Alternatives:** reading the true car speed (simpler, but an ABS that knows what a real one
  cannot would stop better than the car it models); a fixed reference slope per surface (needs μ,
  which the ABS must not know); a slope fitted between re-acceleration peaks (drifted on snow,
  where wheels rarely recover fully, and let the reference collapse); a slip-only controller
  without the deceleration thresholds (cycles slower and depends on the peak slip of the surface).
- **Why:** the textbook cycle, with thresholds that mean the same on snow and dry, regulates near
  the peak of the tire's curve without knowing where it is. The values are the ones that keep
  every wheel unlocked on snow and on dry at 50 and 100 km/h, with the cycle above 5 Hz: a
  shallower release (70 %) let the snow wheels lock for 0.2 to 0.4 s; λ1 at 0.2 or a fast build
  to 80 or 90 % let the dry rear wheels cycle at 4.4 to 4.9 Hz from 100 km/h; the slip needed to
  start a hold keeps ABS out of gentle braking, where a wheel briefly slows as its tire force
  builds.
- **Where:** `src/physics/aids/abs.ts` (the `ABS_*` constants), `src/physics/aids/driverAids.ts`
  (demand, ceiling, slip limit), the conflict rule in `src/physics/aids/hook.ts`.
- **To reverse:** change the constants or the rule there; `abs.test.ts` and `driverAids.test.ts`
  check each behaviour.

### R19. A drivable preview on the default page until the app shell

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #31
(groundwork) · **PR:** #91

- **Decided:** the default page (`/`) is a drivable preview: a start overlay that says it is an
  unvalidated preview and a practice aid, a choice of packed snow or a dry road, then free driving
  on a closed loop of about 1.4 km (two straights with a gentle S-bend, two 80 m hairpins), a
  chase camera by default, and a minimal HUD (speed, gear, steering and pedal bars showing both
  the requested and the smoothed value, ABS light). R returns to the start, C changes camera, Esc
  returns to the overlay. No drills, scoring, storage or sound.
- **Alternatives:** keep the "under construction" page until the app shell (#31) is done; show the
  preview only behind a URL flag (`/?drive`).
- **Why:** the owner asked to drive what exists as a progress check. The overlay says plainly that
  the handling is not calibrated, so nobody mistakes it for practice.
- **Where:** `src/app/preview.ts`, `src/app/previewHud.ts`, `src/app/previewScenario.ts`,
  `src/main.ts`, `src/ui/style.css`.
- **To reverse:** the app shell (#31) replaces `startPreview` in `src/main.ts`; delete `src/app/preview*`
  and `tests/e2e/preview.spec.ts`.

### R20. TCS: what it reads, its threshold, and how it splits the work between brakes and engine

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #16

- **Decided:**
  - **What TCS reads.** The four wheel speed sensors (without direction), the yaw rate sensor and
    the accelerator pedal, with the car's wheelbase and track, as a production unit sharing the ABS
    sensors does. It never reads the body's speed, the tire model's slip or the surface's friction.
  - **Reference speed.** Each front (driven) wheel is compared with the rear wheel on its own side,
    corrected for the turn: the front axle moves at sqrt(v_rear² + (yaw rate × wheelbase)²) (at
    full lock in a car park the inner front wheel rolls about 45 % faster than the rear wheel
    behind it with no spin at all). If that rear wheel is braked slower than the other rear wheel
    by more than a turn can explain (yaw rate × track), the other one is used.
  - **Threshold.** Slip 0.15 (spec 4.5), measured against the reference speed, but never against
    less than 0.5 m/s: pulling away from rest, a front wheel may run 0.075 m/s faster than the rear
    before TCS acts.
  - **Engine torque cut on the common spin.** When both front wheels spin past the threshold, a
    proportional-integral controller cuts engine torque (0.5 per m/s of excess, 4 per m) until the
    slower wheel is back at the threshold. The cut removes combustion torque only (R12).
  - **Brake on the wheel that spins more.** When one front wheel spins past the threshold and
    faster than the other by more than slip 0.05, TCS brakes it (0.3 per m/s, 2 per m, at most 60 %
    of full pressure). The brake torque comes back through the open differential as drive on the
    other wheel: the limited-slip effect on a split surface. The 0.05 band leaves an even spin to
    the engine cut, so the brakes do not hand the spin from one wheel to the other.
  - **When it acts.** Only with the accelerator pressed. Lifting the pedal or switching TCS off
    ends the cut and the brake requests at once; the brake pressure then falls at its hydraulic
    rate (full to zero in 0.15 s). ABS, when on, caps a TCS brake like any other source (R18).
  - **HUD and telemetry.** `aids.tcs.active` while it cuts torque or brakes a wheel,
    `aids.tcs.wheels` for the braked wheels, `aids.tcs.torqueCut` for the cut.
- **Measured (`src/physics/aids/tcs.test.ts`, `tests/validation/hillStart.test.ts`):**
  - Full throttle from rest on packed snow, TCS on: the largest front slip after the first second
    is 0.143 on the 8 % grade and 0.147 on the level, alike at 1 ms and 2 ms steps (issue #16
    asks under 0.25). TCS off: the front wheels spin to the tire model's bound (slip 5).
  - Spec 11 V10 (8 % snow grade, 8 s from rest): 0.3 throttle with TCS on, 26.5 m and 0.78 m/s²
    mean acceleration, TCS idle; full throttle with TCS off, 31.5 m and 1.05 m/s²; full throttle
    with TCS on, 29.1 m and 0.97 m/s².
  - Split surface (dry left, snow right), full throttle: 7.5 m/s after 2.5 s with TCS, 4.5 m/s
    without; the snow wheel takes almost all of the braking.
- **Still open, for the tire calibration (not TCS):** the second half of V10 (full throttle with
  TCS off accelerates less than 0.3) does not hold, as R15 found: the snow curve of spec 4.3
  (B 5, C 2, E 1) keeps about 91 % of its peak at full spin. The test is marked as a known
  failure. With the same curve, the 0.15 threshold sits well below the snow peak (slip 0.31) and
  also gives about 91 % of the peak, so TCS on costs a little acceleration against free spin; a
  production TCS targets close to the peak. If the tire curve changes, revisit the threshold.
- **Observation for the gearbox (R12, not changed here):** with TCS holding the front wheels at
  15 % slip on level snow at full throttle, first gear runs into the rev limiter before the
  gearbox, which reads the rear wheels, sees the upshift point; it upshifts once the limiter fades
  the drive (about 8 s, 13 m/s).
- **Alternatives:** a reference from the rear wheels corrected by 1/cos of the steering angle
  (the first version: at full lock the inner front wheel of a car whose front wheels steer by the
  same angle rolls faster than that, and read as spinning); a threshold on slip alone with no
  floor speed (undefined at rest); brakes and engine on the same error (they hand the spin from
  one front wheel to the other, at about 8 Hz with both on snow); braking both wheels for an even
  spin (wastes the drive the engine cut can remove).
- **Why:** the textbook split of a production traction control (engine for the common spin,
  brakes for the difference), with only the sensors a real car has.
- **Where:** `src/physics/aids/tcs.ts` (the `TCS_*` constants), the TCS slot in
  `src/physics/aids/driverAids.ts`.
- **To reverse:** change the constants there; `tcs.test.ts` and `hillStart.test.ts` check each
  behaviour.

### R21. ESC: intended yaw rate, friction estimate, dead bands and which wheel it brakes

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #17

- **Decided:**
  - **What ESC reads.** The yaw rate sensor, the accelerometers, the steering angle, the wheel speed
    sensors, its own brake pressures and the car's forward and lateral speed (the outputs of a
    production speed and body slip estimator), plus a nominal model of the car (wheelbase, track,
    rolling radius). It never reads the surface or its friction.
  - **Intended yaw rate:** the linear bicycle model of spec 4.5 with the car's own understeer
    gradient K, which comes out at 0 for the sedan (R15), capped at μ̂·g/Vx with ESC's estimate μ̂.
  - **Friction estimate μ̂:** the measured acceleration in the road plane over g (both
    accelerometers, filtered with 0.05 s) is a floor: μ̂ rises to it at once. While the car shows it
    is at its limit (yaw rate off the linear model by more than the dead band, or ABS or TCS acting),
    μ̂ falls toward the measured value with a 0.3 s time constant; otherwise it climbs back toward 1.0
    with 3 s. Bounds 0.1 to 1.0, start 1.0. On the snow lift-off run it comes down to about 0.34.
  - **Dead bands.** Yaw rate: 0.05 rad/s (about 2.9°/s) plus 15 % of the intended yaw rate. The
    linear model is neutral but the assembled car understeers a little (R15), and steady cornering
    below the limit (dry at 0.5 and 0.7 g, snow at 0.25 g) must never wake ESC. Body slip: 6°
    (spec 4.5), on an estimate lagged by 0.1 s to stand in for a production estimator's delay (it
    does not model that estimator's drift on low friction).
  - **Control.** Above 18 km/h, forward only. The yaw error beyond its band gives 4 of brake
    pressure per rad/s; the body slip beyond 6° gives 0.2 per degree; the two add up as one yaw
    moment demand. If it slows the car's rotation (or the body slip rule drives it), ESC brakes the
    front wheel on that side, the outer front; if it adds rotation, the rear wheel on that side, the
    inner rear, and cuts engine torque by the same share. Requests under 0.02 are dropped. With ABS
    off, ESC lowers its own request on a wheel whose slip passes 0.15 (from the wheel speed
    sensor), at 5 per second, so it does not lock the wheel it brakes.
- **Measured:** sine with dwell on dry asphalt at 80 km/h (CMVSS 126 / FMVSS No. 126 steering,
  90° to 270° at the steering wheel): with ESC off the car spins (yaw rate one second after the
  steering still 88 to 106 % of its peak); with ESC on it is 0 % at +1 s and +1.75 s (the standard
  asks at most 35 % and 20 %) and the car moves 3.2 to 3.5 m sideways at 1.07 s (at least 1.83 m).
  Lift-off with brake 0.3 on snow on the 100 m circle at 0.25 g (spec 11 V8's manoeuvre): ESC
  brakes the outer front wheel only, for about 0.27 s, and the body slip peaks at 3.9° instead of
  4.4°.
- **Still open:** spec 11 V9 (body slip under 3° with ESC on) is not met in that run, and V8 (over
  5° with ESC off) is not either: the car does not oversteer enough on a lift-off (1.7° with the
  lift alone). That is a tire and load calibration question for the validation issue (#22); ESC's
  gains can be revisited once the car oversteers as V8 asks. ESC acts on the pedal's demand only by
  raising it on one wheel: it never lowers the pedal pressure on another wheel (the ceiling the
  aids hook allows), which a production ESC may do while the driver brakes.
- **Alternatives:** a friction estimate held at the peak with a slow decay (spec 4.5's "recent peak
  use"; it leaves the target capped low after a slide on a road that grips again, and triggers
  oversteer interventions there); no dead band beyond a fixed one (intervenes in brisk normal
  cornering); braking both wheels of a side (more yaw moment, less like Transport Canada's
  description).
- **Why:** each rule is the textbook ESC that Transport Canada describes; the values are the
  smallest that keep ESC out of normal driving and pass the sine with dwell on dry.
- **Where:** `src/physics/aids/esc.ts` (the `ESC_*` constants), slot in
  `src/physics/aids/driverAids.ts` (`createDriverAids`).
- **To reverse:** change the constants there; `src/physics/aids/esc.test.ts` and
  `tests/validation/stabilityControl.test.ts` check each behaviour.

### R22. Collisions: the car's body box, bounce and friction, cones knocked away

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #19 ·
**PR:** #97

- **Decided:**
  - **The car's body is one box** 4.70 m long, 1.80 m wide, from the sills 0.22 m above the road to
    the roof at 1.42 m, the outline the renderer draws (0.95 m of overhang ahead of the front axle,
    1.05 m behind the rear one). Mirrors and rounded corners are left out. The wheels still meet
    only the ground.
  - **Bounce and friction** (estimates, calibration): restitution 0.2 (a car hitting a rigid
    barrier rebounds at a small fraction of its speed: its crumple zone takes most of the energy),
    no bounce under 1 m/s of closing speed (so a car resting or scraping on a rail does not
    chatter), and friction 0.3 between the body and the object (painted metal sliding on metal).
    So 100 km/h into a stopped car across the road leaves the car rolling back at about 20 km/h;
    a 5° graze of a guard rail at 80 km/h keeps about 95 % of the speed and turns the car along
    the rail.
  - **A cone is knocked away, not a wall:** it weighs 4.5 kg (28 in highway cones weigh 3 to
    4.5 kg), so the car loses well under 1 % of its speed, and the cone leaves the world until the
    run is reset. A stopped car and a guard rail do not move.
  - **One collision per object:** touching the same object again within 0.5 s of the last touch
    (grinding along a rail) is the same collision, for the scenario runtime's end condition (#35).
  - **The guard rail keeps the road plane** past the paved edge (R13's known gap): the collider
    stands there and the renderer should draw it there too.
- **Alternatives:** the exact car outline as a convex hull (more work, little difference for a
  drill that ends on the first contact); a stopped car that can be pushed (a 1500 kg mass, so
  hitting one would stop the car about half as hard); a static cone (a car would stop dead on a
  cone, which is wrong); no restitution (the car would stick to the wall).
- **Why:** physics first (Product Rule 1): each value is a real property of the car or the object,
  and a collision ends a drill run, so the response after the first contact matters mostly in
  free drive.
- **Where:** `src/physics/collision.ts` (`BODY_CONTACT`), `src/physics/vehicles/sedan.ts`
  (`SEDAN_BODY_BOX`), `src/worker/world/objects.ts` (`CONE_MASS`, `objectMass`),
  `src/worker/world/carCollisions.ts` (`CONTACT_MARGIN`, `COLLISION_RELEASE_TIME`).
- **To reverse:** change the constants there; `collision.test.ts` and `carCollisions.test.ts`
  check each behaviour.

### R24. Braking validation: the sliding-tire blend, and no change to μ0 or the ABS

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #22 ·
**PR:** see the issue

- **Decided:**
  - **Sliding-tire blend** (W15): the force direction turns from the normalised split to the slide
    direction between s = 1 (the peak) and s = 2 (`FULL_SLIDE_SLIP_NORM`), linearly. A locked
    wheel sits at s = 3.2 on snow and 5.6 on dry, so it is fully along its slide.
  - **No calibration of μ0 or of the ABS.** With the tire change, V1 to V5 pass with the merged
    values (`tests/validation/braking.test.ts`, at 1 ms): V1 dry 100 to 0 km/h 44.58 m (42 to 48;
    Auto Bild 43.0 to 46.4); V2 snow 50 to 0 km/h 27.79 m (27 to 33); V3 ratio 2.34 (2 to 3.5);
    V4 0.0° (under 3°); V5 35.4° and 5.7 m toward the steering (over 15°). The tire change moves
    none of V1 to V3 (straight stops have no slip angle).
  - **Stop measured from the pedal (R17 kept).** Auto Bild does not say where its measurement
    starts, so no source moves the start point.
- **Alternatives:**
  - **Snow μ0 0.36 or 0.37** (the low end of Svendenius's 0.36 to 0.41), which puts V2 inside Auto
    Bild's measured 29.1 to 30.9 m (29.30 m at 0.36, 28.62 m at 0.37). Not taken: V2's spec range
    is met at 0.38, and the lower value breaks merged tests of other issues: at 0.36 the lift-off
    run no longer wakes ESC (V8 and V9), a locked-wheel brake test and TCS's gentle launch fail;
    at 0.37 ESC makes the lift-off slip larger, not smaller. That is a calibration of ESC (#17)
    and TCS (#16) as much as of the tire, for the owner or a follow-up issue.
  - **A less efficient ABS** to lengthen V2 (the ABS runs at about 92 % of the peak on snow): it
    would make the model's ABS worse than a real one to hit a number, so no.
- **Why:** the spec targets are met without tuning; a value is tuned only when a target needs it.
- **Measured shifts in other tests** from the tire change: the lift-off run on snow (V8 and V9
  manoeuvre, `stabilityControl.test.ts`) now reaches 6.10° of body slip with ESC off (was 4.44°;
  V8 wants over 5°, so V8 is now met) and 5.93° with ESC on (was 3.92°; V9 wants under 3°, still
  not asserted), with ESC braking the outer front wheel for 1.25 s (was 0.27 s). Sine with dwell:
  the braking times move by up to 0.3 s, the criteria still hold. The ABS-off straight stops and
  V10 do not move.
- **Where:** `src/physics/tire.ts`, `tests/validation/braking.test.ts`, W15.
- **To reverse:** set `FULL_SLIDE_SLIP_NORM` very large (the old split everywhere), or change it;
  `tire.test.ts` and `braking.test.ts` (V4) show the effect.

### R23. Coach events: thresholds and how the spec's definitions are read

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #45

- **Decided:** the five events of spec 8.2 use the spec's figures (front axle friction use 0.95 and
  a yaw rate 20 % short of the target; body slip 4° and growing; recovery under 2° with both axles
  under 0.9; overcorrection within 3 s; pumping within 2 s), plus these values the spec does not
  set:
  - a front-wheel skid needs a yaw rate target of at least 0.05 rad/s (about 3°/s), so a
    straight-line stop on locked wheels is not a skid; no skid starts under 3 m/s;
  - the front axle also counts as saturated when a front wheel's normalised combined slip
    (computed from its recorded slip ratio, slip angle and surface) is 1 or more: friction use
    falls past the peak (about 0.91 for a locked wheel on dry asphalt, 0.95 on packed snow), so
    0.95 alone misses a locked front on dry asphalt and only just catches one on snow;
  - the yaw rate target is the coach's own linear bicycle model, r = Vx·δ / (L + K·Vx²), from the
    recorded forward speed and road-wheel angle and the car's wheelbase and understeer gradient
    (as in R15), without the cap at ESC's friction estimate that `VehicleState.yawRateTarget`
    carries: with the cap, a front-wheel skid would only be found with ESC off;
  - a rear-wheel skid needs the car moving forward ("growing" means larger than at the previous
    60 Hz snapshot);
  - a reaction is the first change after onset of more than 0.02 of steering travel (about 10° of
    steering wheel) or 0.1 of a pedal, compared with the input held at onset; by default it is
    correct when nothing moved the wrong way (no pedal pressed harder, no steering toward the
    skid), and a drill may give its own rule (spec 8.4);
  - an input already moving at onset (changed within the last 0.05 s: a keyboard ramp, a wheel
    being turned) is not the reaction for up to 0.7 s after onset, a driver's reaction time:
    within it, that channel is measured from the moment it stops (no change for 0.05 s) or
    reverses (from its value before the reversal), so a ramp that ends within that time is
    not "adding lock" and letting go of the turn key is the reaction. A motion still going the same
    way at 0.7 s is measured from its value then, so going on turning into an understeer (a turn
    key held to full lock, a wheel still being turned in) or pressing a pedal further reads as a
    wrong reaction, as spec 8.4 ("no added lock in understeer") and ICBC Learn to Drive Smart
    (straighten the wheels in a front-wheel skid) ask. 0.7 s is the brake reaction time of an
    alert driver to an expected signal, about 0.5 s to notice plus 0.2 s to move (Green, "How long does it take
    to stop?", Transportation Human Factors 2(3), 2000; about 1.25 s when unexpected, 1.5 s when
    surprised), so the coach does not blame the fastest driver for a motion they could not yet
    have stopped. The
    price: a driver who needs longer to notice the skid is told they added lock;
  - after a wrong first reaction the coach also reports the first correct one (spec 8.4, "skid
    onset to first correct input"), with the baselines taken again the same way but without the
    0.7 s limit (the rest of a wrong motion is measured from where it stops or reverses); a skid
    has at most these two reaction events;
  - not detected yet (follow-up): a front-wheel skid that turns into a rear-wheel skid on the
    same side stays one front skid, and two front skids in opposite turns within 3 s (an evasive
    lane change that understeers twice) count as an overcorrection;
  - a skid that swings to the other side without passing the recovery thresholds (a fishtail)
    counts as an overcorrection with 0 s since recovery;
  - pumping is the brake released (pedal at or under 0.1) and reapplied (at or over 0.3) at least
    twice within 2 s, with ABS switched on and active within the last 2 s, above 3 m/s; one event
    per two reapplications. Pumping with ABS off is not flagged (it is the technique without ABS).
- **Alternatives:** recovery required before any overcorrection, as the spec reads literally
  (misses the most common overcorrection, the fishtail, where the axles stay saturated as the tail
  swings across); a reaction threshold of 0.01 of steering (too close to keyboard ramp noise);
  counting reapplications at any brake pressure (a driver modulating gently would read as pumping);
  reading `VehicleState.yawRateTarget` (ties the coach to ESC's state); measuring every reaction
  from the input held at onset (a keyboard ramp reads as a wrong reaction 15 ms after onset);
  excusing a motion under way at onset for as long as it goes on (the coach then rewards a driver
  who keeps turning into an understeer); a grace of 0.5 s (Green's noticing time alone: blames
  the fastest driver for the 0.2 s it takes to move the hand); a grace of 1.25 s or 1.5 s (Green's
  unexpected and surprise cases: lets most of a wrong turn-in go unscored).
- **Why:** each value keeps a quiet drive, a straight ABS stop and a press-and-hold free of events,
  and finds the model's own skids (tests in `tests/validation/coachEvents.test.ts`).
- **Where:** `src/coach/events.ts` (`COACH_EVENT_THRESHOLDS`, `classifyReaction`).
- **To reverse:** change the constants or the rule there; `src/coach/events.test.ts` checks each
  threshold with a positive and a negative case.

### R25. V13: the same input samples at 30 and 144 fps, inputs applied at their timestamp

**Status:** Decided by the lead (option 1), pending owner review · **Date:** 2026-12-18 ·
**Issue:** #25 · **PR:** #99

- **Decided (W16):** V13 (spec 11) compares runs fed the same input samples, delivered at 30 and at
  144 fps, within the unchanged 1 cm. The worker applies each input at its sampling time
  (`sampledAtMs`, converted with the main thread's time origin, a new optional field of `init`)
  plus a fixed input latency, mapped onto simulation time, and never later than its arrival plus
  that latency. A late input applies from the next step and is counted (a `lateInputs` run event).
  On the V13 drive, with the driver sampled at 240 Hz and each frame posting every sample taken
  since the last one (latency 40 ms for this batched case), 30 fps with an irregular worker timer
  (stalls up to 33 ms) and 144 fps give the same run bit for bit (gap 0.0 cm, no late input). V11
  still passes, through the loop and in re-simulation.
- **Latency in the app:** 8 ms (`INPUT_LATENCY_MS`). The app posts one sample per frame in the
  same callback that takes it, so the 40 ms of the batched case would add delay for nothing (about
  half the input-to-photon time at 60 fps). The 40 ms stays as V13's parameter for a future
  sampler that batches a frame's samples (`V13_SAMPLER_LATENCY_MS`).
- **Not covered by V13 (printed by the test, as information):** V13 tests the worker's delivery
  path, not the app's input layer, which still samples once per frame: 30 fps then takes other
  samples than 144 fps (69.0 cm apart). The same input 1 ms later moves the drive by 1.9 cm. Input
  sampling independent of the frame rate is a follow-up issue that the lead opens.
- **Alternatives:** (2) sample the input at a fixed rate whatever the display rate (keyboard ramps
  from the key events' timestamps or in the worker, the gamepad polled on a timer), the follow-up;
  (3) compare paths rather than positions at the same time, which forgives a time shift but not a
  later turn-in; (4) widen the 1 cm, which would need a source; (5) keep 40 ms in the app.
- **Also decided:** the step-cost benchmark (spec 5) fails CI only above twice the 0.1 ms budget,
  since the CI runner is not the reference laptop; it prints whether the figure is under the
  0.1 ms target, so the lead reads the CI figure before merging. It measured about 19 µs per step
  as the worker runs it (model, aids, Rapier ground and collisions, recorder).
- **Where:** `src/worker/loop.ts` (`INPUT_LATENCY_MS`), `src/worker/protocol.ts`,
  `tests/validation/determinism.test.ts`, `tests/validation/physicsBudget.test.ts`,
  `tests/validation/harness/workerRun.ts`.
- **To reverse:** change `INPUT_LATENCY_MS`, or drop `timeOriginMs` from `init` in
  `src/app/preview.ts` to apply inputs on arrival; for the benchmark, change the factor in
  `physicsBudget.test.ts`.

### R26. V10: a spinning front tire on packed snow still pulls; restate "lower acceleration" as lost steering

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #24 ·
**PR:** #101

- **Found:** V10's second half as first written (full throttle with TCS off accelerates less than
  gentle throttle 0.3) does not hold: on the 8 % snow grade the car gains 1.045 m/s² at full
  throttle with TCS off, 0.967 m/s² with TCS on and 0.776 m/s² at gentle throttle (8 s runs,
  `tests/validation/hillStart.test.ts`, at 1 ms). The snow tire's curve (MathWorks snow shape,
  spec 4.3) keeps about 91 % of its peak at full spin.
- **Evidence:** measured slip curves of winter tires on packed snow show little or no drop past
  the peak, within the measured slip range (up to about 0.4):
  - Shoop, "Three Approaches to Winter Traction Testing", CRREL Report 93-9, 1993
    ([PDF](https://apps.dtic.mil/sti/pdfs/ADA276484.pdf)): summarising Domeck (1982), on
    medium-packed snow one radial snow tire "shows no initial peak and maintained a high traction
    coefficient (even increasing slightly)" at high slip (figure 3; the other two tires tested
    peak); the report's own snow test sections gave "gently decreasing" and "relatively flat"
    drive-traction curves (figures 5d, 5e) over differential speeds up to about 12 km/h.
  - Svendenius, TFRT-7617, Lund University, 2007, VTI measurements in Arjeplog (already cited in
    spec 11, [PDF](https://lup.lub.lu.se/search/files/4590032/8627412.pdf)), section 2.3: for
    winter and studded tires on snow, "no particular force peak" (braking ramps to lock-up).
  - By contrast, the friction drop at high slip is documented on ice, from frictional melting
    (Jimenez and Sandu, Tire Science and Technology 48(1), 2020,
    [PDF](https://par.nsf.gov/servlets/purl/10216180)): a Phase 2 surface, not packed snow.
  - No source covers sustained full spin (the model reaches slip ratios well over 1 here).
- **Decided:**
  - **Keep the snow curve** (no calibration): bending its post-peak shape down to pass the old
    wording would contradict the measurements above (Product Rule 1). The old wording stays as an
    `it.fails` test, as documentation with these sources, and turns red if a calibration ever
    makes it pass.
  - **Restate V10's second half** (W17, `docs/spec.md` section 11, V10 row): "full throttle with
    TCS off: front slip over 0.3, and with the road wheels at 5° from 3 s (ESC off) a heading
    change per metre travelled under 85 % of that at gentle throttle with TCS on and at full
    throttle with TCS on". Measured per metre, so a faster climb (which turns more for the same
    steering) does not flatter the result: 1.20°/m with the wheels spinning, against 1.80°/m at
    gentle throttle and 1.76°/m at full throttle with TCS on (67 % and 69 %). Basis: combined slip
    and the friction ellipse (spec 4.2; Pacejka, chapter 4): a tire spending its grip on drive has
    little left to steer with. ICBC names the same risk: "Accelerate gently. Sudden starts can send
    a vehicle into a skid or cause the wheels to spin." (Learn to Drive Smart, chapter 8,
    [PDF](https://icbc.com/assets/en/78p0sfcDF4A7jbd0zXgpB3/drivers8.pdf)). No number of the spec
    is widened.
  - **Limit, for drill 4 (#40) and free drive:** the model climbs a little faster with the wheels
    spinning, and it does not model snow polishing or digging in under a spinning tire, which on a
    real hill is what usually leaves a spinning car stuck. So drill 4 and free drive must not
    reward the time or distance of a climb, and must not teach that flooring it climbs slower or
    no faster than a gentle start. Drill 4 teaches what the sources support: spinning wheels steer
    poorly and can start a skid, so accelerate gently, and TCS keeps the wheels near their peak.
    Drill 4 adds a release-QA entry for this when it lands.
- **Alternatives:**
  - **Calibrate the snow curve's post-peak drop** (E or C, spec 4.3) to pass the old wording: no
    source supports a falling curve on packed snow, and it would also lower the locked-wheel force,
    lengthening the ABS-off stops on snow and moving the TCS and lift-off runs, with no
    measurement asking for it.
  - **Model snow polishing** (friction falling with spin time as the tire melts and polishes the
    snow into ice): a real effect, but a time- and temperature-dependent one with no source for
    its rate; a Phase 2 question with the ice surface.
  - **Drop V10's second half** and keep only the slip condition: loses the teaching point.
- **Why:** correct physics over spectacle (Product Rule 1) and teach the official technique
  (Product Rule 3), with the measurement deciding the target, not the target the curve.
- **Where:** `tests/validation/hillStart.test.ts`, W17, `docs/spec.md` section 11 (V10 row).
- **To reverse:** restore the old V10 row and calibrate the snow curve as in the first alternative
  (`src/physics/surfaces.ts`), or drop the steering half.

### R27. Handling validation: V8 not met with the sourced snow tire, and ESC against a braked lift-off

**Status:** Confirmed by delegation, pending owner review (owner question on V8 and V9 below) ·
**Date:** 2026-12-18 · **Issue:** #23 · **PR:** #102

- **Decided:**
  - **Lift from a steady state.** V8 and V9 (spec 11) now lift 15 s into the run, once the test
    driver has settled the car on the circle (0.25 g within 0.01 g, radial error under 0.1 m,
    both checked before the lift). The earlier run lifted at 6 s, while the driver was still
    correcting its line (the car at about 0.28 g and turning faster than steady): its 6.1° with
    ESC off came from that swing. The lift and the brake move over 0.1 s from the driver's last
    pedal values (`releaseRamp` of the test driver, PR #88 review), as V8 says.
  - **The snow tire keeps its shape:** lateral C 1.3, peak at 10°, E 0 (unchanged). A first round
    of this PR sharpened it (C 1.45, peak at 8°, a fully sliding tire at 76 % of its peak) to meet
    V8; the review found that this gives the snow tire an ice-like drop with no source. The
    measured curves say the opposite: Shoop and Coutermarsh, "Tire Cornering Force Test Method
    for Winter Surfaces", SAE 2006-01-1627 (CRREL instrumented vehicle, steer sweep to about 17°)
    find that packed-snow curves rise gradually, reach 90 % or more of their maximum by about 7
    to 10°, and do not drop in that range; only the ice curves peak and fall. The C 1.3 curve
    rises a little faster (90 % at about 4.5°) and keeps 0.98 of its peak at 17°.
  - **V8 is not met and is not asserted** (`it.fails` with the measured figure, as the merged run
    did): the lift with the brake at 0.3 gives 3.69° within 2 s, the lift alone 1.49°.
  - **ESC** (amends R21):
    - **Oversteer dead band** 0.01 rad/s (about 0.6°/s) plus 3 % of the intended yaw rate,
      narrower than the understeer band (0.05 rad/s plus 15 %, unchanged). The car never turns
      faster than the linear model in steady driving, and on snow a sliding tail shows only a
      small yaw rate excess while the body slip builds.
    - **Inner rear released against oversteer.** While ESC brakes the outer front wheel against
      oversteer, it sets a pressure ceiling of 0 on the inner rear wheel (the hook's `ceiling`):
      a braked inner rear both pulls the car into the turn and spends the rear grip the tail
      needs. It only matters while the driver brakes, and the HUD shows that wheel as acted on
      only then. Production ESC lowers as well as raises single wheels' pressures (van Zanten,
      SAE 2000-01-1633); the choice of wheel is calibration.
    - **Body slip first, for a slide** (PR #96 and PR #102 reviews). When the body slip has the
      tail-out sign, is past 35 % of the 6° threshold (2.1°) and grows by more than 0.5°/s
      (its rate from the same lagged estimate), ESC (1) drops a yaw demand that would add
      rotation (the inner rear brake against apparent understeer) and (2) acts on the body slip
      from 2.1° instead of 6°, with the same gain, so the outer front brake replaces the dropped
      demand. A body slip that does not grow leaves the understeer intervention alone: on snow
      at the steady limit the estimate sits near 3.0 to 3.4° with the tail-out sign. The first
      round of this PR dropped the demand at 3° with nothing in its place, so that from 3° to 6°
      ESC did nothing against a growing slide (review: 5.47° with ESC on against 2.85° off at
      brake 0.5, with the sharpened tire). Production ESC judges stability from the body slip and
      its rate (van Zanten, SAE 2000-01-1633); the 35 % and 0.5°/s are calibration: V9 and the
      brake sweep are insensitive to the rate (0.25 to 1°/s) and to the gain (1 to 3 times), the
      share is the lever (V9 at about 3.4° with 50 %, 3.0° with 40 %, 2.8° with 35 %, 2.4° with 30 %).
    - Unchanged: the 6° body slip threshold, its 0.1 s estimator lag, the gains, the friction
      estimate. ESC still reads only its own friction estimate, never the surface.
- **Measured** (`tests/validation/steadyStateCircle.test.ts`, `tests/validation/liftOff.test.ts`,
  1 ms step):
  - V6 snow 0.356 g (0.30 to 0.40); dry 0.853 g (0.80 to 0.95). Peak lateral acceleration
    averaged over 0.5 s, speed raised at 0.1 m/s² on the 100 m circle.
  - V7 snow: front saturates first, rear never; understeer gradient 1.52°/g up to 80 % of the
    peak (0.81°/g over its lower half), with the path curvature r/V in place of the nominal 1/R
    (PR #88 review; amends R17).
  - V8 (lift and brake 0.3 from the steady state, ESC off): 3.69° within 2 s, not met (over 5°).
  - V9 (same, ESC on): 2.77° (under 3°); ESC brakes the outer front wheel for 0.28 s, never the
    inner front or the outer rear, and never brakes the inner rear harder than the pedal.
  - Brake sweep (lift and brake from the steady state; largest body slip after the lift, ESC off
    then on; asserted: on never more than off, within 0.05°):

    | Brake            | ESC off                 | ESC on |
    | ---------------- | ----------------------- | ------ |
    | 0 (lift alone)   | 1.49°                   | 1.49°  |
    | 0.2              | 2.34°                   | 2.24°  |
    | 0.3              | 3.69°                   | 2.77°  |
    | 0.4              | 8.39° (5.42° within 2 s) | 2.63°  |
    | 0.5              | 2.74°                   | 2.55°  |

  - Also: sine with dwell (CMVSS 126) passes at 90° to 270° (0 % yaw rate at +1 s and +1.75 s;
    lateral 2.99 to 3.25 m at 1.07 s; at least 1.83 m). V4 0.0°, V5 35.4° and 5.71 m. V1 to V3
    unchanged. In the 60 s worker drive (V11) ESC acts on 5033 steps (2882 before this PR), from
    the narrower oversteer band and the body slip rule; steady cornering below the limit (dry 0.5
    and 0.7 g, snow 0.25 g) still never wakes it (release-qa: ESC light activity).
- **Owner answer (2026-12-18, decision card): restate V8 from sources.** Done in W18: V8 now
  asserts the ISO 9816 tuck-in direction (yaw velocity ratio above 1, body slip growing tail-out)
  and that a brake added to the lift moves the tail more than the lift alone; no magnitude, since
  no lift-off measurement on packed snow was found. V9's figures are unchanged; its spec row now
  names V8's braked run at 0.3.
- **Owner question (answered above): restate V8 (and with it V9) from sources.** V8's thresholds are derived, not
  sourced (spec 11), and the spec reads "throttle lifted in 0.1 s or brake 0.3 applied", which the
  test reads as both at once. With the sourced tire shape a lift-off on packed snow at 0.25 g
  barely moves the tail (1.5°), a brake application moves it more, and the response is not
  monotonic in the brake (the table above: 3.7° at 0.3, 8.4° at 0.4, 2.7° at 0.5, where the
  front axle saturates under braking and the car runs wide instead). The first round's shape gave,
  with ESC off: 2.21° at 0.2, 6.64° at 0.3, 9.56° at 0.4, 2.85° at 0.5 (review). Proposal: restate
  V8 from what a lift or a brake application in a snow curve really does to the body slip with a
  winter tire, for example "lift alone: the body slip grows by less than 3°; brake 0.4 in the
  curve: over 5° within 2 s", once a source (a vehicle test on packed snow with a lift or a brake
  in a curve) supports the figures, or a lateral snow measurement supports a falling curve. V9
  (ESC on, under 3°) is met today at brake 0.3; it should follow the restated V8's manoeuvre.
  **Drill 6 (#42, lift-off and brake in a snow curve) depends on this answer:** with the current
  tire a gentle lift does not step the tail out on snow, so the drill needs the brake, or a
  higher speed, to produce the skid by physics.
- **Alternatives:**
  - **Reshape the snow tire to meet V8** (the first round: C 1.45 at 8°; or C 1.5 at 7°, C 1.4
    at 8°): no source, and against Shoop and Coutermarsh 2006. Rejected by the lead.
  - **Assert V8 and V9 on the 6 s lift**, as the merged run measured them: the result came from
    the test driver's correction, not the car, so no.
  - **Drop the yaw demand with nothing in its place** (the first round): leaves ESC idle from 3°
    to 6° in a growing slide, worse than ESC off in the review's case. Replaced.
  - **A body slip threshold that falls with the friction estimate** (van Zanten's rule that the
    controllable body slip is smaller on low friction): it woke ESC in steady cornering at 0.33 g
    on snow, where the body slip is already 3.2 to 3.5°. Gating on the slip's growth avoids that.
  - **Braking the outer front sooner, without the rear release** (the narrow oversteer band
    alone): the front tires are already at their limit under the pedal, and V9 stayed over 5°
    in the first round.
- **Why:** V8 and V9 are measured from the state the spec names; the tire keeps a sourced shape,
  and the ESC changes are calibration of its own sensors (yaw rate, body slip and its rate,
  its own friction estimate), never the surface. None adds force, grip or steering: the tire
  curve and the aids' brake pressures do it.
- **Where:** `src/physics/surfaces.ts` (`SNOW_LATERAL_PEAK`, the source),
  `src/physics/aids/esc.ts` (`ESC_OVERSTEER_DEADBAND`, `ESC_OVERSTEER_DEADBAND_SHARE`,
  `ESC_OVERSTEER_REAR_CEILING`, `ESC_BODY_SLIP_PRIORITY_SHARE`, `ESC_BODY_SLIP_GROWTH_MIN`),
  spec 4.3 and 4.5, `tests/validation/liftOff.test.ts` (V8 `it.fails`, V9, the brake sweep),
  `tests/validation/harness/driver.ts` (`releaseRamp`), `tests/validation/harness/metrics.ts`
  (`understeerGradient`).
- **To reverse:** put the ESC constants back (the oversteer band equal to the understeer one; the
  ceiling at 1; the priority share above 1); `liftOff.test.ts` then fails on V9 and the sweep,
  and `esc.test.ts` names each behaviour. Once V8 is restated, replace its `it.fails`.

### R28. App shell: menu structure, look, start camera and pause behaviour

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #31 ·
**PR:** #113

- **Decided:**
  - **Screens.** Home (title, the "unvalidated preview" warning, the practice-aid framing, a
    start-up progress bar, then Free drive, Drills, Settings), Drills (drills 1 to 7 by number and
    title, each "Coming soon" until its drill is registered), Free drive (packed snow or dry road,
    Start, the key list), Settings (graphics quality, field of view per camera, speed unit) and
    Pause (Resume, Restart, Settings, Back to the menu). Esc pauses while driving and goes back one
    screen in the menus; R restarts and C changes camera while driving, as in the preview.
  - **Look.** The preview's look carried over: menus on a dark translucent panel over the 3D view,
    blue buttons with a yellow focus ring, a centred column 40rem wide. The HUD panel is 2rem wider
    so the TCS and ESC lights fit.
  - **Start camera.** Chase, as in the preview the owner drove (R19), although the spec names the
    driver camera as the default; one constant, `START_CAMERA` in `src/app/session.ts`.
  - **Hidden tab.** Hiding the tab while driving opens the pause menu (the preview resumed on its
    own when the tab came back).
  - **Speed unit.** km/h by default, mph as an option; stored with the settings.
  - **Drill ids.** The planned drills are `drill-1-feel-the-grip` to `drill-7-overcorrection`,
    each with the key of its title (`PLANNED_DRILLS`, `src/app/drills.ts`). The drill issues give
    their scenarios these ids and add them to the app's one drill registry (`DRILLS`,
    `src/scenarios/drills.ts`, R29); a test fails on a registered drill with another id or title.
  - **Errors.** When the physics worker fails, the home screen shows a fixed sentence from
    `src/ui/strings.ts` (by reason: stopped, unexpected message, reported error); the technical
    detail goes to the browser console only.
- **Alternatives:** separate pages per screen; a first-launch disclaimer screen now (left to #32);
  the driver camera at start (spec 9); resuming on its own when the tab comes back; no mph.
- **Why:** grow the shell the owner already drove rather than change its feel; the pause on a
  hidden tab avoids a car that drives on unexpectedly when the driver comes back.
- **Where:** `src/app/app.ts`, `src/app/session.ts`, `src/app/drills.ts`, `src/ui/menus.ts`,
  `src/ui/strings.ts`, `src/ui/units.ts`, `src/ui/style.css`.
- **To reverse:** the screens are built in `src/ui/menus.ts` and switched in `src/app/app.ts`;
  the start camera is one constant; the hidden-tab rule is one listener in `src/app/app.ts`.

### R29. Scenario runtime: how each end condition is judged, and a time limit fails a drill

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #35 ·
**PR:** #114

- **Decided:**
  - **Reaching the time limit fails a drill** unless a "completed" end condition was met first
    (the format gives the time limit no outcome of its own). The worker's 10 minute recording cap
    counts the same way. Free drive has no outcome and reports the same.
  - **Order:** after each 1 ms step the end conditions are checked in the order the scenario lists
    them, then the time limit; the first one met ends the run. A drill author puts the condition
    that should win a tie first.
  - **Stopped:** speed under the threshold for the hold time, counted in physics steps, and only
    once the car has been at or above the threshold during the run (as the format says), so a
    drill that starts at rest does not end at once. Speeding up again restarts the hold.
  - **Crossed a line:** the car's centre of gravity passes the marker's station in the direction
    of travel, between the marker's two offsets (taken where the path meets the line). Backwards
    does not count. "Direction of travel" is the road's direction, not the car's heading: a car
    that spins and slides tail first over a finish line still crosses it (review of #114). Drills
    with a spin risk (3, 5, 6, 7) must not use a line alone as their "completed" condition, or
    must add a heading check when they land. A jump of more than 1 m of station in one step (the car far from the road,
    where the nearest road point can jump) does not count either. A line counts once, and again
    only after the car has gone 1 m back behind it (a car settling on a line is one crossing).
  - **Left the road:** every wheel is beyond the paved edges of every road of the scenario, or
    past a road's end. A wheel is its centre seen from above (the car's wheelbase, load share and
    tracks), placed in the road frame at the centre of gravity: off by under 12 cm on the tightest
    curve the format allows (10 m radius), about 1 cm on a 100 m curve. A car across the edge with
    one wheel still on the paving is still on the road. Once the car's centre is off a road's
    paving, the whole road is searched every 20 ms (another leg of a hairpin may be the nearer
    road), so "left the road" is decided up to 20 ms late rather than on a guess.
  - **Collision:** the body starts touching any object (a cone as well as a stopped car or a rail,
    R22): the run ends on that step.
  - **Run events** (posted, and recorded in the replay): each marker crossing, each object hit, and
    which end condition ended the run, by their index in the scenario. `runStart` is posted when
    the run starts. The run result (outcome, end condition, time, markers crossed, objects hit, all
    events) is built from the replay and the scenario it ran. Known limit: a replay stored before a
    drill's data changes (markers or end conditions reordered) would be read against the new data;
    the replay header names the scenario but carries no version of its content. Storing replays
    (#48, #50) should drop or refuse those, for example with a content hash in the header.
  - **Drill registry:** the app's one registry of drills (`DRILLS`); the drill select (#31, R28)
    lists it through `src/app/drills.ts`. Entries carry a title key (a key of
    `STRINGS.drills.planned` in `src/ui/strings.ts`), not text, and their success criteria are
    read off the scenario so they cannot disagree with what the worker enforces. It is empty until
    drills 1 to 7 land, under the ids R28 plans.
  - The start state's gear is still not applied: the automatic gearbox picks it from the speed
    (R16).
- **Alternatives:** a time limit that completes the run (a "hold it for N seconds" drill; can be
  added to the format later with an outcome field); judging "left the road" by the centre of
  gravity alone (a car half off the road would end the run) or by the tire contact patches from
  the suspension (exact on banked curves, but the wheel centres in plan differ by centimetres and
  need no physics change); counting a cone touch as no collision (a cone hit is a failure in a
  real skid-control course).
- **Why:** a drill teaches control, so running out the clock without completing it is not a pass;
  every rule only reads the state the physics produced (Product Rule 1), and runs in about 1 µs
  per step, well inside the 0.1 ms step budget.
- **Where:** `src/worker/runRules.ts` (`ScenarioRunMonitor`, `TRACK_SEARCH_RADIUS`,
  `MAX_CROSSING_JUMP`, `MARKER_REARM_DISTANCE`, `FULL_SEARCH_INTERVAL`), `src/scenarios/run.ts` (`RUN_END_REASONS`,
  `RUN_EVENT`, `OUTCOME_WITHOUT_CONDITION`, `runResult`), `src/scenarios/drills.ts`,
  `src/worker/loop.ts`.
- **To reverse:** set `OUTCOME_WITHOUT_CONDITION` to `'completed'` for the time limit; change a
  rule in `ScenarioRunMonitor.met` (`runRules.test.ts` and `runtime.test.ts` name each behaviour).

### R30. Run score: how each component is measured, and its calibration

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #46 ·
**PR:** #112

- **Decided:** the score out of 100 keeps the W12 weights (technique 30, prevention 25, reaction
  time 15, smoothness 15, overcorrection 10, outcome 5) and measures each part from the replay
  record and the coach events only:
  - **Technique:** the mean of the drill's checks (R2). Skid checks judge the first reaction the
    coach saw: a wrong first move then put right earns half; holding the pedals in a skid without
    pressing harder earns half of "ease off". Action checks: braking time with no wheel locked
    (slip ratio past -0.5), throttle time with no wheel spinning (slip ratio past 0.3, V10), the
    share of an ABS stop with the pedal at 80 % or more, steering by 5 % of lock while braking
    (half credit after a hit), and a locked front wheel rolling again within 0.75 s (nothing at
    2.5 s or if the car stops locked).
  - **Prevention:** the highest speed in the drill's safe-speed zone; full marks at the safe speed,
    nothing at 25 % over (about 56 % more energy), nothing if the car never reaches the zone.
  - **Reaction time:** onset to the first correct input, full marks at 0.75 s, nothing at 2.5 s or
    without a correct input (Green 2000: about 0.75 s for an alert driver).
  - **Smoothness:** steering reversals of more than 5 % of lock beyond 2 plus 2 per skid cost 10 %
    each; on-off cycles of a pedal beyond one per pedal cost 15 % each.
  - **Overcorrection:** the worst secondary skid's peak body slip, nothing at 15°.
  - **Outcome:** run completed; with a drill reference stopping distance, half for completing and
    half for stopping within it (nothing at 50 % longer).
  - A run with no skid earns the skid checks, reaction time and overcorrection in full (the
    driver prevented the skid); an action check the driver never did earns nothing.
  - Nothing rewards climb time, distance, or spinning the wheels (W17).
- **Alternatives:** score technique only from the coach's reaction classification (misses pedals
  held through a skid and actions outside skids); compare inputs with the drill's reference trace
  (no trace is recorded yet); measure smoothness by steering rate (the keyboard ramp and the
  gamepad rate limit already cap it, so it would not separate a calm driver from a panicked one).
- **Why:** spec 8.4 names the components but not how to measure them; these measures follow the
  official technique (ICBC Learn to Drive Smart, Canada Safety Council on ABS) and make correct
  technique outrank survival (tested on synthetic runs and on recorded runs of the model).
- **Where:** `src/coach/score.ts` (`SCORE_WEIGHTS`, `SCORING_CALIBRATION`), tests in
  `src/coach/score.test.ts` and `tests/validation/scoring.test.ts`. Per-drill weights, check
  weights and a reference stopping distance go through `ScoreOptions`; the scenario format does
  not carry them yet.
- **To reverse:** change the values in `SCORING_CALIBRATION` or `SCORE_WEIGHTS` (W12), or a
  measure's function in `src/coach/score.ts`; the tests state the expected ranking.

### R31. Training area: one closed loop, the drills' start positions, cones and how objects look

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #36 ·
**PR:** (this PR)

- **Decided:**
  - **Layout: one closed loop, 1.73 km, driven counter-clockwise.** Entry (20 m), the pad (200 m
    long, 40 m wide), the lane-change lane (300 m, two 3.7 m lanes), a 180° curve (30 m clothoid,
    100 m radius arc, 30 m clothoid, 12 m wide), the hill (80 m flat, 100 m at +8 %, 60 m flat top,
    100 m at -8 %, 180 m flat, 10 m wide), and a second identical curve back to the start. Every
    part connects to the next, so free drive never meets the end of a road, and the terrain
    reaches 60 m past the edges as run-off.
  - **Geometry matches the validation worlds** where the drills run: the arcs are a 100 m radius on
    level ground (V6 to V9), the middle 80 m of the climb is exactly 8 % (V10, V12), the pad and
    lane are level and straight. Widths, grades and banks blend over 20 m around each join, so the
    drills start clear of the joins.
  - **Dry strip:** the right quarter of the pad (10 m wide, 180 m long), dry asphalt; everything
    else is packed snow (spec 6.2). Its sides fall on the road mesh's strip lines, so the dry
    surface the car feels is exactly the strip drawn.
  - **Start positions (data, `TRAINING_STARTS`):** drill 1 at 50 km/h on the dry strip and on the
    snow lane beside it, 60 m before their stop lines (V3); drills 2 and 3 at 50 km/h in the right
    lane, 70 m before the braking line, ABS on and off (V2, V4, V5); drill 4 at rest in the right
    lane in the middle of the climb, aids on and switchable (V10); drill 5 at 75 km/h (R42 lowered
    it to 72 km/h), 60 m before the first curve (the arc needs 0.44 g there, above V6's upper bound of 0.40 g for packed snow,
    which is 71 km/h on 100 m, so the front slides with any calibration that passes V6; a test
    checks the front axle saturates); drills 6 and 7 at 55
    km/h (about V8's 0.25 g), ESC off. Free drive starts at rest at the entry, aids switchable.
    Each drill issue (#37 to #43) may change its own start, as data.
  - **Cones and lines:** cones at the ends of the drill 1 stop lines; a cone gate at the lane's
    braking line and a row of three cones closing the right lane 35 m after it (the drill 2 and 3
    obstacle; V2's stop from 50 km/h takes 27 to 33 m, so braking alone barely stops short and
    steering around is the way out); five cones on the inside edge of the first arc, every 45°, as
    points to look toward. Painted lines at the stop lines, the braking line and the top of the
    climb; the other lines (curve entry and exit, foot of the climb, lane clear) are invisible.
  - **Objects are now drawn** (they were colliders only): orange cones, a grey stopped car,
    galvanised rails, white painted lines, at the collider's pose and size. A cone the car hits
    disappears until the run is reset (R22).
  - **Known gap: the middle of the infield has no ground.** The terrain is a ribbon 60 m wide on
    each side of the road (`src/scenarios/terrain.ts`), and the two legs are 200 m apart, so a
    strip about 55 m wide beside the pad (about 70 m beside the lane) in the middle of the loop,
    and everything beyond 60 m outside it, has no ground: a car that gets there falls until R.
    Widening the ribbons does not fix it cheaply: the hill leg's ribbon sits up to 8 m higher
    than the pad and lane's across the infield, so the two would meet as a cliff. A proper fix is
    a terrain change (a ground plane or a fill between ribbons) for a later issue. A car
    that slides off a curve goes to the outside, into the 60 m run-off.
  - **For drill authors (R29):** a line is crossed by a car sliding tail first too;
    `markerRoadHeading` gives the road's heading at a line for a heading check.
- **Alternatives:** four separate roads side by side (the spec format allows it, but the joins
  overlap two road meshes and leave road ends with nothing past them); one wide pad holding the
  circle, lane and grade (the 8 % grade cannot sit on a level pad); a stopped car as the drill 2
  obstacle (left to #38: it ends the run the same way, but a cone row is what a skid-control course
  uses).
- **Why:** the drills reuse exactly the geometry their validation targets were checked on
  (`tests/validation/trainingArea.test.ts` drives each part and compares it with the validation
  worlds), and a connected loop makes the area usable for free practice too.
- **Where:** `src/scenarios/trainingArea.ts`, `src/render/objects.ts`, `src/app/freeDrive.ts`
  (the "Training area" choice in free drive, one more road in the list), cones knocked away and restored in `src/app/session.ts`, tests in `src/scenarios/trainingArea.test.ts`,
  `tests/validation/trainingArea.test.ts`, `src/render/objects.test.ts`.
- **To reverse:** change the constants in `src/scenarios/trainingArea.ts`; the tests check the
  radius, grade, starts and that the car can lap it.

### R32. Mountain highway: layout, scenery and the reset to a safe point

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #44 ·
**PR:** #117

- **Decided:**
  - **Layout:** a fictional road (W11) of about 8.8 km, two 3.6 m lanes (7.2 m paved, no paved
    shoulder), packed snow end to end (spec 6.1: one surface per road outside drill 1). Twelve
    curves of 150 m to 600 m radius, each with spiral transitions of 50 m to 90 m, alternating left
    and right so the road winds up a valley and never comes back within 350 m of itself. Grades
    from -7 % to +7 %, changing by at most 2 % between legs (the road builder blends a change over
    20 m, so a bigger step would make a crest that lightens the car). The road climbs about 100 m
    and comes back down.
  - **Superelevation:** 0.06 rad on curves of 200 m or less, 0.05 up to 350 m, 0.04 up to 500 m,
    0.03 beyond, half of it on the spirals. 0.06 is the usual maximum on rural roads where snow and
    ice are common (TAC Geometric Design Guide), so a car stopped on a curve does not slide inward.
  - **Bridge:** one 140 m level bridge on a straight, a third of the way along; the terrain drops
    8 m under it (as the terrain builder does). Drawn with a concrete deck, piers about every 35 m
    and a frozen creek bed. The car drives on the road surface and meets the rails, as elsewhere.
  - **Guard rails:** on both sides of the bridge and 30 m beyond each end, and on the outside of
    six curves (20 m beyond each end), 0.6 m beyond the paved edge, drawn as a W-beam on posts
    every 2 m from the same pieces the car collides with.
  - **Shaded corners:** four curves, 30 m beyond each end, drawn darker and bluer (colour
    multiplier 0.72, 0.77, 0.88, fading over 20 m). Visual only: the grip is the same (spec 6.2).
  - **Snowbanks:** 0.9 m high along both edges, terrain 60 m out from each edge.
  - **Start:** at rest, 20 m from the start, in the right-hand lane, aids on, the driver may switch
    them. Free drive offers the highway as "Mountain highway", next to the practice loop (the
    loop's choices now read "Loop on packed snow" and "Loop on a dry road" under "Road").
  - **End conditions in free drive:** leaving the road (every wheel off the paving), a collision
    with a rail and an invisible line 40 m before the end each end a run, and the app starts a new
    one at once: the picture holds still for 1.5 s with a line saying what happened ("You left
    the road. The car goes back in its lane, a little behind."), then the car is put back at rest,
    at the safe point below, or at the start after the end line. Past either end of the road there
    is no ground. A car nosed into a snowbank with a wheel still on the paving has not left the
    road and is not reset: the driver steers out, or presses R.
  - **Free drive at the 10 minute recording cap:** the drive goes on. The worker stops recording
    the replay at the cap and keeps simulating (free drive keeps no replay yet); a reset or R starts
    a new recording. Restarting the car to begin a new recording was rejected: it would drop the
    car's yaw and slip mid-drive, which is hidden help. This needed two optional, compatible fields
    in the worker protocol (`src/worker/protocol.ts`, no version change): `recordLimit:
    'continue'` on `loadScenario`, and a `start` state on `reset` (a new start for the run,
    validated by the worker, so a reset does not rebuild the 9 km world, which takes about half a
    second).
  - **Reset to a safe point:** after leaving the road or a collision, the car goes back to the
    nearest road, 30 m behind where it is along the road, in the centre of the right-hand lane for
    the way it was moving (from its velocity, or its heading under 1 m/s, so a car sliding tail
    first keeps its lane), facing along the road, at rest, keeping the driver's aid switches. A
    station is safe 10 m or more from either end of the road with no cone, stopped car or rail
    across the lane within 15 m; the search steps back 5 m at a time, then forward. A car past
    either end of the road, still going away from it, is turned around and put back at that end.
  - **Controls after a reset** (amends the reset, HUD follow-up PR). The new run starts with the
    input layer's ramps cleared, as after Resume or R: steering centred and pedals released, then
    ramping from there with whatever the driver still holds. So steering or throttle held from
    the slide does not carry its ramped value into the reset run. The code already did this
    (every new run resets the input controller); the follow-up documents it at the reset.
  - **Ground rays on a mesh edge:** a wheel ray that lands exactly on an edge shared by two road
    triangles can miss both in Rapier's single precision (found by the full-length check of this
    PR, at one point in 2 million). The ground query now casts once more from 2 mm away when the
    first cast misses, and still measures the contact on the true ray: a missed wheel contact for
    one step becomes a normal one.
- **Alternatives:** a dry or bare-pavement patch in the sunny wheel tracks (realistic, but the spec
  keeps one surface per road in the MVP); a real BC highway profile (W11 rules it out); resetting
  to the scenario's start (loses the driver's progress on a 9 km road); resetting at the point
  where the car left the road (the driver would start facing the same hazard at rest); 0.08
  superelevation (allowed on some rural roads, but a stopped car on packed snow is closer to
  sliding inward).
- **Why:** the issue and spec 6.2 set the length, lanes, grades, radii, bridge and shaded corners;
  the rest follows common Canadian rural highway practice so the road feels ordinary, which is the
  point: the skills are tested when the driver is not expecting a skid.
- **Where:** `src/scenarios/highway.ts` (`HIGHWAY_LEGS`, `superelevation`, rail and shade
  run-outs, end conditions), `src/scenarios/safeReset.ts` (`RESET_*`), `src/app/session.ts`
  (`RESET_DELAY_MS`, free-drive resets), `src/app/freeDrive.ts`, `src/worker/loop.ts`
  (`recordLimit`, `reset` with a start), `src/render/shade.ts`,
  `src/render/guardRail.ts`, `src/render/bridge.ts`, `src/worker/world/rapierWorld.ts`
  (`EDGE_NUDGE`).
- **To reverse:** edit a leg or a constant; the tests in `src/scenarios/highway.test.ts`,
  `src/scenarios/safeReset.test.ts` and `src/worker/world/highway.test.ts` check the spec's limits,
  the reset rules and that the full length has ground and no rail in a lane;
  `src/worker/loop.test.ts` checks the reset start and the recording cap, and
  `tests/e2e/highway.spec.ts` drives the highway off the road and back.

### R33. HUD: layout, grip meter colours, aid light hold and the low-frame-rate warning

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #33 ·
**PR:** see the issue

- **Decided:**
  - **Layout.** Top left: speed and gear in the chosen unit, the ABS, TCS and ESC lights, the
    steering wheel (drawn and as text, such as "Wheel 90° left"), then the steering, throttle and
    brake bars as the car uses them, each with a thin line for what the driver asks for before
    smoothing (kept from the preview HUD, Product Rule 2). Top right: the grip meter, one upright
    bar per tire laid out as the car seen from above, and a top-down inset where the car always
    points up, its front wheels turn with the road-wheel angle, and an arrow shows the direction of
    travel (hidden under 1 m/s; it covers a full spin). Top centre: the warnings. The camera hint
    stays at the bottom left. Translucent dark panels, as in the menus (R28).
  - **Grip meter.** The bar's length is the tire's friction use |F|/(μ·Fz) (spec 8.1), 0 to 100 %.
    Colour is secondary: blue under 70 %, amber from 70 %, red from 95 % (the tire is at the
    friction ellipse).
  - **Sliding and airborne tires** (amends the grip meter, HUD follow-up PR). Past the friction
    peak the tire's force falls again, so friction use alone showed a locked tire on dry asphalt
    at about 91 % (amber), as if it had grip in reserve. A tire at or past its peak (normalised
    combined slip of 1 or more, computed from the wheel's slip ratio, slip angle and surface in
    the snapshot, as the coach does) now shows a full red bar. A wheel off the ground shows a
    dashed, empty track with a faded label and the tooltip "Front left: off the ground, no grip",
    instead of an empty bar that read as all the grip in reserve.
  - **Aid lights.** Lit while the aid acts, and for 0.15 s after (by simulation time), so ABS's
    rapid release and reapply does not flicker below what the eye can read. An aid switched off
    for the drive shows its light struck through, with a tooltip saying so.
  - **Aid lights see every snapshot** (amends the aid lights, HUD follow-up PR). The lights are
    fed from every snapshot as it arrives from the worker (60 Hz), not only the one a displayed
    frame shows, so an intervention shorter than a frame (at 30 fps or less) still lights for the
    0.15 s hold. The light may come on up to one snapshot interval (about 17 ms) before the
    picture shows the car at that moment, because the picture trails the newest snapshot by that
    much. An intervention that starts and ends between two snapshots is still not seen: that
    needs a "has acted since the last snapshot" flag in the worker contract (a follow-up).
  - **Low frame rate warning.** Spec 10's "under 30 fps for 5 s", measured over 0.5 s windows (so
    one long frame neither triggers nor clears it); it goes after 2 s at 30 fps or more. Only time
    on the road while a run goes counts: menus, pause and a hidden tab reset it. The text says the
    car's physics is not affected (amended by the HUD follow-up PR: it said "the handling", but
    the input is sampled once per displayed frame, so control does get coarser at a low frame
    rate) and points to a lower graphics quality. The running-slow warning
    (worker, R16) keeps its text and moves next to it.
- **Alternatives:** a single front and rear axle meter (spec 8.2's axle friction use) instead of
  four tires; a needle or ring gauge for each tire; a north-up inset with the car turning;
  aid lights without a hold; a warning on a single slow second.
- **Why:** per-tire bars show which end of the car lets go first, which is the point of the drills;
  a car-up inset makes the angle between heading and travel (the slide) read directly; the hold
  and the windows keep the HUD calm enough to read during a slide.
- **Where:** `src/ui/hud.ts`, `src/ui/hudModel.ts` (thresholds `GRIP_HIGH`, `GRIP_LIMIT`,
  `AID_LIGHT_HOLD_S`, `LOW_FRAME_RATE_DEFAULTS`), `src/ui/style.css`, `src/ui/strings.ts`
  (`hud`), `src/app/session.ts`.
- **To reverse:** each threshold is one constant in `src/ui/hudModel.ts`; the layout is the
  `.hud-*` rules in `src/ui/style.css`.

### R34. Coaching text: wording, sources, and which feedback lines a run shows

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #47 ·
**PR:** #118

- **Decided:** every coaching message is in `STRINGS.coach` (`src/ui/strings.ts`), in the
  sources' own words where they have them, each with the quote it follows in a comment:
  - **Drill prompts** (a brief before the drill and a short cue while it runs, off in free drive)
    for drills 1 to 7. Drill 1 asks for extra space and four seconds of following distance (ICBC
    Learn to Drive Smart p. 122, Tune-up p. 29); drill 2 "press down hard ... and hold it down",
    "do not pump" (ICBC p. 116, Canada Safety Council); drill 3 "not hard enough to lock the
    wheels", "ease off the brakes and then re-apply them" (ICBC p. 116, p. 123, ABS off only);
    drill 4 "accelerate gently" (ICBC p. 122); drill 5 "take your foot off the accelerator or the
    brake", "look and steer in the direction you would like to go" (Manitoba Public Insurance);
    drill 6 "ease off the accelerator", "don't brake" (ICBC p. 117), describing braking or speed
    in the curve as the cause (W18), not a gentle lift, and saying stability control is off; drill 7 straighten the wheels as the car
    straightens (Manitoba Public Insurance), with Transport Canada's description of ESC.
  - **Post-run feedback** per coach event (front skid, rear skid, recovery, overcorrection,
    pumping), per technique check and per score part, and a line when nothing is to fix. The
    front-skid line names both causes the detector sees (a corner taken too fast, ICBC p. 118, or
    braking hard while steering, which locked front wheels show in drill 3) and leaves "slow
    down" to the prevention line. In a drill that scores `pressAndHoldWithAbs` (drill 2), where
    braking hard while steering is the technique, the front skid line is `frontSkidAbsStop`
    instead: press down hard and hold it down, ABS lets you brake and steer at the same time
    (ICBC p. 116). In such a drill only, `easeOffInSkid` does not judge a skid that starts under
    an ABS stop (ABS on, brake applied at onset), so "take your foot off the brake" never
    contradicts press and hold; in any other drill (drill 5's understeer, say) a braked skid with
    ABS on is still judged, and holding the brake loses marks.
  - **End of session:** slow down, more following distance, no sudden movements, check
    drivebc.ca (ICBC newsroom, 2025-11-26), links to ICBC's winter driving page and DriveBC.
  - **Our own wording, not a source's** (each flagged in `src/coach/sources.ts`): "do not add
    more steering" in a front-wheel skid (from the concept's drill table: no official source
    found says it in those words); "as soon as you feel the car slide" (reaction time);
    "braking hard while steering, uses up the grip" (front skid); "this simulator is a practice aid,
    not driving instruction" and "take a skid-control course to feel a real slide" (end of session,
    Product Rule 6); drill 6's set-up cue "For this drill only: brake now", shown before its cue
    and never with it, worded so it does not read as advice to brake in a curve (R43).
  - **Which lines a run shows** (`feedbackLines`, `src/coach/feedback.ts`): what happened (one
    line per kind of skid), then what to work on, most points lost first (checks, overcorrection
    and pumping from the events unless a check says the same, prevention only when the car
    reached the safe-speed zone, reaction time, smoothness, a failed run or a long stop), then a
    recovery without overcorrection as praise. A check or part must lose at least 0.5 of the 100
    points to show (`MIN_LOST_POINTS`, calibration).
- **Alternatives:** cite only ICBC (it has no wording for a front-wheel skid or for straightening
  the wheels); show every check that lost any mark (a 0.99 check would crowd out the lesson);
  write the prompts as a coach would say them (closer to the concept's short prompts, further from
  the official wording the driver hears elsewhere).
- **Why:** spec 8.5 and Product Rule 3 ask for the official technique with its source. The
  wording was checked against each page on 2026-12-18 (`COACH_SOURCES`). A quoted dash is written
  as a colon (no em dash in the repository).
- **Where:** `src/ui/strings.ts` (`coach`), `src/coach/sources.ts`, `src/coach/feedback.ts`;
  tests in `src/coach/sources.test.ts` (every string has a source and a source comment; no
  message tells the driver to pump ABS, brake in a rear skid, add steering in understeer, steer
  away from the path, or release a brake with ABS on) and `src/coach/feedback.test.ts`.
- **To reverse:** change a string and its comment and entry in `src/coach/sources.ts`; the tests
  catch a message without a source or against the technique.

### R35. Disclaimer, desktop-only notice and clear my data: wording, links and behaviour

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #32 ·
**PR:** see the issue

- **Decided:**
  - **Disclaimer.** A screen "About this simulator" shows instead of the home screen until the
    person presses "I understand" (stored as `disclaimerAcknowledged` in the settings); Esc does
    not dismiss it on first launch. Afterwards home's "About and safety" opens it, with Back. The
    text says it is a free practice aid, not instruction, a test or a certification, that a screen
    cannot reproduce a real slide, and to learn it for real with a qualified instructor (Product
    Rule 6; wording in `STRINGS.about`).
  - **Links** (plain links, new tab, `rel="noopener noreferrer"`; checked on 2026-12-18):
    ICBC's winter driving page
    (`https://www.icbc.com/road-safety/safety-and-road-conditions/winter-driving`), DriveBC
    (`https://www.drivebc.ca/`), and ICBC's "Choosing your driving school" page
    (`https://icbc.com/driver-licensing/driver-training/Choosing-your-driving-school`), labelled
    "ask it about a winter or skid-control course". No official ICBC or provincial page lists
    skid-control courses as such, so the licensed driving school list is the closest official
    page; a named course provider would be a private business. The "Shift into Winter" site was
    left out: it is run by a partner organisation, not ICBC or the province.
  - **Desktop-only notice.** Shown instead of the app when the primary pointer is coarse and no
    fine pointer exists (phones, tablets without a trackpad or mouse): media queries, no user agent
    sniffing. The 3D view and the worker do not start behind it. A "Continue anyway" button lets a
    tablet with a keyboard or gamepad go on. A touch-screen laptop is not caught.
  - **Clear my data** lives in Settings, under "Your data", with a confirmation step (Yes, clear
    my data / Cancel). It removes every `winter-driving:` key from `localStorage` and deletes the
    IndexedDB database; keys of other apps on the origin stay. The rest of the visit runs on the
    default settings without writing them back, so the disclaimer shows again on the next visit.
  - **Home note.** "Not in yet" now reads "coaching messages, replays, scores, sound and reverse"
    (the HUD is in).
- **Alternatives:** a disclaimer as a banner on the home screen without acknowledgement; blocking
  phones with no way on; detecting phones by user agent or screen width; clear my data on the home
  screen or in the disclaimer; a browser `confirm()` dialog.
- **Why:** an acknowledged screen makes the limits hard to miss without nagging on every visit;
  pointer media queries describe what matters (can this device drive) better than a user agent or
  a width, which a small laptop window would fail; a confirmation keeps one stray click from
  wiping scores.
- **Where:** `src/ui/strings.ts` (`about`, `desktopOnly`, `myData`, `home.notYet`),
  `src/ui/menus.ts`, `src/ui/device.ts`, `src/app/app.ts`, `src/ui/style.css`,
  `tests/e2e/disclaimer.spec.ts`.
- **To reverse:** the wording and links are data in `STRINGS.about`; the detection rule is
  `isTouchOnlyDevice` in `src/ui/device.ts`; dropping "Continue anyway" is one button in
  `buildDesktopOnly`.

### R36. Sound and rumble: what each cue follows, how it sounds, and when it plays

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #34 ·
**PR:** see the issue

- **Decided:**
  - **Synthesised, not recorded.** The engine, tire scrub and ABS sounds are made in the browser
    (Web Audio oscillators and filtered noise from a fixed-seed generator): no sound file, nothing
    added to the download, nothing from another origin.
  - **Engine note:** the firing frequency of a four-cylinder four-stroke engine (rpm / 30: 27 Hz at
    the 800 rpm idle, 217 Hz at the 6500 rpm limit), a sawtooth with a square an octave below,
    through a low-pass that opens with the pitch. Level 0.3 with the throttle closed, plus 0.5 at
    full throttle and up to 0.2 with rpm.
  - **Tire scrub:** follows each tire's friction use as the HUD's grip meter shows it (a tire past
    its friction peak counts as full): silent below 60 %, full at 95 % (the meter's red zone);
    two tires at the limit make full level. It fades to silence below 5 m/s. Tone by surface: a
    narrow band at 1100 Hz on asphalt (a squeal), a wide band at 420 Hz on snow (a hiss).
  - **ABS chatter:** a short click (6 ms of high-passed noise) each time a regulated wheel's
    modulator changes phase, at most two per snapshot, plus a low pump buzz (48 Hz) while any
    wheel is regulated, louder with more wheels.
  - **Mix** at full cue level, as a share of the master volume: engine 0.22, scrub 0.5, ABS buzz
    0.2, ABS click 0.45.
  - **Rumble** (`dual-rumble` through `vibrationActuator`, on the pad the input reads): strong motor
    0.45 while the ABS regulates, 0.8 while a wheel is in its pressure release (as the pedal
    kicks back), weak motor 0.3 with it; wheelspin of a driven wheel runs the weak motor from slip
    ratio 0.1 (nothing) to 0.4 (0.7). Sent every 50 ms as a 120 ms effect while it lasts, stopped
    at once when the cue ends.
  - **When:** audio starts with the first Start, Restart or Resume (a click or key press), never in
    the menus before that; sound and rumble stop in every menu, paused, during the free-drive reset
    hold and after a run ends. The audio context is suspended in the menus and paused, where a
    click or key press brings it back, but not during the reset hold or after a run ends on the
    road, since the next run may start from a timer and Safari resumes audio only in a gesture.
  - **Settings:** a "Sound and rumble" section with Mute (off by default), Volume (R14's 0.8 by
    default, 5 % steps) and Gamepad rumble (on by default), stored with the other settings.
- **Alternatives:** recorded samples (more realistic, but larger downloads and a licence to track);
  scrub from slip speed instead of friction use (closer to the acoustics, but spec 9 names friction
  use, and this matches what the grip meter shows); a sound on every ABS phase including the end of
  regulation; rumble off by default; a mute key while driving (left for the bindings work, #27).
- **Why:** synthesis keeps the download budget (spec 10) and the no-other-origin rule (W9) with no
  asset to license. Tying scrub to the grip meter makes the ear and the HUD agree, so a driver
  learns one signal. Clicks on phase changes make the ABS cycling audible without claiming more
  timing detail than 60 Hz snapshots carry. The levels put the engine under the cues that matter
  for the drills (scrub and ABS).
- **Where:** `src/feedback/cues.ts` (mappings and their constants), `src/feedback/audio.ts` (voices
  and mix), `src/feedback/rumble.ts`, `src/app/session.ts` (when), `src/ui/menus.ts` and
  `STRINGS.sound` (settings), `src/ui/storage.ts` (`audioMuted`, `rumble`).
- **To reverse:** each level, threshold and tone is a named constant in `src/feedback/cues.ts` or
  `MIX` in `src/feedback/audio.ts`; the defaults are in `defaultSettings`.

### R37. Mouse steering and the controls screen: mapping, take-over rules and key remapping

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #27 ·
**PR:** #122

- **Decided:**
  - **Mouse steering is off by default** and switched on in Settings, Controls ("Steer with the
    mouse"), stored as `mouseSteering` in the settings.
  - **No pointer lock.** The pointer stays visible (a crosshair over the road) and its absolute
    horizontal position over the view is the steering request, so the mark on screen always means
    the same thing. A pointer that leaves the window keeps its last position.
  - **Mapping:** linear, no dead zone and no curve (spec 7). Straight ahead at the centre of the
    view, full lock at **90 % of the half width** from it, held at full lock beyond.
  - **Smoothing:** the steering moves toward the pointer at most at **720°/s at the wheel**, the
    gamepad's rate (spec 7), shown on the HUD's steering bar (bar: what the car gets; line: what
    the pointer asks for). Nothing else: no speed-sensitive range, which only the keyboard has.
  - **Pedals stay on the keyboard** (ramped, with the Shift cap) while the mouse steers; the
    mouse buttons do nothing.
  - **Which device steers:** the mouse takes over when its request moves by more than **2 % of
    full lock** from where it was when another device took over (a pointer resting off centre
    never takes over, including after Resume or coming back to the window); a steering key or a
    gamepad move takes it back; a pedal key does not. While the page is not focused the mouse does
    not steer (as the gamepad is held at neutral).
  - **The mark:** a thin strip along the bottom of the view, above the camera label, with a yellow
    tick at the centre and a short near-black, white-outlined tick at each full-lock position (so
    it reads on snow and on asphalt); shown only on the road with
    mouse steering on. Touch pointers never steer.
  - **Key remapping:** each driving action (accelerate, brake, steer left, steer right, half pedal)
    shows two key buttons; select one, press the new key (Esc cancels). A key used by another
    action swaps places with it, so every action keeps a key and no key drives two actions, and the
    status names the key the other action got ("S moved here from Brake, which now uses W."). R,
    C, Esc, Tab, Enter, keypad Enter, Space, Ctrl, Alt, Meta and the context menu key cannot be
    bound: Tab, Enter and Space work the menus. A bound key pressed while a menu control (button,
    link, checkbox) has the focus is left to the menus, as keys typed in a field are. "Reset to
    defaults" restores the spec 7 keys and turns mouse steering off. Stored bindings that bind a
    key twice, an app key or a menu key are ignored (the defaults are used). The free drive key list shows the driver's keys.
  - **Gamepad controls are not remappable yet:** the screen lists them. A pad without the standard
    mapping stays unsupported.
- **Alternatives:** pointer lock with a virtual position (no visible cursor; needs a click to lock
  and a way to re-centre); full lock at the window edge (100 %); a dead zone at the centre; no rate
  limit; mouse buttons as pedals; one key per action; gamepad remapping by "press the control"
  capture in this issue.
- **Why:** an absolute, visible position is the simplest thing to learn and matches the spec's
  "centre marked on screen"; 90 % keeps full lock reachable without the pointer leaving the window;
  the gamepad's rate limit keeps the steering wheel physically plausible without acting on the
  car (Product Rule 2); keeping the pedals on the keys leaves the hand free to steer; swapping
  rather than clearing keys means a remap can never leave the car without a brake.
- **Where:** `src/input/mouse.ts`, `src/input/mapping.ts` (`mapMouseSteer`, `stepInput`),
  `src/input/tuning.ts` (`mouse`), `src/input/bindings.ts` (`rebindKey`, `RESERVED_KEY_CODES`),
  `src/ui/menus.ts` (`buildControls`), `src/ui/strings.ts` (`bindings`, `controls`),
  `src/ui/storage.ts` (`mouseSteering`), `src/app/session.ts` (the mark), `src/ui/style.css`.
- **To reverse:** the full-lock share, rate and switch threshold are `INPUT_TUNING.mouse`; pointer
  lock would replace `MouseTracker`'s absolute position with summed `movementX`; the reserved keys
  are one set in `bindings.ts`.

### R38. Drill 1, feel the grip: two parts, end conditions, scoring and calibration

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #37 ·
**PR:** #125

- **Decided:**
  - **Two parts, one drill.** The drill is the same stop twice: first on the dry strip, then on
    the packed snow lane beside it, each from 50 km/h, 60 m before its stop line, aids on and
    fixed (R31's `drill1Dry` and `drill1Snow` starts). The driver keeps the speed and brakes at the
    line. When the dry part completes, the picture holds for 1.5 s with "Now the same stop on
    packed snow, from the same speed.", then the car starts the snow part. A failed part ends the
    drill. R (or Restart) starts the drill again from the dry part. Drills can now list parts
    (`DrillPart` in `src/scenarios/drills.ts`); a drill without parts is one run, as before.
  - **End conditions (each part):** completed once the car has stopped (under 0.2 m/s for 1 s);
    failed on leaving the road (a car that never brakes runs off the end of the pad's lanes) or a
    collision; failed at 30 s.
  - **Score:** each part is scored as its own run (spec 8.4, W12 weights unchanged), and the
    drill's score is the mean of the two parts, a part not run counting 0 (so a drill that stops
    after a failed dry part never scores as passed).
  - **Prevention:** safe speed 50 km/h (the drill's speed) from the start to the stop line, so
    speeding up to the line costs points (the comparison is from the same speed).
  - **Technique:** progressive braking only (R2). Gentle throttle, which R2 also lists for drill 1,
    is left out: the car starts at speed, so a driver who never touches the throttle would score 0
    on it, and TCS hides a floored pedal (issue #115, item 2).
  - **Locked wheel, for this drill:** a wheel turning at a tenth of the road speed or less (slip
    ratio -0.9 or below), as the braking validation reads a lock, instead of the default -0.5
    (R30). With ABS on, the snow stop lets the slip ratio reach about -0.7 between 3 and 5 m/s
    (the ABS reference speed runs low on snow), so the default read a correct ABS stop as up to a
    quarter locked. With ABS on, the check now in effect rewards braking at all; it would judge
    real locks if the drill ever ran with ABS off. Issue #127 (ABS slip on snow) is where the lock
    threshold becomes shared again, once ABS holds the slip near the peak of the curve.
  - **Reference stopping distance (outcome):** 12 m on dry (V1's upper bound, 48 m from
    100 km/h, at 50 km/h) and 33 m on snow (V2's upper bound).
  - **Shown:** when the drill ends, the end notice shows both stopping distances side by side,
    then the shared drill-end line (R39): "Stopping distance: dry 12 m, packed snow 27 m. The run
    is over. Press R to try again." (whole metres). The post-run screen (#48) will show the score
    and feedback from `DriveSession.drillResult` (one shared run report per part, R39's
    `drillRunReport`).
  - **Not measured:** the four-second following distance the drill teaches (issue #115, item 4:
    the scenario format has no field for it). The drill's brief says it (R34).
- **Owner question:** with ABS on and the lock read at -0.9, the technique points cannot be lost
  in this drill: holding the speed and pumping the brake (0.4 s on, 0.4 s off) still gets
  technique 30/30 and scores about 86 against about 100 for press and hold (the gap is smoothness
  and the longer stop; `tests/validation/drill1FeelTheGrip.test.ts`). Should drill 1's checks add
  `noAbsPumping` or `pressAndHoldWithAbs`, so the post-run screen (#48) never shows full technique
  to a driver who pumped with ABS (ICBC Learn to Drive Smart: press and hold, do not pump)?
- **Alternatives:** two separate drills (dry, snow), which loses the side-by-side comparison; one
  run with both stops (the pad is too short to stop, turn back and reach 50 km/h again on the
  snow lane); the default lock threshold (penalises ABS at work); counting only the parts run in
  the mean (a failed first part could score as well as a passed drill).
- **Why:** the concept's drill 1 is "same speed, same stop, on dry then packed snow"; two parts
  of one scenario keep the comparison in one drill with the start states R31 already set, and
  nothing acts on the car during a run (a part starts as a reset does). Scored through the model
  (`tests/validation/drill1FeelTheGrip.test.ts`): the stopping distances the drill reports are
  within 2 % of the validation stops from the same speed, and keeping the speed and braking firmly
  scores about 100 against about 70 for speeding up to the line and stabbing at the brake, and
  about 86 for keeping the speed and pumping the brake.
- **Where:** `src/scenarios/drill1FeelTheGrip.ts`, `src/scenarios/drills.ts` (parts, scoring
  options), `src/coach/drillResult.ts` (a multi-part wrapper over `drillRunReport`),
  `src/app/session.ts` (`driveDrill`, `stoppingDistancesLine`), `STRINGS.drillRun`.
- **To reverse:** the constants and the scoring options in `src/scenarios/drill1FeelTheGrip.ts`;
  the mean of the parts in `drillResult` (`src/coach/drillResult.ts`).

### R39. Drill 2, ABS emergency stop: start, end of the run, scoring options and end notice

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #38 ·
**PR:** #126

- **Decided:**
  - **Set-up:** the training area's lane-change lane, right lane, 50 km/h, ABS on and fixed (the
    driver cannot switch it), as R31 places drill 2, but **30 m** before the painted braking line
    instead of 70 m: coasting 70 m in gear costs about 9 km/h, and from 41 km/h the stop is so
    short that the cones 35 m past the line never come into play. From 30 m the car reaches the
    line at about 46 km/h. The obstacle is R31's row of three cones closing the right lane 35 m
    past the line; nothing about the car changes during the run (Product Rule 1).
  - **End of the run:** it fails on hitting a cone or leaving the road, completes once the car has
    stopped (under 0.5 m/s for 0.5 s), fails if the car drives over the lane's "clear" line 45 m
    past the cones without stopping, and fails at 30 s. No line completes it (R29).
  - **Scoring options:** the three checks drill 2 teaches (press and hold with ABS, no pumping,
    steer around the obstacle) with **no pumping weighted double** (issue #115, item 5: a pumping
    driver scored 78 with equal weights); steering around and hits only count on the approach,
    from the start to 4 m past the cones, so a cone clipped by the car's side or rear still
    counts (issue #115, item 3, a new `obstacleZone` scoring option); a
    reference stopping distance of **33 m at 50 km/h**, V2's upper bound, **scaled by the square
    of the speed at which braking began** (a new `stoppingDistanceReferenceSpeed` scoring option;
    the car coasts to the line and brakes from about 45 km/h, so the reference is then about
    27 m), for the outcome part; safe speed 50 km/h (the start speed) up to the braking line.
  - **Two changes to R30's measures** (every drill): steering around an obstacle now needs the
    steering held at 5 % of lock or more, while braking, for **0.3 s** in all (a tap of a key is
    not steering around); and the stopping distance starts at the brake application that ends in
    the stop, so a touch of the brake followed by more than 2 s off (the coach's pumping window)
    no longer counts the coast in between, while pumping still counts from its first press.
  - **Reaction time in a press-and-hold drill:** braking hard while steering around makes a real
    front skid, and the reaction-time measure only credited unwinding the steering or easing off.
    As `easeOffInSkid` already does, a skid that starts under an ABS stop in a drill that scores
    `pressAndHoldWithAbs` is not judged for reaction time (full marks when no other skid), and the
    reaction-time feedback line ("ease off, and look and steer...") is not given in such a drill.
  - **Scored on the model** (tests/validation/absStopDrill.test.ts, scripted driver reacting
    0.75 s after the line): press hard, hold and steer into the left lane 100 of 100, completed;
    the same without steering 92.5 (stops about 3 m short of the cones); pumping without steering
    63 (pumping found, hits the cones); pumping while steering 66.
  - **Registry:** a drill entry now carries its scoring options (`scoreOptions`), and the session
    builds a report (run result, coach events, score, feedback lines) from each drill run's replay
    for the post-run screen (#48). Until #48 lands, the end of a drill run shows "The run is over.
    Press R to try again." instead of the recording-limit notice the shell showed for every end.
  - **Known limit:** the format has no "stopped after a line" condition and the cones are in view
    from the start, so a driver who brakes at once stops before the braking line and the run
    completes (the steering check then scores nothing; about 90 of 100). Closing it needs a
    scenario format change (a precondition on "stopped", or an obstacle that shows at the line),
    left as an open question.
  - The braking line carries the drill's prompt key (`absStop`), for a cue there once the app
    shows marker prompts.
  - **Owner question, steering around when braking alone was enough:** with the scripted 0.75 s
    reaction, braking alone stops about 3 m short of the cones, yet the report still asks to steer
    around (the steering check loses its marks and its line shows), while the issue says "steer
    around if needed". **Proposed:** give no steer-around line, and no loss on that check, when the
    car stopped short of the cones without steering; keep both when it hit them or passed them.
    Not done in this PR (it changes what the check measures, shared with any later obstacle drill).
- **Alternatives:** keep the 70 m start and raise the start speed (more speed for the same lesson,
  further from V2's 50 km/h); a stopped car as the obstacle (R31 left it to this drill; a cone row
  is what a skid-control course uses); give steering around no marks when the car stops short
  without it (the concept says "steer around if needed"; kept as R30 scores it, at a quarter of
  the technique part); a visible "appear" of the obstacle at the line (needs a new field in the
  scenario format, a contract change).
- **Why:** the drill should make the official technique (ICBC Learn to Drive Smart p. 116,
  Canada Safety Council) clearly the best-scoring way through, and the classic wrong one (pumping)
  clearly worse, with a stop the driver can only just make by braking.
- **Where:** `src/scenarios/drill2AbsStop.ts` (`ABS_STOP_CALIBRATION`), `src/scenarios/drills.ts`
  (`scoreOptions`), `src/coach/score.ts` (`ScoreOptions.obstacleZone`,
  `ScoreOptions.stoppingDistanceReferenceSpeed`, `steerAroundTime`, `stoppingDistance`,
  `reactionTime`), `src/coach/feedback.ts`, `src/coach/drillReport.ts`,
  `src/app/session.ts`, `src/ui/strings.ts` (`drive.drillEnded`); tests in
  `src/scenarios/drill2AbsStop.test.ts`, `tests/validation/absStopDrill.test.ts`,
  `tests/e2e/app.spec.ts`.
- **To reverse:** change the values in `ABS_STOP_CALIBRATION` or the options in
  `absStopScoreOptions`; the validation test states the expected ranking.

### R40. Drill 3 (braking without ABS): run rules, safe speed, the threshold-braking measure, and no failed-run cap (an open question)

**Status:** Confirmed by delegation, pending owner review; the failed-run cap question is answered
by R51 · **Date:** 2026-12-18 · **Issue:** #39 · **PR:** #124

- **Decided:**
  - **Set-up:** drill 2's stop with ABS off and fixed (`TRAINING_STARTS.drill3`, R31): 50 km/h in
    the right lane, 70 m before the braking line, cones across the right lane 35 m after it. TCS
    and ESC stay on (they do not act on a straight stop). The drill's prompt and feedback are the
    merged coaching text (`STRINGS.coach.drills.absOff`, R34), no new wording.
  - **Start speed kept at 50 km/h** (review of PR #124 proposed about 60 km/h, so that a locked
    stop runs past the cones and only threshold braking, or easing off and steering, completes).
    On the model that start does not work: from 60 km/h (52 to 58 km/h at the line, coasting or
    holding speed) every stop hits the cones, the threshold stop with a lane change into the left
    lane included, whenever the driver brakes and steers 0.3 s or more after the line; from 57 to
    59 km/h the result flips on a few tenths of a second of reaction. Packed snow gives no grip to
    spare for a 3.7 m lane change within 35 m at that speed, so the drill would teach nothing but
    failure. The run outcome therefore still does not separate a locked stop from a threshold stop
    (both stop short of the cones, about 28 m locked, 30 to 32 m at the threshold); the score does.
  - **Run rules:** hitting a cone, or one wheel reaching the snowbank (its centre more than 0.4 m
    past the paved edge, where the bank starts to rise; the rule and margin of drill 5, R42), fails
    the run (listed first, so they win a tie). Steering into the free left lane stays on the road;
    a quarter turn of steering held to the stop reaches the left bank, so the test drivers steer
    for 0.7 s and straighten (a lane change). Stopping (under 0.5 m/s for 1 s) completes it; 25 s time limit (the approach takes 5 s
    and a stop about 4 s). No line completes it: a car with locked wheels could cross one sliding
    sideways (R29).
  - **Prevention:** safe speed 55 km/h (the start speed plus 5 km/h for a driver holding it by eye)
    over the approach, from the start to the braking line.
  - **Technique:** two checks, equal weight: `progressiveBraking` and
    `releaseLockedBrakesToSteer` (R30). Not `steerAroundObstacle`: its feedback speaks of ABS.
  - **Threshold braking measure:** a new calibration, `thresholdBrakingUse` (default 0, which keeps
    drill 1's measure unchanged). Drill 3 sets it to 0.8: a braking moment counts only when no
    wheel is locked and the front axle uses at least 80 % of its grip. **The window that scores
    well is a front friction use of 0.80 to about 0.95**: under 0.8 the moment does not count; over
    about 0.95 the coach finds a front skid (no grip left to turn, the friction ellipse), and a
    driver who keeps the pedal steady and the steering held, which is the technique, gets no
    reaction-time points and the "Your correction came late" line. On the model: pedals 0.26 to
    0.28 with a nudge of steering score 98 to 100; 0.30 with a nudge, and 0.28 with 90° of
    steering wheel held to the stop, score 82 to 85 (the front skid fires; steered for 0.7 s and
    straightened, 98 to 100); 0.26 with 90° held to the stop reaches the left snowbank and fails
    at 79.4, just under a light pedal into the cones; 0.30 with 90° held locks the fronts under
    combined slip and scores 68; a light 0.2 pedal scores 0 on the check (about 70 % of the grip,
    and it hits the cones); a locked pedal (0.35 and up) scores under 0.05.
  - **No cap on a failed run (tried and dropped).** Without a skid event a run collects
    prevention, reaction time, smoothness and overcorrection (65 points) whatever its outcome, so
    a run that hits the cones loses only the outcome's 5 points and the technique it missed. Review
    rounds 1 to 4 tried to cap a failed run's total at 50 (`ScoreOptions.failedTotalCap`), and
    each rule that kept the cap off a correct technique that fails narrowly also caught one:
    capping every failed run put a late threshold stop that clips the cones (94) under the
    classic mistake (round 2); capping a technique component under 0.8 caught a locked brake eased
    off (ICBC p. 123; round 3); capping a run whose braking time was mostly light (over half of it
    with the wheels rolling under the threshold) caught keyboard pulsing at the threshold, which
    the drill allows (below), since pulses land on that 0.5 line (round 4). The findings went in
    circles, so drill 3 sets no cap. The option stays in `src/coach/score.ts`, generic and tested
    on its own (none by default, no drill sets it yet; drill 7 proposes it), with
    `ScoreBreakdown.failedTotalCap` to say when a cap lowered the total.
  - **What that leaves, on the model:** a run with no braking, or a light pedal (0.15 to 0.24),
    that hits the cones scores **80 to 83**: above every completed stamp and hold (55 to 70),
    and under every completed threshold stop (85 to 100), by only about 1 point against a 0.3
    pedal (85, the top of the window). A threshold stop or a locked brake eased off to 0.25 that
    clips the cones after braking late (86 to 94) still beats a stamp and hold from the same late
    start (50 to 70) by more than 10 points.
  - **Answered by R51 (option b, a cap of 60 on every failed run of every drill).** The figures
    below are from before R51; R51 gives them after the cap.
  - **Owner question: should a failed run be capped, and by what rule?** Options: (a) no cap, as
    now: the score ranks technique, and the outcome weighs 5 of 100 (spec 8.4, W12); a light pedal
    into the cones reads 80 and the post-run screen says the run failed. (b) A cap on every failed
    run of every drill (simple, and drill 6 and 7 have the same gap), accepting that a correct
    technique that fails narrowly ranks under a completed classic mistake. (c) A heavier outcome
    weight for every drill (changes spec 8.4's weights). (d) A drill-3 rule on the braking itself,
    which three attempts did not find without catching a correct technique.
  - **Pedal-cycle allowance 25** (default 1): on the keyboard the brake reaches full in 0.5 s and
    the wheels lock past about 0.35, so a keyboard driver brakes at the threshold by pulsing the
    key, which ICBC describes (Learn to Drive Smart p. 116: "Quickly release the brake and press
    hard again"). A pulsed stop takes up to about 10 s at two to three pulses a second; with the
    default allowance it lost all its smoothness points.
  - **Score on the model** (worker loop, replay, 60 fps, `tests/validation/absOffDrill.test.ts`):
    threshold braking 85 to 100 (above), locked then eased off to 0.25 about 92, keyboard pulsing
    92 to 93; the brake stamped down and held 70 without steering and 55 with steering (the
    steering shows the front skid the driver did not answer), at pedals 0.6 and 1; a light pedal
    into the cones, or no braking at all, 80 to 83 (failed). Braking 0.3 s and 0.5 s late:
    threshold braking 94 and a locked brake eased off to 0.25 86 to 88 (the cones clipped), stamp
    and hold 70 (completed) or 50 to 65 (failed). The test asserts every completed threshold stop
    scores more than 10 points above every locked stop and above every failed light or no-brake
    run (without the margin), threshold braking and a locked brake eased off to 0.25 more than 10
    points above a stamp and hold from the same late start, whatever either outcome, and pins the
    known limit: a light or no-brake run into the cones scores above every completed stamp and
    hold.
  - **App shell:** the shared drill-end notice and per-run report of drill 2 (R39,
    `drillRunReport`); drill 3's scoring options travel with its registry entry
    (`absOffDrillSource`).
- **Alternatives:** a 60 km/h start (above: on packed snow nothing completes); a reference stopping
  distance (a locked stop is about as short as a threshold stop on packed snow in this model, so
  it would reward locking or nothing); a slip-ratio window around the tire's peak slip (packed
  snow's curve is flat near its peak at slip 0.31, and the wheels lock before the slip gets there
  under steady braking, so friction use reads "near the peak" better); a reaction rule where a
  steady pedal under a front skid is not a late reaction (a change to every drill's reaction
  measure, left for issue #115); a heavier outcome weight (changes every component's share, and a
  completed locked stop would gain as much as a failed run loses); a failed-run cap of 50, on
  every failed run, on a technique component under 0.8, or on a run that braked lightly (each
  caught a correct technique, above).
- **Why:** the issue asks the score to reward a pedal that keeps the tires near their peak, and
  ICBC Learn to Drive Smart (p. 116) asks to "press down hard on the brake pedal, but not hard
  enough to lock the wheels". A light pedal that hits the cones is neither the technique nor a
  survival, but no cap rule spared every correct technique, so its score is left to the owner's
  question above rather than to a rule that ranks a correct driver under the classic mistake.
- **Where:** `src/scenarios/absOffDrill.ts` (`ABS_OFF_SAFE_SPEED`, `ABS_OFF_TIME_LIMIT`,
  `ABS_OFF_THRESHOLD_USE`, `ABS_OFF_PEDAL_CYCLE_ALLOWANCE`, `ABS_OFF_BANK_MARGIN`,
  `ABS_OFF_SCORE_OPTIONS`), `src/coach/score.ts` (`thresholdBrakingUse`, `failedTotalCap`,
  `ScoreBreakdown.failedTotalCap`).
- **To reverse:** change the constants in `src/scenarios/absOffDrill.ts`; set
  `ABS_OFF_THRESHOLD_USE` to 0 for the plain "no wheel locked" measure; add `failedTotalCap` to
  `ABS_OFF_SCORE_OPTIONS` to cap every failed run; drop `wheels` and `edgeMargin` from the road condition to fail only when every wheel is off.

### R41. Drill 4, gentle start on a hill: start, end of the run, scoring and TCS in the gentle-throttle check

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #40

- **Decided:**
  - **Set-up:** R31's drill 4 start, unchanged: at rest in first gear, in the right lane halfway
    up the training area's 8 % climb (50 m from its top), packed snow, ABS, TCS and ESC on, and
    the driver may switch them (to feel the wheels spin without TCS, and see the TCS light with
    it). Nothing holds the car: with no pedal it rolls back down the grade, as a real car on a
    launch clutch would. Nothing about the car changes during the run (Product Rule 1).
  - **End of the run:** it completes when the car crosses the top of the climb, whatever the time
    it took; it fails on a hit, when every wheel leaves the road, or at **60 s** (a car that never
    gets there). A gentle start (throttle 0.3) takes about 11 s. The top cannot be crossed tail
    first from below, so no heading check (R29).
  - **Scoring:** one technique check, `gentleThrottle`, W12's weights and no other option. Per
    W17 (R26) the score never reads the time or distance of the climb: the outcome is only
    "reached the top", and prevention's safe speed over the climb is **50 km/h**, above what any
    start from rest reaches in the 50 m to the top (about 39 km/h at full throttle) or rolling back
    to the foot, so it gives every run its full marks and rewards neither a slow nor a fast climb.
  - **TCS in `gentleThrottle` (issue #115, item 2; every drill using the check):** the check now
    counts a snapshot as not gentle when a front or rear wheel spins (slip 0.3 or more, as before)
    **or TCS is acting**. Before, a floored pedal with TCS on earned full marks, because TCS held
    the slip near 0.15. TCS acting means the pedal asked the tires for more than they had; the
    check reads that through the tires, not a pedal threshold of its own. Drill 1 (#37) uses the
    same check.
  - **Scored on the model** (`tests/validation/hillStartDrill.test.ts`, steady pedals from the
    start): throttle 0.3 with TCS on or off, 100 of 100 (front slip 0.13, TCS idle, top in
    11.4 s); full throttle with TCS off, 70.8 (slip to the tire model's bound, top in 10.0 s);
    full throttle with TCS on, 70.7 (TCS acting 97 % of the run, top in 10.3 s). The floored runs
    reach the top sooner and still score lower (W17). The spin starts between throttle 0.3 and
    0.4 on this grade; TCS starts acting in the same range.
  - **V10 on the drill:** the same runs reproduce spec 11's V10 on the training area's grade:
    with the road wheels at 5° from 3 s and ESC off, 1.20°/m with the wheels spinning against
    1.80°/m at 0.3 with TCS on and 1.76°/m at full throttle with TCS on (67 % and 69 %, V10 asks
    under 85 %).
  - **Owner question, keyboard drivers:** the keyboard's Shift cap (spec 7: 50 %) is above where
    the wheels start to spin here (0.3 to 0.4), so a keyboard driver holding Shift and the
    accelerator spins the wheels (TCS off) or makes TCS act all the way up (TCS on), and scores
    about 70. Tapping the key instead costs the smoothness marks (each tap is a pedal cycle) and,
    scripted with the keyboard's ramps, often does not climb at all within 60 s. A gamepad
    trigger has no such limit. **Proposed:** lower the Shift cap to 30 % (a spec 7 change, all
    drills), or let the smoothness measure ignore throttle cycles under the Shift cap. Not done
    here: both change shared controls or scoring beyond this drill.
- **Alternatives:** score prevention with a lower safe speed (it would reward a slower climb,
  which W17 rules out); weigh prevention at 0 and move its points to technique (a W12 change for
  one drill); start below the climb and ask for a stop on the grade first (the format has no
  "stopped, then crossed a line" condition, as R39 found); score `gentleThrottle` with a pedal
  threshold (a number with no source; the tires already say when the pedal is too much); start
  with TCS off (issue #115 suggested it; the issue asks for TCS on and off, and the TCS light
  is part of the brief).
- **Why:** teach what the sources support (ICBC Learn to Drive Smart p. 122: "Accelerate gently.
  Sudden starts can send a vehicle into a skid or cause the wheels to spin."): spinning wheels
  steer poorly and can start a skid, TCS keeps them near their peak, and a gentle pedal needs
  neither; without claiming that flooring it climbs slower (W17).
- **Where:** `src/scenarios/drill4HillStart.ts` (`HILL_START_CALIBRATION`),
  `src/scenarios/drills.ts` (`DRILL_SOURCES`), `src/coach/score.ts` (`gentleThrottle`); tests in
  `src/scenarios/drill4HillStart.test.ts`, `src/coach/score.test.ts`,
  `tests/validation/hillStartDrill.test.ts`, `tests/e2e/app.spec.ts`.
- **To reverse:** change the values in `HILL_START_CALIBRATION`; drop the `tcs.active` term in
  `gentleThrottle` (the floored run with TCS on then scores 100 again).

### R42. Drill 5, too fast into a curve: start, finish with a heading check, scoring

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #41 ·
**PR:** #132

- **Decided:**
  - **Set-up:** R31's drill 5 start, at **72 km/h instead of 75 km/h**: on the centreline, 60 m
    before the first 100 m curve (a left-hander), packed snow, all aids on and fixed. The arc needs
    0.41 g at 72 km/h, still above V6's 0.40 g ceiling for packed snow, so the front slides with
    any calibration that passes V6. At 75 km/h the correct technique with an ordinary reaction
    time (0.75 s and 1.2 s) put a wheel onto the snowbank, which now fails the run (below).
    Nothing about the car changes during the run (Product Rule 1): the slide comes from the entry
    speed alone.
  - **End of the run:** fails on a collision (the cones on the inside of the arc) or **as soon as
    one wheel reaches the snowbank** (its centre more than 0.4 m past the paved edge, where the
    bank starts to rise); completes when the car crosses a finish line 20 m past the end of the
    curve, **heading within 45° of the road's direction**; fails at 40 s. A car that spun and
    slides over the line tail first does not complete (R29). Why the bank: the snowbank is rigid
    packed snow in the model and pushes a car that runs wide back onto the road (up to 0.8 g of
    sideways push in the review's probe; issue #133 tracks a better snowbank model), so a driver
    who kept the throttle used to ride the bank round the curve and see "completed".
  - **Scenario format, compatible additions (a contract change):** a "crossed a line" end
    condition may carry an optional `headingTolerance` (rad, above 0 and at most π); a "left the
    road" end condition may carry an optional `wheels` (`'all'`, the default, or `'any'`) and an
    optional `edgeMargin` (m past the paved edge or end, 0 to 10, default 0). Without them each
    condition reads as before, so existing scenario data reads the same and the format version
    stays 1. The crossing is still recorded as a run event either way.
  - **Scoring options:** the two checks drill 5 teaches, ease off in the skid and do not add lock,
    with **do not add lock weighted double** (it is the mistake the drill is about); safe speed
    72 km/h (the start speed) on the approach, up to the arc. As in drill 2, the drill puts the
    driver at a speed that is too fast, so arriving at it costs no prevention points; going faster
    does.
  - **A change to R30's measure of "do not add lock"** (every drill, only drill 5 uses it): it
    judged the first reaction only, so a driver who lifted off first and then wound on more lock
    scored full marks. Now lock added later in the front skid also counts: steering further toward
    the turn, after the coach's reaction grace (0.7 s), by more than **0.05 of full lock (about 26°
    of steering wheel)** beyond the most lock held up to then, earns half credit. Steering into the
    curve after the skid has recovered is driving, not added lock. **A steering key held** at the
    keyboard's speed-sensitive range (spec 7) is not added lock as that range widens with the car
    slowing (0.48 of full lock at 75 km/h, 0.67 at 55 km/h): the check judges the driver's
    request, not the widened range. Steering past the keyboard range still counts.
  - **Scored on the model** (tests/validation/understeerDrill.test.ts, a scripted driver feeling
    the slide at front friction use 0.95 and lifting off 0.75 s later): lift off and add no lock
    100 of 100, completed; lift off but add lock 90, completed; keep the throttle without adding
    lock 75, failed (a wheel on the snowbank); keep the throttle and add lock 55, failed (a wheel
    on the snowbank). With reaction times of 0.3 s and 1.2 s the correct technique scores 100 and
    96.2 and completes, its wheels at least 0.4 m clear of the paved edge; keeping the throttle
    and adding lock scores 55 and fails. Holding the speed with the same driver, no front skid at
    55 to 65 km/h and a front skid, front axle first, at 70 to 80 km/h.
  - **Owner question, adding lock in this tire model:** with the sourced packed-snow tire (no
    drop past the peak of the slip curve: Shoop 1993, Svendenius 2007, spec 11), winding on more
    lock during the front slide tightens the line in the simulator (lift off and add lock runs
    3.0 m wide of the centreline, against 3.6 m without added lock). So the drill cannot make the
    driver feel why not to add lock: the score (half the most weighted check) and its feedback
    line carry the lesson alone. Options: a sourced falloff past the peak for snow, a skid onset
    closer to the peak slip angle, or coaching that gives the real reason (with the wheels turned
    far, the car darts when the grip comes back). Not done here: each changes the tire model or
    the coaching text beyond this drill.
- **Alternatives:** keep 75 km/h and accept that a correct but slower driver often fails on the
  bank (the drill would teach that the technique does not work); end on every wheel off the road
  as before (the bank carries a driver who kept the throttle round the curve). A safe speed below
  the start speed (about 60 km/h, what the curve holds) over
  the approach, so only a driver who slows before the curve keeps the prevention points ("next
  time, slow down before entering curves", the drill's brief); it would cost every driver who
  practises the slide 25 points. Completing on "stopped" after the curve (no format change, but
  the brief does not ask the driver to stop). A heading check in the drill's scoring instead of the
  run rules (the run would still say "completed").
- **Why:** the drill should make the official technique (Manitoba Public Insurance: take your foot
  off the accelerator, look and steer where you want to go; concept: do not add more steering)
  clearly the best-scoring way through, and winding on more lock clearly worse, whenever it
  happens in the slide.
- **Where:** `src/scenarios/drill5Understeer.ts` (`UNDERSTEER_CALIBRATION`), `src/scenarios/drills.ts`,
  `src/scenarios/trainingArea.ts` (`TRAINING_STARTS.drill5`), `src/scenarios/types.ts` and
  `src/scenarios/validate.ts` (`headingTolerance`, `wheels`, `edgeMargin`),
  `src/worker/runRules.ts`, `src/coach/score.ts` (`addedLockSteer`, `keyboardRangeTolerance`,
  `noAddedLockInUndersteer`), `docs/spec.md` (6.1);
  tests in `src/scenarios/drill5Understeer.test.ts`, `src/coach/score.test.ts`,
  `src/worker/runRules.test.ts`, `src/scenarios/validate.test.ts`,
  `tests/validation/understeerDrill.test.ts`, `tests/e2e/app.spec.ts`.
- **To reverse:** change the values in `UNDERSTEER_CALIBRATION` or `understeerScoreOptions`, or
  the speed in `TRAINING_STARTS.drill5`; `addedLockSteer` or `keyboardRangeTolerance` in
  `SCORING_CALIBRATION`; drop `headingTolerance` from the finish condition, or `wheels` and
  `edgeMargin` from the left-the-road condition.

### R44. Drill 7, overcorrection: a lane change as the set-up, end of the run, scoring, and a counter-steer taken back

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #43 ·
**PR:** #135 · the failed-run cap is answered by R51

- **Decided:**
  - **Set-up (changes R31's drill 7 start):** the lane-change lane instead of the curve: the right
    lane at **70 km/h**, packed snow, ESC off and fixed (ABS and TCS on), **40 m** before the
    painted line and 75 m before R31's cones that close the right lane. The drill's cue
    ("Straighten the wheels as the car straightens.") shows at the painted line. Why not the
    curve: a gentle lift does not step the tail out on packed snow with the sourced tire (W18), so
    drill 6's set-up would leave drill 7 without a first skid. At 70 km/h a lane change brisk
    enough to clear the cones slides the rear by itself (the physics, not the drill), and a
    counter-steer held after the car has straightened swings the tail the other way. Nothing acts
    on the car during the run (Product Rule 1).
  - **End of the run:** it completes when the car crosses a painted finish line **100 m past the
    cones** (about 5 s), far enough for a second skid to start and settle before the run ends,
    heading within **45°** of the road (drill 5's tolerance, R42: a car that spun and slides over
    the line tail first does not complete, R29); it fails on a hit, as soon as any wheel reaches
    the snowbank (its centre 0.4 m past the paved edge, where the bank starts to rise, as in
    drill 5; the rigid bank would push the car back, #133), or at **30 s**.
  - **Scoring:** the rear-skid checks `easeOffInSkid`, `steerTowardIntendedPath` and
    `straightenAsCarRecovers`, the last weighted **2** (the drill is scored on the second skid);
    component weights W12's with **10 points moved from prevention to overcorrection**
    (technique 30, prevention 15, reaction time 15, smoothness 15, overcorrection 20, outcome 5),
    since the drill sets the speed and prevention judges little; prevention's safe speed is the
    start speed, from the start to the cones.
  - **Taking back a counter-steer is not steering into the skid (R23 and R30, every drill):** the
    coach called a rear skid's reaction wrong whenever the steering moved toward the nose's swing.
    A driver who counter-steers before the slip reaches the coach's 4° onset and then straightens
    the wheels as the car straightens (the technique this drill teaches) was scored as steering
    into the skid: no reaction-time marks and no `steerTowardIntendedPath` marks. Now a move
    toward the swing is taking back a counter-steer, and right, when the slide is no longer
    growing (|body slip| no larger than 3 snapshots, about 50 ms, earlier) and the wheel is still
    turned against the swing or straight; letting go while the slide still grows stays wrong. In
    `steerTowardIntendedPath`, a counter-steer held from before onset counts as counter-steering
    when the skid recovers and the wheel never turns toward the swing during it. Zero is the
    straight-ahead wheel, so on a curve, easing the curve's steering while the nose swings out of
    the curve also counts as straightening (rare; a nose swinging into the curve is unaffected).
  - **A slide that grows again opens a new reaction window (every drill):** the coach stopped
    looking at a skid after its first correct reaction, so a driver who straightened at the peak
    and then let the tail step out again the same way was not judged again. Now, in a rear skid,
    when |body slip| on the skid's side grows by more than **1°** past its lowest value since the
    correct reaction (`regrowthBodySlipAngle`), the coach takes the input baselines again, with a
    fresh 0.7 s reaction grace, and reports the next reaction, right or wrong, then the first
    correct one if it was wrong (ICBC Learn to Drive Smart p. 117: "You may need to repeat Steps 2 and 3 until
    you regain control"). These later reactions are `first: false`, so the reaction-time and first-move
    checks still judge the skid's first window only. A wrong move in the new window is reported
    as an event (shown on the results screen) but is not scored yet; scoring it is a follow-up. A swing to
    the other side is still a new skid (an overcorrection), not a new window.
  - **Scored on the model** (`tests/validation/overcorrectionDrill.test.ts`, scripted lane
    changes of 80° and 95° of steering wheel over 2.3 s and 3 s, no pedal): each makes a rear
    skid (peak body slip about 4°). Caught by pointing the front wheels along the car's path and
    straightening as the slip goes: recovered, no second skid, completed, **100**. Counter-steered
    1.5 to 2 times as much and held 0.4 to 0.8 s past the slide's peak: a skid the other way every
    time (rear, or the front washing out at 1.5 times), the coach's overcorrection, a hit on the
    cones, **56 to 77**. A gentle lane change (55° over 3 s) makes no skid and scores 98.5.
- **Known limits, waiting on other PRs:**
  - Until the `failedTotalCap` scoring option (PR #124, R40) merges, a run that hits the cones without
    skidding scores about **95** (only the outcome's 5 points are lost; the skid checks give a run
    without a skid full marks, R30). **Proposed:** cap a failed drill 7 run at 50 whatever its
    technique, once #124 merges, before the drill is released. **Answered by R51:** every failed
    run of every drill is capped at 60; such a run now scores 60, and a run that overcorrects into
    the cones (56 to 77 before) 56 to 60.
- **Alternatives:** drill 6's curve with a lift or brake cue (W18: a lift barely moves the tail,
  and the braked response is not monotonic in the pedal); a sharper tire for a bigger lift-off
  (no source, W18); a stopped car as the obstacle (format.test's sketch; R31's cones already close
  the lane); scoring with W12's weights (the second skid would weigh 10 of 100 in the drill about
  it); a drill-specific reaction rule instead of the shared change (it would leave
  `steerTowardIntendedPath` scoring the same driver down, and drill 6 has the same case).
- **Why:** the skid must come from physics (Product Rule 1, W18), and the score must reward what
  Manitoba Public Insurance's skid control asks: "As the vehicle straightens out (assuming the
  brakes haven't locked)" straighten the front wheels "to prevent a skid in the opposite
  direction".
- **Where:** `src/scenarios/drill7Overcorrection.ts` (`OVERCORRECTION_CALIBRATION`,
  `OVERCORRECTION_WEIGHTS`), `src/scenarios/trainingArea.ts` (`TRAINING_STARTS.drill7`),
  `src/scenarios/drills.ts` (`DRILL_SOURCES`), `src/coach/events.ts` (`classifyReaction`,
  `ReactionContext.steer`, `COACH_EVENT_THRESHOLDS.regrowthBodySlipAngle`), `src/coach/score.ts` (`steerTowardIntendedPath`); tests in
  `src/scenarios/drill7Overcorrection.test.ts`, `src/coach/events.test.ts`,
  `src/coach/score.test.ts`, `tests/validation/overcorrectionDrill.test.ts`,
  `tests/e2e/app.spec.ts`.
- **To reverse:** change the values in `OVERCORRECTION_CALIBRATION` and `TRAINING_STARTS.drill7`;
  drop the `unwinding` test in `classifyReaction` and the wheel-side test in
  `steerTowardIntendedPath` (the scripted correct driver then scores about 77); drop
  `checkRegrowth` in `CoachEventDetector` (back to one window per skid).

### R43. Drill 6, lift-off in a curve: start speed, the two cues, prompts on the road, end of the run and scoring

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #42 ·
**PR:** #134 · the question on a failed run's score is answered by R51

- **Decided:**
  - **Set-up:** R31's drill 6 place (on the centreline, 60 m before the first 100 m curve, packed
    snow, ESC off and fixed, ABS and TCS on), with the start speed raised from 55 to **62 km/h**:
    about 0.30 g on the arc, the lower bound of V6's limit on packed snow (0.30 to 0.40 g).
    Nothing about the car changes during the run (Product Rule 1). Why the speed (W18, issue
    #111): with the sourced snow tire a gentle lift does not step the tail out, so the skid comes
    from braking in the curve near the limit. A test driver who holds the speed and brakes at the
    cue with the steering held gets a rear-wheel skid the coach detects in every one of 28 inputs
    (pedal 0.3 to 1, ramped over 0.25 or 0.5 s, 0.3 or 0.6 s after the cue). At 55 km/h the tail
    passes the coach's 4° at some pedal levels only (#111's spread); at 63 km/h a quick pedal
    saturates the front first (the coach reports a front skid) in about a third of the inputs, at
    64 km/h in nearly all. Outside the tested range, at
    62 km/h: a stab (full pedal in 0.1 s) 0.3 s after the cue slides the front first, and a light
    pedal (0.2) a second after the cue moves the tail by about 3.4°, under the coach's threshold.
    **Issue #111 is worked around, not fixed:** its question (is the spread of the braked response
    over pedal levels real, or a model artefact?) stays open, and drill 6 ships on the speed
    choice and the check across 28 inputs above.
  - **Two cues, one after the other (R34 review):** an invisible line 60 m into the arc shows
    "**For this drill only: brake now.**" (`STRINGS.coach.drills.liftOff.brakeCue`, our wording,
    citing ICBC Learn to Drive Smart p. 123: "Braking in curves may cause you to skid."; it says
    it is the drill's set-up, so it does not read as advice to brake in a curve); a second line
    **25 m** later (about 1.5 s) shows the drill's cue, "Ease off. Do not brake. Look and steer
    where you want to go." (R34). The brief gains one sentence of our wording: "Keep your speed
    into the curve, and brake when the cue tells you to." A marker's prompt key is a drill's key
    (its cue) or `<drill key>-<field>` for another string of its prompt (`markerPromptText`,
    `src/coach/feedback.ts`).
  - **Prompts on the road, every drill** (`src/ui/drillPrompts.ts`; spec 8.1): one line in the
    upper middle of the view. When a drill starts (or restarts), its brief shows; when the car
    crosses a marker with a prompt (the worker's `markerCrossed` run event), that prompt replaces
    the line, so drill 6's two cues show one after the other. A line stays until the next one, or
    for **12 s** (the brief) or **6 s** (a cue) of simulation time, and goes when the run ends,
    over a menu and in free drive. A later part of a drill (drill 1's second stop) shows its
    markers' prompts but not the brief again. The brief shows as the car starts to roll, not on a
    screen before the run (drills start moving at once): drill 6 gives about 7 s before the brake
    cue. No new wording: the text is the merged coach strings.
  - **End of the run:** completed when the car crosses the end of the arc (`curve-exit`); failed
    on a hit, **as soon as one wheel reaches the snowbank** (its centre 0.4 m past the paved edge,
    where the bank starts to rise, as drill 5 does, R42), when the car stops (under 0.5 m/s for
    1 s: a spin, or a car braked to a stop in the curve), or at **60 s**. Why the bank: the rigid
    bank carries a car that runs wide round the curve (issue #133); in review, a driver who held
    70 or 75 km/h without braking completed the drill on the bank. With the bank check both fail
    (tested). R29: the exit line is about 220 m past the brake cue, further than a spinning car
    slides before it stops, and a stopped car fails, so no tail-first completion; no heading
    check is needed.
  - **Scoring:** `easeOffInSkid`, `brakeReleasedInRearSkid` (weight **2**: "do not brake" is what
    the cue asks the driver to unlearn) and `steerTowardIntendedPath`; W12's weights. Prevention:
    no faster than the start speed from the start to the brake cue.
  - **Scored on the model** (`tests/validation/liftOffDrill.test.ts`, brake 0.3 to 1 at the cue,
    reaction 0.6 s to the slide): easing off and steering where you want to go, 100 (96 to 100
    with reaction times of 0.3 to 1.2 s); the classic mistake, braking harder and holding the
    wheel, 50 to 54 (the car spins and stops); steering where you want to go but keeping the
    brake on, 76 (issue #42: braking during the rear skid scores down).
- **Owner questions:**
  - The skid needs the speed kept to the cue: a driver who coasts from the start loses more
    than 10 km/h before it, gets no skid and loses no technique marks (no skid scores in full,
    spec 8.4; slowing down is the first thing the official technique asks). Should the drill
    instead start closer to the cue, or count a run without a rear skid as not done?
  - A driver who ignores the brake cue gets no skid and full marks for the same reason.
  - **A run that leaves the road can still score about 95** (spec 8.4: the outcome weighs 5 of
    100). In review, braking at the cue, then releasing and centring the wheel ran off the outside,
    failed, 95 (centring counted as steering against the swing); ignoring the brake cue and
    holding the wheel hit the inside cones, failed, 95. A driver who drives off the road and reads
    95 of 100 may learn the wrong lesson. Options: cap the score of a failed run (the
    `failedTotalCap` option, PR #124, R40's owner question), or judge `steerTowardIntendedPath` by the heading
    against the road. Not done here: it changes spec 8.4's scoring for every drill. **Answered by
    R51:** every failed run of every drill is capped at 60, so these runs now score 60; the
    heading-based check was not taken up.
- **Alternatives:** a lift cue only (W18: no skid with the sourced tire); a faster start (64 km/h
  or more: braking slides the front first); a lower rear-skid threshold for this drill (spec 8.2
  sets 4°); the handbrake (not a cause ICBC names, and not in the MVP's controls); 55 km/h with
  a cue to brake harder (a pedal value the driver cannot see on a keyboard, and #111's spread).
- **Why:** the drill sets speed, surface and geometry, and the physics produces the skid (Product
  Rule 1); the technique is ICBC's (Learn to Drive Smart p. 117), and the cues never ask to brake
  and not to brake at once.
- **Where:** `src/scenarios/drill6LiftOff.ts` (`LIFT_OFF_CALIBRATION`), `src/scenarios/drills.ts`
  (`DRILL_SOURCES`), `src/ui/strings.ts` (`coach.drills.liftOff`), `src/coach/sources.ts`,
  `src/coach/feedback.ts` (`markerPromptText`), `src/ui/drillPrompts.ts` (`PROMPT_HOLD`),
  `src/app/session.ts`, `src/ui/style.css` (`.drill-prompt`); tests in
  `src/scenarios/drill6LiftOff.test.ts`, `src/coach/feedback.test.ts`,
  `src/ui/drillPrompts.test.ts`, `tests/validation/liftOffDrill.test.ts`, `tests/e2e/app.spec.ts`.
- **To reverse:** change the values in `LIFT_OFF_CALIBRATION`; the validation test then shows
  whether the coach still finds the rear skid over the range. Change `PROMPT_HOLD` or drop the
  `DrillPrompts` line from `src/app/session.ts` to hide the prompts.

### R45. Input sampled independently of the frame rate, smoothed in the worker per physics step

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #100

- **Decided:**
  - **The main thread posts the devices raw**, as a new `deviceInput` message: each change of the
    held driving keys as soon as its event is dispatched, stamped with the event's own time
    (`KeyboardEvent.timeStamp`), and the gamepad and the mouse every **4 ms** on a main-thread
    timer (the Gamepad API is not available in workers), stamped with the time each sample is
    taken. Nothing is batched per frame. Nothing is posted outside a run (Product Rule 2).
  - **The worker runs the input smoothing** of spec 7 (the keyboard ramps, the speed-sensitive
    keyboard range, the gamepad and mouse rate limits, the device take-over rules, all unchanged
    from R4 and R37) once per 1 ms physics step, on simulation time, with the speed of the
    simulated state. The code stays in `src/input/` (`InputSmoother`), pure, and nothing new acts
    on the car: it is the same smoothing, stepped by the physics clock instead of the display.
  - **The HUD** shows the smoothed input from the snapshot's state, as before, and the driver's
    request before smoothing (the line on each bar) from a new optional `inputDisplay` on the
    snapshot, so the smoothing stays visible (Product Rule 2). The line now updates at 60 Hz with
    the snapshots, up to one snapshot ahead of the bars.
  - **Input latency stays 8 ms** (`INPUT_LATENCY_MS`, W16): each sample is posted in the callback
    that takes it, so it only waits for the worker's next timer tick, as before. A key event
    whose dispatch waited longer than the latency for main-thread work arrives after its step and
    applies on arrival (a late input, counted, as in W16).
  - **The smoothing restarts** from centre and released pedals at each run's start and at resume,
    as the input layer did before (now in the worker).
  - **Protocol:** `deviceInput` and `SnapshotMessage.inputDisplay` are added without a version
    bump; `input` (already smoothed) stays valid for the tests and the dev rate check, and the
    worker uses whichever of the two it received last.
- **Measured** (worker-level test with timestamped key events, `tests/validation/determinism.test.ts`):
  20 key changes over 30 s on the drive pad, at 30 fps with an irregular worker timer and 5 ms of
  main-thread work per frame, and at 144 fps with 2 ms: the same run, gap 0.0 cm (target 1 cm), no
  late input. The same presses smoothed once per frame (the app before this change): 69.1 cm
  apart. With 20 ms of main-thread work per 30 fps frame, 6 of the 20 key changes arrive late and
  the run moves by 3.7 m (information, the limit of an 8 ms latency).
- **Not covered:** browsers deliver `pointermove` about once per frame, so the mouse position the
  timer reads still moves at the frame rate (`getCoalescedEvents` could give sub-frame positions);
  timer callbacks also wait for a busy main thread, so gamepad samples bunch after a long frame
  (each still stamped with when it was read).
- **Alternatives:** (1) a longer latency (25 to 40 ms) so a key event survives a long frame on a
  slow laptop, at the cost of delay in every input (W16: transport delay destabilises the driver);
  (2) keep the smoothing on the main thread, stepped at 1 ms from the timestamps, with the speed
  read from the interpolated snapshots (not the simulated speed, about 17 ms old); (3) stamp a key
  change with the handler's time rather than the event's (no late inputs from dispatch delay, but
  the delay then shifts the press); (4) a shorter timer interval (browsers clamp timers to about
  4 ms).
- **Why:** with the smoothing in the worker, the same hands give the same inputs at any frame
  rate, which W16 left open; the speed-sensitive range reads the simulated speed, not an
  interpolated one; the timer is the only way to poll a gamepad off the frame loop.
- **Where:** `src/input/sampler.ts` (`InputSampler`, `DEVICE_SAMPLE_INTERVAL_MS`),
  `src/input/smoother.ts` (`InputSmoother`), `src/input/keyboard.ts` (change listener),
  `src/worker/loop.ts` (device queue, per-step smoothing, `INPUT_LATENCY_MS`),
  `src/worker/protocol.ts` (`DeviceInputMessage`, `SnapshotMessage.inputDisplay`),
  `src/app/session.ts`, `docs/spec.md` (section 2), `tests/validation/harness/workerRun.ts`
  (`runKeysThroughLoop`).
- **To reverse:** change `INPUT_LATENCY_MS` or `DEVICE_SAMPLE_INTERVAL_MS`; to go back to
  per-frame sampling, have the session smooth with `InputSmoother` each frame and post `input`
  messages (the worker still accepts them).

### R46. Post-run screen: what it shows, its buttons, and where the end-of-session message goes

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #48 ·
**PR:** #137

- **Decided:**
  - **When:** the screen replaces the drill-end notice as soon as the drill is over and scored
    (every part driven, or a part failed); the notice shows only for the moment the result takes
    to compute, or alone if no result can be built. If the driver paused at the run's end, the
    screen shows on Resume. Free drive never gets it: it has no score, its resets keep their
    notice, and its 10 minute recording cap is never shown as a failure (R32).
  - **What, top to bottom:** the drill's title, the outcome ("Completed." or "Not completed:" with
    why the run ended: left the road, hit an obstacle, time ran out, and so on), the score out of
    100, the buttons, then the coaching lines and the events on the left, the stops and the score
    breakdown on the right (one column below 70 rem wide).
  - **Score breakdown:** the six components of spec 8.4 with points earned over points
    available, one decimal; the drill's technique checks under "Correct technique" as a share
    (0 to 100 %). A drill of several parts shows one column per part, a part total row and the
    note "The drill score is the mean of its parts"; a part not driven reads "not driven". When a
    drill caps a failed run's total (R40; every drill since R51), a note says so with the score the run would have had.
  - **Stops:** for every drill with a stop, the speed at braking (in the driver's speed unit),
    the stopping distance and the distance the drill allows, one column per part, so drill 1
    shows dry and packed snow side by side.
  - **Events:** per part, in time order with their times (one decimal second): skid onsets
    (front or rear), the driver's reaction with the inputs it changed, its time from the skid's
    onset and whether it matches the drill's technique, recoveries, overcorrections, pumping,
    obstacles hit, and the run's end. A reaction says which it is: "Your first reaction", "Your
    first correct reaction" (after a wrong one), or "The slide grew again. Your next reaction"
    (a reaction window the coach opened again, R44). A part with no event before its end says
    "No skid or other event." At most 12 per part, then "and N more". These texts are plain
    statements, not coaching.
  - **Coaching:** exactly the lines `feedbackLines` gives (R34), each with its cited source,
    labelled "What happened", "To work on" or "Well done"; for a drill of several parts, each line
    once, "Nothing to correct" dropped when another part has something to correct, and each "To
    work on" label followed by the parts it came from ("To work on (packed snow)").
  - **Buttons:** Retry (focused; also R) restarts the drill from its first part with the loaded
    world (about 70 ms in the headless test); Replay is shown disabled, with "Replay comes in a
    later version", until #49 lands (`setReplayAvailable`); Drill list (also Esc).
  - **End-of-session message:** shown on the drill list once the driver leaves a post-run screen,
    below the list: the three lines and the ICBC and DriveBC links of `STRINGS.coach.endOfSession`
    (R34), opening in a new tab. The panel is compact (smaller text, the two links on one line)
    so the list's Back button stays on screen at 1280x800 with all seven drills.
- **Alternatives:** (1) a separate end-of-session screen between the post-run screen and the drill
  list (one more click every time); (2) the message on the post-run screen itself (crowds the
  lesson of the run); (3) points rounded to whole numbers (rows would not add up to the total);
  (4) Replay hidden until #49 (the hook stays either way).
- **Why:** the concept ranks technique over outcome, so the coaching comes first and the outcome
  is one line; the stops side by side are drill 1's lesson; Retry first and instant keeps the
  practice loop short (issue goal: "restart instantly").
- **Where:** `src/ui/postRun.ts` (`postRunView`, `buildPostRun`, `buildEndOfSession`,
  `MAX_EVENTS_PER_PART`), `src/ui/strings.ts` (`STRINGS.postRun`), `src/app/app.ts`,
  `src/ui/style.css`.
- **To reverse:** the texts are in `STRINGS.postRun`; the order of the sections is in
  `buildPostRun`; the end-of-session panel is placed in `startShell` (`src/app/app.ts`).

### R47. Replay viewer and telemetry strip: controls, cameras, what the strip shows, and the 30 fps check

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #49 ·
**PR:** (this PR)

- **Decided:**
  - **Where:** Replay (also P) on the post-run screen opens the run on the road with a panel along
    the bottom; "Back to the results" (also Esc) returns to the post-run screen with Replay
    focused. Replay is enabled whenever the drill's parts left a replay; otherwise it stays
    disabled with R46's note, which now reads "No replay was recorded for this run." Free drive gets no replay: its replay is
    posted only when a run ends (a reset), so its pause menu has none to show yet.
  - **Playback:** it starts playing at real time (1x) from the start, as the driver saw it, in the
    chase camera. Play and pause (Space), speeds 0.25x, 0.5x and 1x, a scrubber, the arrows step
    1 s (Shift: 0.1 s) and pause, and keep stepping while held, C switches chase and top-down, dragging across the strip
    scrubs. Reaching the end pauses; Play then starts again from the beginning. A drill of several
    parts (drill 1) has a button per part. The 3D picture is framed above the panel, so the car
    stays in sight in both cameras. Cones the car hit disappear at the moment of the hit.
  - **Frames:** the recorded snapshots only (W6): the frame at time t is the snapshot recorded at t,
    or the blend of the two around it made the same way as the live view (needed for smooth slow
    motion: 60 Hz at 0.25x would otherwise step at 15 Hz).
  - **Strip, top to bottom:** speed (driver's unit, scale to the run's top speed); steering (left
    up, full lock = full height); throttle (green) and brake (red); front (blue) and rear (yellow)
    slip angle, the mean of each axle's two wheels, in degrees; yaw rate (white) against target
    (violet dashed) and ESC's target (fainter violet dotted) in degrees per second; ABS, TCS and
    ESC as bars while active. Signed rows scale to the run's largest value, at least 3 degrees
    (slip) and 10 degrees per second (yaw), so a calm run is not blown up. The strip takes about a
    third of the view's height, 272 px at 1280x800 (slip and yaw rows about 45 px) up to 380 px.
    Event markers (triangle and line) for skids (red), reactions (green when they match the drill's
    technique, yellow when not), back in control (blue), overcorrections (pink), pumping (cyan) and
    hits (white), each its own colour, with a legend under the strip.
  - **Yaw rate target:** the linear bicycle model's steady state r = Vx·δ / (L + K·Vx²), uncapped
    (`bicycleYawRate`): what the steering asks for, and the target the Skid marker measures
    against (a front skid is a shortfall of more than 20 %). In a front-wheel skid the actual yaw
    rate lies visibly under it. ESC's own target (`VehicleState.yawRateTarget`, the same capped at
    μ·g/|Vx| with ESC's friction estimate) is drawn as a second, fainter line: at the limit that
    estimate falls to the friction the tires find within about half a second, so the capped line
    drops onto the actual yaw rate (with every aid on, 60 km/h on packed snow: actual 0.23 rad/s,
    target 0.54, ESC's 0.23, half a second into the plough; `src/coach/telemetry.test.ts`).
  - **Reference trace (#51):** an optional `referenceTrace` per drill part
    (`DrillPart.referenceTrace`, a list of time, steer, throttle and brake samples with a note on
    who recorded it), drawn dashed under the driver's steering and pedals, its legend entry shown
    only when present. Drills 1 to 7 have one since R48.
  - **30 fps check:** headless Chromium draws WebGL in software here and on CI, which holds every 3D
    view of the app near 10 fps, replay or not (the `?scene` view measures the same). The
    automated check therefore scrubs a 90 s replay without the WebGL draw (everything else of the
    frame runs, through the same `ReplayFramer` the app uses) and requires over 30 fps and under
    2 ms of main thread per frame for the replay's part (it holds 60 fps and about 0.3 ms), and
    with the draw checks that scrubbing is no slower than playing. The absolute frame
    rate with the draw is a release QA check on real GPUs.
- **Alternatives:** (1) start paused, or at 0.5x (the driver would first see a still or slowed
  picture of a run they just drove); (2) the strip in its own screen without the 3D view (loses
  the link between the trace and what the car did); (3) a separate `?replay` page outside the app
  for the fps check only, without the viewer's real code (would not test what ships); (4) the
  coach's uncapped yaw target alone, or ESC's capped target alone (the first hides the line ESC
  acted on; the second hides a front-wheel skid, since it falls onto the actual yaw rate within
  about half a second at the limit); (5) re-simulating from the
  inputs for exact frames between snapshots (W6 forbids it).
- **Why:** spec 8.3 and W6; slow motion and scrubbing are for seeing the moment the grip went and
  what the driver did with their hands and feet then; the strip puts both on one time axis.
- **Where:** `src/ui/replayViewer.ts`, `src/ui/telemetry.ts`, `src/coach/telemetry.ts`,
  `src/render/replayPlayback.ts`, `src/render/replayView.ts` (`ReplayFramer`),
  `src/render/cameras.ts` (`frameAbovePanel`), `src/app/replay.ts`,
  `src/app/session.ts` (`startReplay`, `drillReplays`), `src/app/app.ts`, `src/ui/strings.ts`
  (`STRINGS.replay`, `STRINGS.telemetry`), `src/ui/style.css`, `src/render/devReplay.ts`
  (`?replay`), `tests/e2e/replay.spec.ts`.
- **To reverse:** the start speed and camera are `DEFAULT_REPLAY_SPEED` and
  `DEFAULT_REPLAY_CAMERA`; the rows, colours and scale floors are at the top of
  `src/ui/telemetry.ts`; the texts are in `STRINGS.replay` and `STRINGS.telemetry`.

### R49. Development views (`?scene`, `?worker`, `?replay`) stay in the production build

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #55 ·
**PR:** (this PR)

- **Decided:** the three development views stay reachable on the deployed site, by adding
  `?scene`, `?worker` or `?replay` to its address. The security review (#55) noted them as a low
  finding; it is accepted, not fixed. Each view only draws a test scene, a synthetic replay or the
  physics worker's step rate from its own URL flags: it reads no stored data, sends nothing, and
  shows nothing the default page does not already ship in its code.
- **Alternatives:** (1) gate them behind `import.meta.env.DEV`, so a production build leaves them
  out (the browser tests run against the production build through `vite preview`, and the release
  QA opens `?worker` and `?scene` on a build, so both would lose them); (2) a separate test build
  with the views and a release build without (two builds to keep in step, and the tests would no
  longer check the build that ships).
- **Why:** the tests and the manual checks should run on exactly what ships; the views are loaded
  on demand, so the default page does not grow, and they open no new way in.
- **Where:** `src/main.ts`, `tests/e2e/` (`smoke`, `highway`, `replay`, `worker`),
  `playwright.config.ts` (`webServer` runs `vite preview` on a build), `docs/release-qa.md`,
  `docs/reports/mvp-security.md` (L2).
- **To reverse:** wrap the three `import()` calls of `src/main.ts` in `if (import.meta.env.DEV)`
  and point Playwright's `webServer` at the dev server, or drop the tests that use the views.

### R48. Reference input traces of drills 1 to 7: who recorded them, on what, and where they live

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #51 ·
**PR:** (this PR)

- **Decided:**
  - **Who recorded them:** not a person. Each trace is the run of the scripted correct-technique
    driver the drill's own tests already use (tests/validation/*Drill*.test.ts), driven through
    the real vehicle model, Rapier world and run rules at the 1 ms production step, recorded as
    the worker records a run. Drill 1: hold 50 km/h, brake hard at the line and hold (each part).
    Drill 2: press hard 0.75 s after the line, hold, steer into the left lane. Drill 3: threshold
    braking at 0.28, a quarter turn into the free lane, then straight. Drill 4: a steady 0.3
    throttle, TCS on. Drill 5: lift off 0.75 s after the front goes light, add no lock. Drill 6:
    brake 0.5 at the cue, then off the brake and steer where you want to go. Drill 7: the lane
    change, then straighten as the car straightens.
  - **On which input device:** synthetic analog input: continuous steering and pedal values, as
    a gamepad or wheel gives. Drills 2, 4, 5, 6 and 7 are driven at the 1 ms step, and the
    closed-loop drivers among them (drills 2, 5, 6 and 7) adjust their inputs every step (1 kHz).
    Drills 1 and 3 are driven through the worker loop at 60 Hz frames, so their inputs change at
    most once a frame (drill 3's steering moves in 16.7 ms stairs). A later recording by a person
    on a 60 Hz gamepad should be compared with the 60 Hz traces, not judged against a 1 kHz
    controller. Not keyboard-equivalent: a keyboard driver's ramps would look different.
  - **Like a person's hands:** the drill 2 driver holds the wheel still once the car is below
    2 m/s (its path-following gain grows as the speed falls and would otherwise turn the wheel
    over a full turn in the last metre), and the drill 7 driver's steering moves at most 2 units
    a second (about 1050 deg/s at the steering wheel: centre to full lock in 0.5 s, a fast,
    practised movement), so its switch from the planned lane change to the counter-steer is not
    a reversal in one step. Every trace, driven again, moves the steering at most 0.035 in one
    step and at most 0.1 while the car is below 2 m/s.
  - **Labelled:** the strip's legend reads "reference (scripted)" until a person records them.
  - **To be re-recorded by a skid-course driver in the beta (#57):** a skilled human recording,
    on a gamepad, is the later improvement; the scripted traces show the technique, not a
    person's hands. Each trace's `note` says so.
  - **Stored as:** one JSON file per drill part in `src/scenarios/referenceTraces/`
    (`<drill id>.<part id>.json`: the note and samples of time, steering, throttle and brake),
    joined to the drill's parts by the registry (`DrillPart.referenceTrace`). Each is the
    recorded input simplified to the points where it changes course: joined by straight lines,
    as the strip draws them, the trace stays within 0.002 of every recorded step on every
    channel. The traces are 2 to 94 samples, 0.4 to 7 KB each.
  - **Checked:** each trace, driven again open loop through the model, completes its drill and
    scores at least 85 (all score 99.5 to 100) and moves the steering as hands do (above), every
    part of drills 1 to 7 has one, and every file is under 200 KB (`tests/validation/referenceTraces.test.ts`).
    `scripts/generate-reference-traces.sh` writes them again after a change to the model, a drill
    or a driver.
  - **One hook, not two:** the scenario format's unused `ScoringHooks.referenceTraceId` (null in
    every scenario) is removed; the trace belongs to the drill part, since drill 1 needs one per
    part. The scenario format version is unchanged: no stored data carried the field.
  - **Strip:** a reference longer than the driver's run is cut at the run's end.
- **Alternatives:** (1) a fixed 20 Hz sampling (simpler, but a brake stamped on smears over 50 ms
  and a held pedal costs 20 samples a second); (2) the trace id on the scenario
  (`referenceTraceId`; one per scenario, so not drill 1's two parts); (3) wait for a person to
  record them (no reference until the beta).
- **Why:** issue #51 and spec 8.3 ("recorded once by the developers and stored with the drill");
  nobody could record tonight, and a driver that the tests already hold to the official technique
  gives a reference that is correct, reproducible and regenerated whenever the physics changes.
- **Where:** `src/coach/referenceTrace.ts`, `src/scenarios/referenceTraces.ts`,
  `src/scenarios/referenceTraces/`, `src/scenarios/drills.ts` (`withReferenceTraces`),
  `src/ui/telemetry.ts`, `src/ui/strings.ts` (`STRINGS.telemetry.legend.reference`),
  `tests/validation/harness/referenceTrace.ts` (`steerRateLimited`), the `reference trace`
  test of each drill test, `tests/validation/referenceTraces.test.ts`,
  `scripts/generate-reference-traces.sh`.
- **To reverse:** delete a drill's entry in `REFERENCE_TRACES` to show no reference for it; the
  tolerance is `REFERENCE_TRACE_TOLERANCE`; the note is `REFERENCE_TRACE_NOTE`; the steering rate
  limit is `REFERENCE_STEER_RATE`; drill 2's hold speed is `REFERENCE_RELEASE_SPEED`
  (`tests/validation/absStopDrill.test.ts`).

### R50. Reference laptop for the frame-rate and physics budgets, and how they are measured

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #53 ·
**PR:** (this PR)

- **Decided:**
  - **Reference laptop:** a 2021 business laptop with an 11th generation Intel Core i5-1135G7
    (4 cores, 8 threads) and its **Intel Iris Xe** integrated graphics (80 execution units), 8 GB
    of **dual-channel** memory (Iris Xe falls back to the slower "UHD Graphics" mode with a single
    memory stick), a 1920x1080 60 Hz display, Windows 11 and current Chrome, on mains power.
    Examples: Dell Latitude 5420, Lenovo ThinkPad T14 Gen 2 (Intel), HP EliteBook 840 G8. Any of
    them, borrowed or second-hand, will do; the run records the exact model.
  - **What passes (spec 10):** free drive on the mountain highway at the medium preset, browser
    full screen at 1920x1080: the `/?perf` readout shows at least 59 fps and a mean main-thread
    time per frame under 12 ms on the straight at the start, on the bridge and in the shaded curve;
    the low-frame-rate and "running slow" warnings never show; in a 10 s DevTools performance
    recording, no main-thread frame goes over 12 ms more than occasionally and the physics
    worker's busy time is under 10 % of the recording (1 s of busy time per 10 s). The steps are in
    `docs/release-qa.md` (issue #53 entry).
  - **The `/?perf` readout:** the app's driving view shows, only with `perf` in the URL, the frame
    rate, the mean and 95th percentile main-thread time of the frame callback, the share of it in
    the `renderer.render` call, and the draw calls and triangles of the last frame. Drivers never
    see it.
- **Alternatives:** (1) an AMD laptop of the same year (Ryzen 5 5500U, Radeon Vega 7), similar
  graphics, a good second reference; (2) an older 8th generation Intel laptop with UHD Graphics 620 (2018 to 2019), a harder
  target that would push the medium preset down; (3) an Apple M1 laptop, too strong to stand for a
  five-year-old laptop; (4) measuring the frame rate only with DevTools, without a readout (harder
  to repeat for a tester who is not a developer).
- **Why:** spec 10 asks for "a five-year-old laptop with integrated graphics (Intel Iris Xe class
  or equivalent)"; the i5-1135G7 was a very common chip in 2021 business and consumer laptops, so
  many drivers own one or something close, and it is cheap second-hand. Dual-channel memory is named because a
  single-stick laptop of the same model has a markedly weaker GPU and would fail for a reason
  that is not ours.
- **Where:** `docs/release-qa.md` (steps), `docs/reports/mvp.md` (Performance), `src/app/session.ts`
  and `src/render/frameStats.ts` (the `?perf` readout).
- **To reverse:** name another machine here and in the release QA entry; the readout stays useful
  on any machine.

### R51. A failed run scores at most 60, in every drill

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #138
(the related bullets) · **PR:** (this PR) · answers the open questions on a failed run's score in
R40, R43 and R44

- **Decided:**
  - **A run that ends failed scores at most 60, in every drill:** a hit, leaving the road, stopping
    short of the end, the time limit, any failed outcome. The drill registry gives every drill the
    cap once (`DRILL_FAILED_TOTAL_CAP`, through the existing `ScoreOptions.failedTotalCap`), so no
    drill carries its own copy; a drill could still set its own value, none does.
  - **A drill of several parts that fails is held to the same cap** (drill 1, `drillResult` in
    `src/coach/drillResult.ts`). Its score is the mean of its parts, so a good dry stop (95) and a
    failed snow part (capped at 60) would average about 78; the drill's total is capped at 60 when
    its outcome is failed, and the note gives the mean of the parts before any cap.
  - **No technique qualifier.** Three review rounds of drill 3 (R40) found that every rule that
    spared a correct technique that fails narrowly also caught one, so the cap is flat.
  - **The components stay as computed.** The score breakdown and the coaching lines still say what
    went right and what to work on; only the total is capped. The results screen says so: "A
    failed run scores at most 60: this run would have scored N." (the note R46 added for R40's
    cap, now shown in every drill).
  - **Free drive is unaffected** (it has no score). The 10 minute recording cap is not a failure
    of a drill (R29, R32): every drill's time limit (60 s at most) ends the run long before it.
- **Scores of failed runs, before and after, on the model** (the drill validation tests, worker
  loop at 60 fps, `tests/validation/`):

  | Drill | Failed runs in the tests | Before | After |
  | ----- | ------------------------ | ------ | ----- |
  | 1, feel the grip | none fails in the validation tests; `drillResult.test.ts`: a dry stop at 95, then the snow part fails (90 before its cap) | 92.5 | 60 |
  | 1 | the dry part fails (the snow part is not run and counts 0) | half the part, up to 50 | 30 at most |
  | 2, ABS stop | hit the obstacle (coasting, pumping) | 63 to 80 | 60 |
  | 3, braking without ABS | light pedal or none into the cones | 80 to 83 | 60 |
  | 3 | threshold or locked-then-eased stop, 0.3 to 0.5 s late, clips the cones | 86 to 94 | 60 |
  | 3 | stamp and hold, 0.5 s late, into the cones | 50 to 65 | 50 to 60 |
  | 4, hill start | time limit (no pedal, wheelspin) | 56 to 95 | 56 to 60 |
  | 5, understeer | left the road (no input, keeping the throttle, adding lock) | 44 to 95 | 44 to 60 |
  | 6, lift-off | left the road (70 to 75 km/h held), or spun and stopped | 50 to 76 | 50 to 60 |
  | 6 | R43's review runs off the road without a skid | about 95 | 60 |
  | 7, overcorrection | overcorrected into the cones | 56 to 77 | 56 to 60 |
  | 7 | R44's hit on the cones without a skid | about 95 | 60 |

- **What it changes in the rankings (honestly):**
  - A light pedal or no braking into drill 3's cones (60) now ranks under a completed stamp and
    hold without steering (about 70), which it outranked before (R40's known limit). It **still
    ranks above** a completed stamp and hold with steering (about 55: the front skid it did not
    answer costs the reaction-time points). Under 55 would take a cap of about 50, which R40's
    round 2 tried and dropped. The validation test pins both orderings.
  - **A late but correct technique that clips a cone and a crash without braking both score 60**
    when both would score above 60 before the cap; the total no longer tells them apart. The
    breakdown does (drill 3: about 94 against about 80 before the cap, the gap in the technique
    and reaction points, with the "would have scored" note). **The coaching lines do not, in
    drill 3:** a late threshold stop at 0.28 and a run without braking both get the same two lines,
    the failed run and the threshold braking line (the late stop's braking misses part of the
    check too). A line that says the braking was right but late is a possible follow-up (coaching
    wording, a section 10 decision).
  - A late threshold stop, or a locked brake eased off, that clips drill 3's cones (60) ranks under
    a stamp and hold that stops short (about 70): the cost of a flat cap that R40's round 2 named.
    From 0.5 s late, where the stamp and hold also hits the cones, both are capped and tie at 60.
    The validation test keeps the ranking of the components (before the cap, the correct technique
    is more than 10 points above in every case) and pins the new order of the totals.
  - Every other ranking test still holds, unchanged: drills 2, 4, 5, 6 and 7 (the correct
    technique, completed, more than 15 to 25 points above the classic mistake), and in drill 3 a
    completed threshold stop more than 10 points above every locked stop and every failed run.
- **Alternatives:** no cap (R40's option a: a failed run could read 95 of 100); a cap with a
  technique qualifier (R40's option d: three rounds, each caught a correct technique); a heavier
  outcome weight (R40's option c: changes spec 8.4's weights for every drill, and a completed
  locked stop would gain as much as a failed run loses); a cap of 50 (would also put a failed run
  under a completed stamp and hold with steering, and a late correct stop under it too); a cap per
  drill (seven values to keep in step, for the same rule).
- **Why 60:** under a completed run with a locked or stamp-and-hold stop that does not also steer
  (about 70), and well under the about 95 that a failed run without a skid reached before, so a
  run that ends badly does not outrank finishing the classic mistake; a correct technique that
  fails narrowly still scores 60 rather than 50.
- **Where:** `src/coach/score.ts` (`DRILL_FAILED_TOTAL_CAP`, `ScoreOptions.failedTotalCap`),
  `src/scenarios/drills.ts` (`createDrillRegistry`), `src/coach/drillResult.ts` (the drill's
  total), `src/ui/postRun.ts` (the note), spec 8.4; tests in `src/scenarios/drills.test.ts`,
  `src/coach/drillResult.test.ts`, `src/ui/postRun.test.ts`, `tests/validation/absOffDrill.test.ts` and the other
  drill validation tests, `tests/e2e/app.spec.ts`.
- **To reverse:** change `DRILL_FAILED_TOTAL_CAP`, or drop it from `createDrillRegistry` (no cap,
  as before); the drill 3 validation test then shows the orderings it pins.

### R52. Graphics upgrade, light, sky and ground: winter sun, sky, tone mapping and PBR snow

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #108 ·
**PR:** #151

- **Decided:**
  - **Light:** a clear winter day with a low sun, 21 degrees above the horizon (a December noon in
    southern BC), a little warm, from the front left of the scenario frame. Sky light is pale blue,
    so snow out of the sun turns cool blue, as it does on a sunny winter day. Shadows from the sun
    are clearly darker than before (the sky light was lowered against the sun), with soft edges
    (three.js PCF filter, radius 2 texels at medium, 3 at high), on a 24 m square that follows the
    car and steps in whole shadow-map texels so the edges do not crawl.
  - **Screen:** ACES Filmic tone mapping, exposure 0.8, sRGB output: bright snow rolls off
    instead of clipping to flat white. AgX was tried and left grey and flat on snow.
  - **Sky:** a gradient dome (pale blue overhead, hazy pale grey-blue at the horizon, a warm glow
    around the sun); the fog has the horizon's colour, so distant snow melts into the sky. The fog
    keeps its distances (it starts at 60 m on every preset and is opaque at the draw distance).
  - **Ground, medium and high:** physically based materials with roughness and normal maps. Packed
    snow: a step greyer than the plowed bank beside it, so the road's edges read; wheel tracks
    packed darker and polished glossy by tires (they catch the sun at a low angle); the centre
    line and edge lines partly covered (a thin film of snow over the whole line, brighter patches
    where traffic wore it thin) but readable along their length as lane cues (R9), with paint as
    matte as the snow so the sky's reflection does not wash it out at a low angle; fine snow
    grain. Dry asphalt: dark and rough, a faint damp sheen just inside the snow at each edge that
    stays out of the wheel paths, a little snow at the edge.
  - **Looks only, no grip:** the glossy wheel tracks, the damp sheen and every other mark on the
    road are drawn, nothing more. They have exactly the grip of the rest of the lane: the tire
    model gives one grip per surface type (packed snow, dry asphalt) across the whole lane
    (Product Rule 1, graphics never change handling). A driver should not read a polished track
    in the simulator as more slippery than the snow beside it. Terrain and snowbanks: soft,
    lumpy snow (smooth shading instead of flat facets), gentle variation in brightness over tens
    of metres, greyer plowed snow on the bank next to the road. The terrain keeps the collider's
    exact shape: the soft look is shading, not moved vertices.
  - **High adds:** finer snow maps with scattered ice-crystal facets that glint in the sun, and
    stronger texture filtering. **Low** keeps the flat-shaded, colour-only look of the MVP (no
    environment light, no shadows), under the new sun, sky and tone mapping.
  - **Quality presets** gain explicit fields for these costs (`shadowSoftness`,
    `physicalMaterials`, `environmentLighting`, `snowSparkle`, `textureAnisotropy`); spec 9 says
    presets now also change material and lighting detail, never the physics.
- **Alternatives:** Three's physical `Sky` shader (bluer, but its horizon colour cannot be matched
  to the fog exactly, and it costs more per pixel); an overcast sky as before (no shadows to read
  the road by); moving terrain vertices for lumpier banks (the driver would see a bank the
  collider does not have); height-dependent fog (the terrain's relief is a few metres, so it would
  not show).
- **Why:** #108: a clear step toward realism a person notices at once. The cues are those a driver
  reads on a winter road: lane markings partly under snow, glossy polished tracks, plowed
  banks, blue shade. Product Rule 1: all visual, the surface and grip come from the scenario and the tire
  model unchanged.
- **Where:** `src/render/scene.ts`, `src/render/sky.ts`, `src/render/quality.ts`,
  `src/render/materials/` (road, terrain, noise, textures), `src/render/roadMesh.ts`; W19.
- **To reverse:** set `physicalMaterials` and `environmentLighting` off in every preset for the
  old ground; the sun direction, colours and exposure are constants in `scene.ts` and `sky.ts`.

### R53. Graphics upgrade, car and roadside: what each quality preset draws, and the look

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #108 ·
**PR:** #152

- **Decided:**
  - **Quality presets** (spec 9) gain four explicit fields (`src/render/quality.ts`): the
    material tier of the car and the roadside objects (`basic` at low: Lambert or a plain
    standard material, colour maps only; `pbr` at medium and high: standard and physical
    materials with generated maps), the car's mesh detail (fewer segments at low: about 5,500
    triangles against 14,500), a little snow on the car's roof and at the base of the
    windscreen (high only), and the share of the roadside trees drawn (40 % at low, evenly
    thinned; all at medium and high). Shadows, draw distance and pixel ratio are unchanged.
  - **Car:** a generic modern sedan, no brand (W11), red paint with a clear coat at medium and
    high, dark tinted glass with body-coloured pillars, black trim (grille, intakes, wheel wells,
    mirror stalks), head lamps glowing as daytime running lights, tail lamps and a light bar that
    glow brighter as soon as the brake pedal is pressed (read from the driver input, as a real
    brake-light switch), 215/55 R17 tyres with a tread pattern, five double-spoke rims.
  - **Driver camera:** a minimal cabin frames the view from the seat: a dark dashboard across the
    bottom (its top edge about 21° below the horizon, so it hides only the near half of the
    hood; the rest of the hood stays visible to judge where the car points), a low instrument
    hood in front of the driver, the A-pillars, the roof's edge along the top (from about 27°
    above the horizon) and an interior mirror at the top right (about 30° right, 17° up; it
    shows no reflection). The parts sit where they appear in a compact sedan from the driver's
    seat, about 120 triangles in one matte draw call; the door mirrors are hidden for this
    camera only, and the cabin is not drawn by the chase and top-down cameras. The field of
    view setting is unchanged. The paint's clear coat is thinner and its sky reflection dimmer
    than at first, so the hood reads as red paint, not a pale glare.
  - **Trees:** snow-laden spruces (three branch layers, 7 to 17 m tall, varied tint and taper):
    dark green needles on the steep skirt of each layer and snow on its shallow upper face (the
    snow follows each facet's slope), from 10 m beyond any road's paved edge out to the terrain's
    edge, thinner near the road and in clusters, none in the creek under the bridge. Scenery
    only: no collider, no shadow. Low draws 40 % of them, for margin on a weak laptop.
  - **Guard rails:** drawn as a galvanised W-beam (two ridges) on posts. Until now each rail's
    collider boxes were also drawn, as a grey wall that hid the beam and the posts; they are no
    longer drawn (the collider is unchanged). The beam's face toward the road is the collider's
    face, so a car stops against the steel it sees; behind the beam, the collider fills the space
    the posts' blockouts would.
  - **Start of a run:** after a new road loads or the quality preset changes, the run's clock
    starts only once the new materials are compiled and drawn (`src/app/session.ts`). The screen
    may hold still for a moment before the run starts, never while it goes.
  - **Cones:** orange with two white retroreflective collars on a black base plate.
  - **Bridge:** concrete with a mottled surface; the frozen creek has a soft sheen.
- **Alternatives:** (1) a car model file (glTF) from an outside source (a download and a licence;
  W11 chose code); (2) all trees at low too (they are instanced, but a weak laptop gains margin
  from fewer), or a shorter tree draw distance at low (thinning keeps the forest's look); (3)
  tree shadows (the sun's shadow covers only the 24 m around the car, which no tree reaches);
  (4) keep drawing the rails' collider boxes (they hid the rail and cost a draw call per 2 m);
  (5) for the driver camera, a modelled door mirror instead of the cabin (it shows at the edge of
  the view without framing it, and a mirror with a working reflection costs a second render), or
  no cabin at all (the hood alone, with the door mirror floating in the corner).
- **Why:** the owner asked for a clear step toward realism before the simulator is shared
  (2026-12-18, #108); a car, rails and trees that read as real ones are what a driver looks at
  most. Product rule 1 holds: the render reads the physics state and never writes it.
- **Where:** `src/render/sedan.ts`, `src/render/sedanGeometry.ts`, `src/render/sedanInterior.ts`,
  `src/render/trees.ts`,
  `src/render/objects.ts`, `src/render/guardRail.ts`, `src/render/bridge.ts`,
  `src/render/materials/`, `src/render/quality.ts`.
- **To reverse:** set the preset fields back (`materialTier: 'basic'` everywhere gives the old
  cost), or revert the PR.

### R54. Graphics upgrade, wheels: tire tracks and snow spray, and the cabin's mirror

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #108 ·
**PR:** the tracks and spray PR

- **Decided:**
  - **Tire tracks:** on packed snow each wheel leaves a track where its contact point has been,
    taken from the car as it is drawn (render state only). A rolling tyre prints its tread: snow
    pressed a step darker and a little glossier than the snow beside it, with the block pattern
    of a winter tyre and soft edges. A sliding tyre (slip angle above about 6°, or a wheel locked
    or spinning, from the slip the physics reports) leaves a wider, smoothed mark: its width is
    the tyre's width and contact patch length seen across the direction it moves, plus the snow
    it pushes aside, and the tread blocks smear into streaks. No tracks on dry asphalt or in the
    air. Tracks fade out over the last third of their length behind the car: 60 m at low, 150 m
    at medium, 300 m at high (`trackLength`, a new preset field), and are cleared when a run
    restarts or a replay goes back in time (a jump forward leaves a gap). One draw call for all
    four wheels.
  - **Snow spray:** small soft white particles thrown from the wheels on packed snow, a little at
    speed and much more with slip (wheelspin, a locked wheel, a slide), tossed higher the faster
    the tyre slips, falling and fading within about a second. None at low, up to 240 at once at
    medium, 640 at high (`sprayParticles`, a new preset field). One draw call.
  - **Looks only, no grip and no cue the physics does not give:** the tracks and the spray are
    drawn from the state the car is drawn from and nothing reads them back. A fresh track has
    exactly the grip of the snow beside it (Product Rule 1, as in R52). A smeared mark appears
    only where the tyre model reports a slide, so it shows what the car did, never a slide the
    physics did not produce.
  - **Cabin (R53 follow-up):** the dashboard and the roof's edge reach just inside the body sides,
    and a dark lower dashboard toward the knees and door trim under the side windows hide the
    body's belt line, which runs through the cabin inside the car model, so no gap and no red
    paint show at a wide field of view (checked up to 90°: the bottom of the view is dark trim,
    and the lower left corner looks out through the side window). The interior mirror moves from about 30° right and 17° up to
    about 32° right and 12° up, mounted on the windscreen by a short stem, so at 1280x800 it sits
    under the HUD's grip and heading panel and right of the coaching text instead of behind the
    panel. The HUD is unchanged.
- **Alternatives:** (1) decals projected onto the road (exact on any surface, but a draw call or
  a shader pass per mark); (2) tracks that never fade (memory grows with the drive); (3) spray at
  low too (a few hundred points are cheap, but low is kept for the weakest laptops); (4) moving
  the HUD panel instead of the mirror (the panel's place is shared by every view; the mirror is
  only in the driver view); (5) rebuilding the tracks from the recording after a replay scrub
  (exact, but a larger change; the tracks start again from a point scrubbed back to).
- **Why:** #108: what the wheels leave in the snow is what a driver sees of a skid in the mirror
  and in a replay, and it makes the road look driven on. Product Rule 1 holds: render only.
- **Where:** `src/render/tireTracks.ts`, `src/render/snowSpray.ts`, `src/render/wheelEffects.ts`,
  `src/render/materials/tracks.ts`, `src/render/materials/spray.ts`,
  `src/render/materials/proceduralMaps.ts`, `src/render/sedanInterior.ts`,
  `src/render/quality.ts`.
- **To reverse:** set `sprayParticles` to 0 and `trackLength` to 0 in every preset (a zero
  length draws no track), or revert the PR; the mirror's place is `INTERIOR_LAYOUT.mirror`.

### R55. Graphics upgrade, trees: BC conifers in winter, near and far

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #108 ·
**PR:** #157

- **Decided:** (replaces the "Trees" bullet of R53; placement and density are unchanged)
  - **Species:** three BC conifers in seeded stands about 120 m across, each favouring one species
    with the others mixed in: spruce (Engelmann, white or Sitka: a cone of drooping branches to the
    ground, about half the forest), subalpine fir (a narrow spire of short, flat sprays, about
    30 %) and lodgepole pine (a bare trunk to about 40 % of its height and a short crown of
    up-swept branches with tufts of long needles, about 20 %). Heights stay 7 to 17 m; each tree
    gets its own width (from its species' usual width to half as wide again), turn, a lean of up to
    3 degrees, tint and snow load. Real Engelmann spruce and subalpine fir are narrow, but trees
    that grow at a road's edge in the open have fuller crowns, and the roadside stands should read
    as full as the old cones: the crowns are wide at the base, with extra branches in the lowest
    whorls. No dead snags or bare aspens for now.
  - **Near trees** (within 80 m at medium, 160 m at high): a trunk and branch cards, about 250 to
    480 triangles per tree. Each branch is two crossed alpha-tested cards from the trunk out, in
    whorls up the trunk, shorter toward the top: one seen from the side (the branch, its hanging
    branchlets and needles, snow resting on top) and one seen from above (a frond with snow clumps
    on its upper face only). Three crossed core cards fill the crown, so the gaps between branches
    show dark needles rather than sky. The silhouette is ragged and see-through at the edges.
  - **Far trees:** one impostor per tree, turned toward the camera about the vertical, showing the
    same species model drawn from the side at load, so a far tree looks like the near one. Near
    and far cross-fade over 12 m with a screen-door dither (no blending, no sorting). Low draws
    impostors only.
  - **Snow:** on the upper side of every branch and in clumps on the branchlets, from 75 % to
    110 % of the textures' snow per tree. Trees in a shaded corner (spec 6.2) are darker and bluer
    by the same factor as the ground there. The snow fades out of a tree's texture as it shrinks
    into the smallest mipmaps (from about 180 m at 1280x800 and 250 m at 1920x1080 for the far versions, since it depends on
    the window size), so distant trees read as dark
    green-grey shapes softened by the fog rather than pale specks; the far versions also fill in
    at a distance, so a far stand is a solid silhouette.
  - **Textures:** generated at load (W19), painted in a worker so the page does not stall while
    they are made (about 150 ms off the main thread); the trees are invisible for that moment
    after the first load. If the worker has not answered within 4 s, the textures are painted on
    the main thread instead, so the trees never stay invisible. No specular sheen on needles and
    snow, so cards seen edge-on do not catch the sky.
  - **Cost:** the trees are drawn in four draw calls whatever their number (one impostor mesh,
    one near mesh per species), against one per 200 m cell before.
  - **Test:** the end-to-end highway test now records the reset notice in the page instead of
    polling for it during its 1.5 s, which software rendering's long frames could miss.
- **Alternatives:** (1) keep the low-poly cones with better snow (cheap, but they read as cones,
  which the owner flagged); (2) tree model files (glTF) from an outside source (a download and a
  licence, W19); (3) impostors rendered on the GPU at load (needs the renderer when the trees are
  built; the CPU drawing is deterministic and tested); (4) a hard switch between near and far
  (cheaper, but the switch shows as a pop at 80 m); (5) wind sway (not needed for driving
  practice); (6) textures painted on the main thread (simpler, but about 150 ms of stall at load,
  above the budget).
- **Why:** the owner looked at the released build and said the trees need improvement
  (2026-12-18). Real BC roadside forest is spruce, fir and pine with snow on the branches, which a
  driver sees at 30 to 200 m. Product rule 1 holds: trees are scenery, no collider, and the render
  never writes the physics.
- **Where:** `src/render/trees.ts`, `src/render/treeSpecies.ts`, `src/render/materials/tree.ts`,
  `src/render/materials/treeTextures.ts`, `src/render/materials/treeTextures.worker.ts`,
  `src/render/quality.ts` (`treeDetailDistance`).
- **To reverse:** set `treeDetailDistance` to 0 for impostors only, or revert the PR.

### R56. Graphics upgrade, sky, distance and image quality: clouds, sun disc, mountains, bloom and anti-aliasing

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #108 ·
**PR:** #155

- **Decided:**
  - **Sky:** a deeper winter blue toward the zenith, still exactly the fog's colour at the horizon
    as it shows on screen (three.js mixes the fog in after the tone curve when it draws straight to
    the screen, so at medium and low the fog takes the horizon colour as the curve leaves it;
    otherwise distant snow showed a pale band under the sky). Soft fair-weather clouds (about two
    fifths of the sky) on a flat layer overhead, thinning toward the horizon and drifting slowly;
    drawn in the sky's own shader, so they cost no draw call. The sun is a small bright disc (about
    0.9 degrees across, a little larger than the real sun so it reads on a screen) with a tight warm
    glow and a wider haze; a cloud passing in front dims it. The sky's environment light on the
    ground has no clouds and no disc, as before.
  - **Distant mountains:** three snow-capped ranges in a ring around the horizon, 6.5 to 24 km out,
    at most about 7 degrees above the horizon (a skyline, well below the 21-degree sun). Smoothly
    shaded (normals shared across the mesh, a touch of facet left on the high ridges for a crisp
    skyline), with the surface chosen per pixel from height and slope and blended softly, so
    colours run across faces as on a real range seen from 6.5 to 24 km: dark forest below a tree
    line at about 36 % of a range's height, snow fields above about 44 % on slopes gentle enough to
    hold it (steeper ones near the summits), rock bands on the steep faces; a little seeded noise
    makes the tree and snow lines ragged and breaks the upper slopes into outcrops and gullies. All
    lit by the same sun. Aerial perspective: the farther the range, the bluer and paler, and every
    range fades into exactly the fog's colour at its foot, where it meets the fogged terrain (worked
    out per pixel by angle above the horizon, so a nearer ridge never shows paler than the range
    behind it). The ranges draw nearest last over the sky, testing the scene's depth but writing
    none, so the order never breaks into a mosaic of misplaced cells. They are scenery drawn like the sky
    (centred on the camera), so they never come closer than any draw distance, have no collider and
    cast no shadow. Seeded, so they are the same on every load. One draw call, about 35,000
    triangles.
  - **Quality presets** (spec 9) gain four explicit fields: `skyClouds` (medium and high),
    `distantMountains` (every preset: one draw call), `bloom` and `postAntialias` (high only).
    Low keeps a plain gradient sky with the sun disc and the mountains.
  - **Post-processing, high only:** the frame is drawn off-screen with high dynamic range and 4x
    multisampling (the edge smoothing the canvas gives at medium and low), then a subtle bloom
    (strength 0.35, a tight radius, and a threshold far above white, so only the sun's disc and
    the sun's reflection on glossy paint glow; sunlit snow does not), the same ACES tone curve,
    and SMAA anti-aliasing (three.js examples), which also smooths the shimmer of thin lines and
    glints. Medium and low draw straight to the screen as before: FXAA at medium was left out,
    since the canvas already smooths edges and FXAA would soften the snow's texture.
  - **Cost at high, above the brief's guide:** the scene itself gains one draw call (the
    mountains), but the post-processing adds about 17 full-screen passes (about 12 for the bloom,
    1 for the output, 3 for SMAA), so the draw calls the `?perf` view reports grow about 25 to
    30 % at high on the highway (62 to 80 in the sun, 53 to 68 in the shade), above the 20 %
    guide for #108. Full-screen passes cannot be merged or instanced; each costs the CPU little
    (+0.4 ms per frame in all), but the GPU pays for each pass over the whole screen. If the
    owner wants the 20 % guide to count these passes, dropping the bloom at high (`bloom: false`)
    removes most of them and keeps SMAA. Medium and low gain one draw call (under 3 %).
  - **Start of a run:** the warm-up before a run (R53) draws one frame through the
    post-processing chain, so its programs are compiled before the clock starts.
- **Alternatives:** (1) clouds as a textured dome or billboards (a texture to generate or
  download, and a draw call); (2) mountains as a painted panorama texture (a large generated
  texture, blurry up close at high); (3) mountains as real terrain beyond the scenario's (would
  need the far plane pushed out to kilometres, costing depth precision for the road); (4) FXAA
  instead of SMAA at high (cheaper, blurrier); (5) bloom at medium (two to three extra
  full-screen passes on the reference laptop for a glow few drivers notice); (6) a stronger,
  wider bloom (it washed the hood's sun glint over the dashboard in the driver's view).
- **Why:** #108: the sky was pale and plain, the distance an empty white, and the sun never seen
  in the usual views. A blue sky with clouds, a sun with a glow, and mountains on the horizon
  are what a person notices at once, and they cost little: the clouds are in a shader that
  already runs, the mountains are one draw call. Product rule 1: all of it is drawn only; the
  render reads the physics state and never writes it.
- **Where:** `src/render/sky.ts`, `src/render/mountains.ts`, `src/render/post.ts`,
  `src/render/scene.ts`, `src/render/quality.ts`; the drive session and the development views
  draw through `FrameRenderer` (`src/render/post.ts`).
- **To reverse:** set `skyClouds`, `distantMountains`, `bloom` to false and `postAntialias` to
  `'none'` in every preset; the colours, the sun disc, the bloom and the mountains' shapes are
  constants at the top of their modules.

### R57. The car looks like a compact five-door hatchback, after the second-generation Toyota Matrix

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-18 · **Issue:** #158 ·
**PR:** #159

- **Decided:** (replaces the "Car" bullet of R53 and the car's look in R5; the driving model is
  unchanged)
  - **Shape:** the car is drawn as a compact five-door hatchback after the proportions of a
    second-generation Toyota Matrix (2009 to 2014), as the owner asked (2026-12-18): a rounded nose
    and a short hood sloping up to a raked windscreen, a high roof that falls gently to a raked
    hatch glass (about 40 degrees from the vertical, like the real car's sport-wagon tail, not a
    van's) over a gently curved hatch panel with a blank licence plate recess, a small roof spoiler,
    a belt line that rises toward the tail, a rear door window whose lower edge kicks up at the
    back, a black B-pillar, a wide body-coloured rear pillar that wraps round the hatch glass, short
    overhangs, wheel arches with a mild flare, swept-back wedge-shaped head lamps in a black
    outline, two low creases along the hood, a thin upper grille and a wide black lower grille in a
    body-coloured bumper, fog lamp recesses, tail lamps on the rear corners under the hatch glass, a
    high-mounted stop lamp under the spoiler (dark until the brake is pressed, like a real one),
    door mirrors on the doors, body-coloured door handles and thin door gaps. Built in code like the
    sedan before it (W19: no model file, nothing downloaded).
  - **No brand:** no logo, badge, model name, emblem or lettering anywhere, front or back; the
    shapes of the lamps and grilles are simplified, not copied (W11, licence rules).
  - **Size:** 4.41 m long, 1.765 m wide over the body (about 2.05 m with the mirrors), 1.55 m
    high. The published Matrix figures are 4.365 m long, 1.765 m wide, 1.55 m high, a 2.60 m
    wheelbase and 1.517 m tracks, 0.147 m ground clearance, tyres P205/55R16 to P215/45R18
    (Toyota Canada, 2009 Matrix specifications,
    https://media.toyota.ca/en/specifications/2009/2009-matrix-specifications.html; some trims
    are 4.395 m long or 1.56 m high). The wheels stay where the
    physics car has them (spec 4.4: 2.70 m wheelbase, 1.57 and 1.56 m tracks, 0.33 m tyre
    radius, drawn as 215/55 R17 on 17-inch five double-spoke alloys), so the overhangs are a
    little shorter than the real car's (0.91 m front, 0.80 m rear) to keep its overall length,
    and the arches flare out over the 5 cm wider track.
  - **Paint:** a dark metallic red (sRGB #7C161D), close to one of the colours the car was
    commonly sold in, with the clear coat of R53 at medium and high. Changing it is one value
    (`SEDAN_COLOURS.body`).
  - **Glass:** dark tinted, smoother and a little more mirror-like than before, so the sky shows
    on the windscreen and hatch glass at medium and high (where the scene has its sky reflection).
  - **Driver's seat:** the eye is 1.28 m above the ground (1.20 m before), for the taller seating
    of a hatchback. The dashboard now reaches forward to the base of the raked windscreen, its
    front edge about 16 degrees below the horizon (21 degrees before), with the instrument hood
    just under it; the hood shows beyond it up to its front edge, about 11 degrees below. A-pillars,
    header, door trim and the interior mirror of R54 keep their places from the eye; nothing of
    the body's paint shows inside the cabin at up to a 90 degree field of view.
  - **Cost:** about 17,000 triangles at high (with the roof snow), 16,000 at medium (14,500
    before) and 6,400 at low (5,400 before). One more mesh and draw call: the high-mounted stop
    lamp, apart so it can stay dark while the tail lamps glow (it casts no shadow).
- **Not changed, for the lead:** the physics car's collision box (`SEDAN_BODY_BOX`,
  `src/physics/vehicles/sedan.ts`) still has the sedan's outline: 4.70 m long with 1.05 m of rear
  overhang, the roof at 1.42 m. The car drawn is 0.29 m shorter (0.25 m of it behind the rear axle)
  and 0.13 m taller, so in a crash the car stops a little before its drawn tail touches, and a low
  object could touch the drawn roof's edge without a contact. Updating the box is a physics change
  that needs the physics reviewer, left to issue #160. The wheelbase, tracks and tyre size are the
  physics car's, not the Matrix's (2.60 m, 1.517 m, about 0.31 m radius).
- **Alternatives:** (1) keep the generic sedan (R53); (2) a Matrix model file (a download and a
  licence, and the real car's badges would have to be removed; W19); (3) the Matrix's own
  wheelbase and tracks (the wheels would no longer sit where the physics puts them); (4) a
  silver car (silver is the other common colour, but it reads poorly against snow, R5); (5) a
  small rear quarter window behind the rear door (left out to keep the rear pillar wide and the
  side simple).
- **Why:** the owner asked for the car to look like a Matrix. A car people
  recognise makes the drills feel closer to their own; the shape is drawn only, so the handling
  still comes from the physics car (product rule 1). A real car's shape in a public app: it
  carries no name or badge, which keeps it to a generic look-alike, but the owner may prefer a
  less specific shape.
- **Where:** `src/render/sedanGeometry.ts`, `src/render/sedan.ts`, `src/render/sedanInterior.ts`,
  `src/render/materials/car.ts`, `src/render/cameras.ts` (`DRIVER_EYE_HEIGHT`).
- **To reverse:** revert the PR (the sedan's profiles come back with it).

### R58. Drill instructions: a bar at the bottom, what to do and when, a cue at every action point, and the score explained before the drill

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-21 · **Issue:** #163 ·
**PR:** #164

- **Decided:** (answers the owner's feedback after trying the release: the drill text blocked part
  of the view, and drill 1 did not say what to do, when to brake or how the score works; treated
  as a bug in every drill)
  - **Where:** the drill text is a bar at the bottom of the view, like subtitles, over the hood and
    dashboard in the driver view and over the lower part of the car in the chase view; clear of
    the road ahead and the HUD panels at the top, above the mouse steering mark.
  - **What the bar shows as a drill part starts:** in a drill of several parts, which part it is
    ("Part 1 of 2: dry road"); the drill's goal in one sentence (bold); then what to do and when:
    the aid the drill switches off, if any ("Stability control is off in this drill."), the speed
    to hold, read off the part's start speed in the unit of the settings ("Hold about 50 km/h, no
    faster."; in drills 5 and 6, where the speed is set high on purpose so the skid happens, said
    as the drill's set-up: "For this drill, hold about 72 km/h, no faster.", so it does not read
    against "slow down before entering curves"), and the drill's steps ("At the stop line, press the brake hard and hold it down
    until the car stops."). A later part shows its own brief again (before, it showed nothing).
  - **At the action point:** a short cue in large type that says the action, under the part's
    name: drill 1 "Brake now: press hard and hold." at both stop lines (drill 1 had no cue
    before; its unused cue was "Allow extra space."); drill 2 "Brake now: press hard and hold. Do
    not pump." (before: "Press hard and hold. Do not pump."); drill 3 "Brake now: firm, but not
    hard enough to lock the wheels." at the painted line (drill 3 had no cue before); drill 7
    "Change lanes now. As the car straightens, straighten the wheels." at the painted line
    (before: only the second sentence). Drills 5 and 6 keep their cues. Drill 4 starts at rest,
    so its action is at the start and its steps say it ("Accelerate gently and drive up past the
    line at the top."); it has no cue line.
  - **The drill list:** each drill shows its goal under its title, and "What to do, and how it is
    scored" opens the steps, a score line and the drill's cited technique (the brief the bar
    showed before, now too long for a subtitle). The score line is built from the drill's
    scoring code (`src/ui/drillGuide.ts`): each component with its points, the technique checks
    with the ones that count twice, the safe speed and where it applies, the reference stopping
    distances, the mean of the parts, and the failed-run cap with the ways the drill's run can
    fail, one short line each under "Score out of 100:". Drill 1: "Correct technique 30: no wheel
    locked while braking (with ABS on: press hard and hold, do not pump)." / "Prevention (speed)
    25: 50 km/h or less before the stop line." / "Reaction time, smoothness and overcorrection 40:
    ..." / "Outcome 5: finish the drill, and stop within 12 m (dry road) and 33 m (packed snow),
    measured from where you start braking." / "Each part is scored, and the drill score is their
    mean." / "A failed run (off the road, a hit or out of time) scores 60 at most." A unit test
    ties each drill's hand-written zone phrase ("before the stop line", "before the cones") to
    where its scored zone ends in the scenario. The drill list's Back button stays at the bottom
    of the screen while the list scrolls.
  - **The no-locked-wheel check:** its label was "Progressive braking", which reads as "brake
    gently" next to drill 1's "press hard and hold". It measures the share of braking with no
    wheel locked (`src/coach/score.ts`), so its label is now "No wheel locked while braking", in
    the drill list and on the post-run screen, and drill 1 (ABS on) adds how to pass it with ABS.
    Its post-run feedback in a run with ABS on (drill 1) is now press and hold (ICBC p. 116, p.
    122: "On snow, lack of traction makes the wheels lock when braking. With ABS, press down hard
    on the brake pedal, and hold it down until you come to a complete stop. Do not pump the
    brakes."); with ABS off (drill 3) it keeps "Press firmly, but not hard enough to lock the
    wheels." Before, drill 1 would have got the no-ABS line.
  - **Wording:** the steps and the changed cues are coaching text, so each cites ICBC Learn to
    Drive Smart (p. 116, 117, 122, 123) or Manitoba Public Insurance in `src/ui/strings.ts` and
    `src/coach/sources.ts`, and passes the technique checks of `src/coach/sources.test.ts` (no
    pumping with ABS, no braking in a rear skid, no added steering in understeer). Where a step is
    the drill's set-up rather than the official technique ("at the stop line", "at the first
    cue, brake, for this drill only", "change lanes now"), `sources.ts` says so (`ownWording`).
    The goals, the part names, "Hold about ... no faster" and the score line are drill
    instructions and labels, not coaching (the score line's "with ABS on: press hard and hold, do
    not pump" paraphrases ICBC p. 116, cited in `strings.ts`).
- **Alternatives:** (1) keep the long cited brief in the bar, moved to the bottom (it covered
  most of the lower view and took longer to read than drill 1's run-up, about 4 s); (2) a start
  screen per drill that holds the car until the driver presses a key (a change to the run flow,
  left as an open question); (3) the score line always visible in the drill list (seven drills
  then fill more than a 1280x800 screen); (4) hand-written score lines (they would drift from the
  scoring code).
- **Why:** a first-time driver needs to know what the drill asks, when to act and what earns
  points before the run, and a cue at the moment to act that says the action. The bar at the
  bottom keeps the road ahead clear. Building the score line from the scoring code keeps it true
  when a weight or a check changes.
- **Open:** drill 1's run-up to the stop line is about 4 s, so the brief shows only that long
  before the cue replaces it; drill 4's car rolls back down the hill until the driver accelerates.
  A first-time driver may want a moment before the car moves (alternative 2). Answered by R59:
  every drill now waits at its start for the start key.
- **Where:** `src/ui/drillGuide.ts`, `src/ui/drillPrompts.ts`, `src/ui/menus.ts`,
  `src/ui/strings.ts` (`drillGuide`, `coach.drills.*.steps` and cues, `postRun.checks`,
  `coach.checksWithAbs`), `src/coach/feedback.ts`, `src/coach/drillReport.ts`,
  `src/coach/sources.ts`,
  `src/scenarios/drill1FeelTheGrip.ts` and `src/scenarios/absOffDrill.ts` (cue markers),
  `src/ui/style.css`.

### R59. Navigation between drills: a ready hold at every drill start, Retry and Next drill after a run, and the pause menu

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-21 · **Issue:** #165 ·
**PR:** #166

- **Decided:** (answers the owner's feedback: "When we are done with one skill, we should easily
  have an option to retry or go to next skill", and the open point of R58: drills started moving
  at once, so there was no time to read the brief)
  - **The map before:** home leads to free drive (road choice, Start), the drill list (Start per
    drill), settings (and controls) and about. A drill's Start put the car on the road and the
    clock ran at once (drill 1 and 2 at 50 km/h, drill 4 rolling back on the hill). A drill of
    two parts held 1.5 s with a notice, then started the next part at once. At the run's end the
    post-run screen offered Retry (R), Replay (P) and Drill list (Esc); the replay went back to
    it (Esc). Esc on the road opened the pause menu: Resume, Restart, Settings, Back to the menu.
    R restarted at any time on the road. No gamepad button worked outside driving.
  - **Ready hold:** every drill start, Retry, R and each later part of a drill (drill 1's packed
    snow stop) now waits at the start: the car shows at its start pose, the clock is stopped, the
    bar shows the brief and "Press Space (or A on a gamepad) to start." in yellow. The camera can
    be changed (C) and the pause menu opened (Esc) meanwhile; Resume returns to the hold. The hold
    only delays the worker's `start` message: the worker has already loaded or reset the run and
    waits for it (src/worker/protocol.ts), so the run, its clock and its replay begin with the run
    exactly as before, and nothing acts on the car (Product Rules 1 and 2). A worker test checks
    that a run started after a 7 s wait records the same replay, byte for byte, as one started at
    once. A key held during the hold (the brake) acts from the first step. Free drive has no hold:
    it starts at rest, and its resets keep their timed restart (R32).
  - **Post-run screen:** Retry, Next drill (with the next drill's name: "Next drill: Braking
    without ABS"), Replay, Drill list, in that order. One of them is the primary action,
    highlighted (filled blue with a white ring, the others outlined) and focused, so Enter presses
    it: after a failed run, Retry (the lesson is not learnt yet); after a completed run, Next
    drill; after the last drill (drill 7), Drill list, where the end-of-session message shows.
    The list does not wrap back to drill 1. Keys: Enter the highlighted button, R retry, N next
    drill, P replay, Esc drill list, listed under the buttons with the gamepad's.
  - **Pause menu:** Resume, Retry (Restart in free drive), Drill list (drills only), Settings,
    Home (was "Back to the menu"); R retries from the pause menu too, and a line lists the keys.
    Leaving for the drill list (from the pause menu or the post-run screen) focuses the drill just
    driven.
  - **On the road:** the camera hint now says "R: restart" too ("Chase camera. C: change camera.
    R: restart. Esc: pause."). R, C, Esc and Space were already reserved from the key bindings, so
    no driving key clashes; N and P act only on the post-run screen.
  - **Gamepad:** the app read no gamepad button for menus before. Now (standard mapping only, as
    for driving): A presses the focused button or starts a run in its hold, B goes back as Esc
    does, X retries as R does, Start pauses and resumes, the D-pad up and down moves the focus
    through a menu. The triggers and the stick stay the driving controls; no command uses them.
- **Alternatives:** (1) a countdown ("3, 2, 1") instead of a key (the driver may need longer to
  read, and a countdown starts whether they are ready or not); (2) a start screen per drill before
  the road (one more screen; the hold shows the road the brief talks about); (3) Next drill always
  primary (after a failed run the driver would skip the drill they have not learnt); (4) wrapping
  from drill 7 to drill 1 (the end-of-session message, with the official links, is where a session
  of drills should end); (5) the hold in free drive too (it starts at rest, so there is nothing to
  wait for).
- **Why:** a first-time driver needs time to read what the drill asks before the car moves, and
  the drill 4 car should not roll back before the driver is ready. After a run the obvious next
  step should be one key away: try again when it went wrong, move on when it went right.
- **Where:** `src/app/session.ts` (`startHeld`, `holdForStart`), `src/app/app.ts` (keys, gamepad,
  post-run and pause navigation), `src/app/drills.ts` (`nextDrill`), `src/ui/postRun.ts`
  (`postRunPrimary`, `setNavigation`), `src/ui/menus.ts` (`buildPause`), `src/ui/drillPrompts.ts`
  (the start line), `src/input/padButtons.ts`, `src/ui/strings.ts` (`postRun`, `pause`,
  `drillRun.pressToStart`, `drive.camera`), `src/ui/style.css`.
- **To reverse:** the hold is `holdForStart` in `src/app/session.ts` (calling `goWarm('start')`
  there instead restores the instant start); the primary action is `postRunPrimary`.

### R60. Loading screen, and drill 1's two stops compared on the results screen and marked on the road

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-21 · **Issue:** #167 ·
**PR:** #168

- **Decided:** (answers the owner's feedback: "when i load the page, it still show 'page in
  construction' before switching to the new UI", and "it would be great to have a way to see at
  which distance we stopped on normal road vs snow")
  - **Loading screen:** the page's own HTML now shows the home screen's title and a "Loading..."
    line with an animated bar, on a dark backdrop close to the 3D view under the menus, in the
    same place and fonts as the home screen, until the app takes over (no "Under construction",
    no white page, the title does not move). Without JavaScript, the page says: "Winter Driving
    needs JavaScript and WebGL. Turn JavaScript on in your browser, or open the page in a current
    version of Chrome, Edge, Firefox or Safari." These two texts live in `index.html`, the only
    texts outside `src/ui/strings.ts`, because they must show before any script runs.
  - **Results screen of drill 1:** under the score, a panel "Stopping distance, from where you
    started braking" with one bar per part (dry road, packed snow) drawn to one scale from 0, the
    distance in large type at the end of each row, a white tick on each bar at the distance the
    drill allows (12 m and 33 m, R38), the line "On packed snow the car needed 2.4 times the
    distance it needed on the dry road." (one decimal; "about the same distance" when it rounds to
    1.0), and a note naming the ticks. The distances are the ones the drill already scores and
    the Stops table shows: from where braking began to the stop. It shows for any drill of
    several parts that each have a stop; today only drill 1.
  - **Speed at braking, and a fair headline (review of PR #168):** each row names the speed where
    braking began, in the driver's unit ("Dry road, from 44 km/h"). The car coasts down more on
    snow before the line, so a driver who brakes at the same place often brakes slower on snow,
    and the raw ratio then undersells the surface. When the two speeds differ by more than 2 km/h,
    the headline brings the snow stop to the dry stop's speed (the snow distance times the square
    of the dry speed over the snow speed, as braking distance grows with the square of speed at a
    steady deceleration) and says so plainly: "You braked at 44 km/h on the dry road and 39 km/h
    on packed snow. At the same speed, the car would need about 2.2 times the distance on packed
    snow (braking distance grows with the square of speed)." Within 2 km/h it keeps the raw
    ratio. The bars and the numbers stay the measured distances. Chosen over the raw ratio with a
    caveat because a caveat leaves the driver to do the sum, and the drill's lesson is the
    surface, not the approach speed.
  - **Two numbers for one stop:** a line under the panel says "These distances count from where
    you started braking. The sign on the road counted from the stop line, so its number can
    differ."
  - **Load failure:** if a part of the app fails to download or start (offline, or a stale cache
    after an update), the loading line becomes "Winter Driving could not load. Check your
    connection, then reload the page." and the bar goes. That text lives in `src/main.ts`, since
    it must show when the other chunks cannot load.
  - **Mark on the road:** during the packed snow part, an amber line across the snow lane and a
    small sign on a post between the two lanes, "Your dry stop" and "9 m past the line" (or "before
    the line"), at the same distance past the snow lane's stop line as the car's nose came to rest
    past the dry lane's line. It shows from the snow part's ready hold on, only after the dry part
    ran, and goes with a restart. It is measured from the stop line, not from where braking began,
    so it says "past the line" rather than repeating the stopping distance: a driver who braked
    late or early on the dry part sees where the car actually ended up. The nose, not the centre of
    the car, so the line meets what the driver sees. In the replay, each lane shows the other
    part's stop ("Your dry stop" on the snow lane, "Your packed snow stop" on the dry lane), so
    the top-down view shows both stops at once.
  - **Render only (Product Rule 1):** the marks are drawn in the scene only: no collider, the
    worker never hears of them, nothing reads them back. A drill part now names its stop line
    (`DrillPart.stopLine`, optional, checked against the scenario's markers); nothing in the run
    uses it.
- **Alternatives:** (1) a sign labelled with the stopping distance ("Your dry stop: 12 m") at the
  stop line plus that distance (wrong place when the driver did not brake at the line); (2) the
  mark at the car's centre (it sits under the car when the stops match); (3) a sign at the snow
  lane's left edge (out of the chase view at the moment it matters, and behind the mirror from the
  driver's seat); (4) a separate comparison screen (one more step before Retry or Next drill).
- **Why:** the drill's lesson is the difference between the two stops; the bars make it a
  glance, and the mark lets the driver see it happen on the snow lane. The loading screen removes
  a placeholder that looked like an unfinished site.
- **Where:** `index.html`, `src/main.ts`, `src/ui/style.css` (`.boot-screen`,
  `.post-run-compare`), `src/coach/drillResult.ts` (`stopComparison`), `src/coach/stopMarks.ts`,
  `src/render/stopMarks.ts`, `src/app/session.ts` (stop marks), `src/ui/postRun.ts`
  (`comparisonView`), `src/scenarios/drills.ts` (`DrillPart.stopLine`),
  `src/scenarios/drill1FeelTheGrip.ts`, `src/ui/strings.ts` (`postRun.compare`,
  `drillRun.stopMark`).
- **To reverse:** remove `stopLine` from drill 1's parts (no marks); `comparisonView` returning
  null hides the panel; the loading screen is the `[data-boot-screen]` block of `index.html`.

## Blocked

### B1. Hosting for the public site

**Status:** Blocked, waits for the owner · **Date:** 2026-12-17 · **Issue:** #56

- **Decided:** Netlify (W13). The lead adds `netlify.toml` (build command, publish folder,
  headers) in #56.
- **Needed:** the owner creates the Netlify site and links it to this repository, with
  `release/web` as the production branch (W14; in progress on 2026-12-17).

### B3. Frame rate on the reference laptop

**Status:** Blocked, waits for the owner · **Date:** 2026-12-18 · **Issue:** #146

- **Needed:** a laptop of the R50 class to run the release QA performance steps. The download
  and physics budgets of #53 are measured and pass; 60 fps and 12 ms need a real GPU.

### B2. Release QA and closed beta

**Status:** Blocked, waits for the owner · **Date:** 2026-12-17 · **Issue:** #57

- **Needed:** the owner runs `docs/release-qa.md` and invites the closed beta (drivers who have
  taken a skid-control course; spec, section 14, question 2).
- **Then:** the lead turns the feedback into issues or decision log entries.
