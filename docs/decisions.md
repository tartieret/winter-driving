# Decision log

Product and technical decisions for Winter Driving, numbered W1, W2, ... A change to a decision
adds a new entry that supersedes the old one with a reference; never silently rewrite or delete an
entry. Only the lead adds entries; an implementer proposes a decision in its PR
(`docs/workflow.md`, section 10).

The concept is the Claude Doc
[Winter driving simulator: concept](https://claude.ai/artifact/NwSoxzdzCL1U4QB7xFZTT5); the
technical spec is `docs/spec.md`.

## W1. Agent workflow adapted from A320 Expert

**Date:** 2026-12-17 · **Status:** Decided

- **Decided:** build with the lead, implementer and reviewer workflow of `docs/workflow.md`: one
  integration branch per project (`feat/mvp`), one worktree, branch and draft PR per issue,
  independent review and CI before the lead merges, only the owner merges into `main` (superseded
  by W13 for merges into `main`).
- **Added for this project:** a `physics-reviewer` agent and a physics gate on every change to the
  vehicle model, because a model that feels plausible but is wrong is the largest risk.
- **Dropped from A320 Expert:** Docker stacks, payments and mobile gates, Semgrep and the release
  branches, since the app is a static site with no backend yet.

## W2. Stack: TypeScript, Vite, Three.js with WebGL

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** strict TypeScript, Vite, Three.js with the WebGL renderer. Vitest and Playwright for
  tests. No UI framework: the overlay is plain HTML and canvas.
- **Alternatives:** Babylon.js (heavier, its own physics plugins), Three.js WebGPU renderer (not yet
  reliable on every target browser and integrated GPU).
- **Why:** one language for physics and UI, a mature renderer, small bundle.
- **Where:** `docs/spec.md`, sections 2 and 9.

## W3. Custom vehicle model in a Web Worker at 1000 Hz

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** the vehicle model is written for this project (Magic Formula tires with transient
  slip, normalised combined slip, load sensitivity, sprung body, drivetrain, ABS/TCS/ESC), runs in a
  Web Worker at a fixed 1 ms step, semi-implicit Euler.
- **Alternatives:** an off-the-shelf raycast vehicle (fakes grip, teaches wrong reflexes); 500 Hz
  (the concept's floor; kept as a fallback if the reference laptop cannot hold 1000 Hz).
- **Why:** full control of the tire model; 1 ms keeps the wheel spin and slip states stable at low
  speed with margin.
- **Where:** `docs/spec.md`, sections 4 and 5.
- **Note (2026-12-17):** the transient tire slip states do not use semi-implicit Euler: they use
  the exact exponential solution of their linear equations over the step, with the step's
  velocities and spin held (unconditionally stable however short the relaxation length, exact for
  a step change in slip; owner-review R11, PR #85). The body and the wheel spin stay on
  semi-implicit Euler, with the low-speed tire damping on the wheel spin taken implicitly so the
  2 ms fallback step does not chatter (owner-review R15, issue #14).

## W4. Rapier for contacts only

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** Rapier runs in the worker and provides wheel ray casts against the road and terrain,
  and contacts between the car body (a kinematic body moved by the vehicle model) and static
  objects. All forces on the car come from the vehicle model.
- **Alternatives:** Rapier's own vehicle controller (simple friction, not a tire model); our own
  ray casts against the road mesh (less code to load, more code to write and test).
- **Why:** proven collision queries without giving Rapier any say over handling.
- **Where:** `docs/spec.md`, sections 4.1 and 6.3.

## W5. Frames, units and signs

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** SI units; world frame is the Three.js frame (Y up); vehicle frame is ISO 8855 (x
  forward, y left, z up); positive steer, yaw and lateral force are to the left, including the
  normalised `steer` input. Frame conversion lives only in `src/physics/frames.ts`.
- **Why:** ISO 8855 is the frame of the tire and vehicle dynamics references the physics reviewer
  checks against; one conversion point avoids sign bugs.
- **Where:** `docs/spec.md`, section 3.

## W6. Replay plays recorded snapshots

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** the worker records the input every step and a full state snapshot at 60 Hz. Replay
  and telemetry read the snapshots; nothing is re-simulated for playback. Re-simulation from inputs
  is used only by the determinism tests.
- **Why:** a replay always matches what the driver saw, whatever the browser's floating-point
  behaviour.
- **Where:** `docs/spec.md`, section 8.3.

## W7. Validation anchored to measured winter-tire data

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** the model is calibrated first to two measured figures from the Auto Bild 2024 winter
  tire test: 100 to 0 km/h on dry in 43.0 to 46.4 m, and 50 to 0 km/h on snow in 29.1 to 30.9 m
  (V1, V2 of the spec, with tolerance). The other targets (V3 to V13) are derived from these, from
  standard vehicle dynamics or from the official technique, and say so.
- **Alternatives:** friction coefficients alone (they do not pin the ABS behaviour or the stop);
  instructor feedback (not available before the closed beta).
- **Why:** measured stops on current winter tires are the most direct published check of what a
  driver will feel.
- **Where:** `docs/spec.md`, section 11.

## W8. Static hosting, no shared memory

**Date:** 2026-12-17 · **Status:** Decided; the host is superseded by W13 (Netlify)

- **Decided:** the app works without cross-origin isolation: the worker and the main thread talk by
  `postMessage`, never `SharedArrayBuffer`. Proposed host: GitHub Pages, deployed from `main` by
  GitHub Actions.
- **Alternatives:** Cloudflare Pages (can set COOP and COEP headers if shared memory is ever
  needed).
- **Why:** GitHub Pages cannot set response headers; the physics does not need shared memory at the
  snapshot rate.
- **Where:** `docs/spec.md`, sections 2 and 13. Creating the hosting is a hard stop
  (`docs/workflow.md`, section 10).

## W9. No analytics and no third-party requests

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** no accounts, cookies, analytics or error tracking in the MVP; the app requests
  nothing from another origin. Data stays in the browser, with a "clear my data" button.
- **Why:** a free public safety tool should not collect anything it does not need. Adding any of
  these later is an owner decision.
- **Where:** `docs/spec.md`, section 13.

## W10. English at launch, strings in one module

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** the MVP is in English; every user-facing string lives in `src/ui/strings.ts` so
  French can be added in Phase 3 without touching the UI code.
- **Why:** follows the concept's roadmap; the owner can bring French forward (spec, section 14).
- **Where:** `docs/spec.md`, section 8.5.

## W11. A generic car and a fictional road

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** the car is a generic mid-size FWD sedan with typical class values, not a named
  model; the mountain highway is fictional.
- **Why:** no brand or map licensing, and parameters stay free to calibrate.
- **Where:** `docs/spec.md`, sections 4.4 and 6.2.

## W12. Score weights

**Date:** 2026-12-17 · **Status:** Proposed in the spec PR, decided when it merges

- **Decided:** out of 100: correct technique 30, prevention 25, reaction time 15, smoothness 15,
  overcorrection 10, outcome 5.
- **Why:** the concept asks that technique outrank survival and that outcome weigh least. The
  numbers are a starting point; changes go to `docs/owner-review.md`.
- **Where:** `docs/spec.md`, section 8.4.

## W13. Netlify hosting, agents control the repository

**Date:** 2026-12-17 · **Status:** Decided by the owner

- **Decided:** the site is hosted on Netlify, deployed from `main` (the branch is superseded by
  W14: `release/web`). The owner gave the agents full
  control of the repository and wants no branch protection: the lead merges into `main` as well,
  through PRs that pass the merge gate (`docs/workflow.md`, section 8). Supersedes W8's proposed
  host and W1's "only the owner merges into `main`".
- **Kept:** no `SharedArrayBuffer` (W8). Netlify can send the COOP and COEP headers that shared
  memory needs, so W8 can be revisited if the worker protocol ever becomes a bottleneck, but those
  headers also block embedding third-party content and nothing needs shared memory at the snapshot
  rate.
- **Alternatives:** GitHub Pages (W8's proposal), Cloudflare Pages.
- **Why:** owner's choice.
- **Where:** `netlify.toml` (#56), `docs/spec.md` section 13, `docs/workflow.md` sections 1, 8, 10
  and 11. Creating the Netlify site and linking it to the repository needs the owner's account.

## W14. Releases go through `release/web`

**Date:** 2026-12-17 · **Status:** Decided by the owner

- **Decided:** Netlify deploys only the branch `release/web` (its production branch), with branch
  deploys off. A merge into `release/web` is a release and needs the owner's go. `main` no longer
  deploys, so the lead merges the integration branch into `main` at each phase boundary, through a
  PR that passes the merge gate. Supersedes W13's "deployed from `main`".
- **Alternatives:** deploy from `main` (W13), with `feat/mvp` held back until the end.
- **Why:** owner's choice; it keeps `main` current without publishing unfinished work.
- **Where:** `release/web` (created from `main` on 2026-12-17), `docs/workflow.md` sections 1, 8
  and 10, `docs/goals/mvp.md`, `netlify.toml` (#56).

## W15. A sliding tire pushes against its slide; V4 steers once the wheels are locked

**Date:** 2026-12-18 · **Status:** Proposed in PR (#22), decided when it merges

- **Decided:**
  - **Combined slip past the peak** (spec 4.2). Up to the peak, the tire force is split along the
    normalised slip `(κ/κpeak, α/αpeak)` as before. Past it, the direction blends toward the slide
    velocity `(κ, α)` with the weight `w = clamp(s - 1, 0, 1)` and is fully along the slide from
    `s = 2`; the magnitude is unchanged. A sliding contact patch pushes against its slide velocity
    (Pacejka, *Tire and Vehicle Dynamics*, 3rd ed., chapter 3, brush model in full sliding), so a
    locked front wheel gives no steering force, whatever its steer angle. The normalised split
    alone scaled the lateral share of a sliding tire by κpeak/αpeak (1.8 on snow): a locked car on
    snow still turned 15° to 24° with the steering at 90°.
  - **When V4 steers** (spec 11). The steering wheel goes to 90° the step all four wheels are
    locked, and the heading change is counted from there to the stop. V5 steers at the same time
    after the pedal with ABS on. The range (under 3°) is unchanged. This is the situation ICBC
    and the Canada Safety Council describe (the wheels are locked, so steering does nothing).
    Steering turned while the pedal goes down acts on rolling wheels during the 0.15 s pressure
    build (spec 4.5), and the yaw it starts carries through the slide (11.7° on snow), which is
    physical and not what V4 tests.
- **Alternatives:** Pacejka's Magic Formula combined-slip weighting functions (chapter 4, `Gxα`
  and `Gyκ`), which need more coefficients that no source gives for snow; a direction along the
  slide at every slip (changes the grip side of the curve, which the other targets rest on);
  counting V4's heading change only after the lock with the steering applied at the pedal (the
  yaw built during the pressure build keeps turning the car, so a correct model fails it).
- **Why:** correct physics over spectacle (Product Rule 1): drill 3 teaches that locked wheels do
  not steer, so the model must not let them.
- **Where:** `src/physics/tire.ts` (`slideWeight`, `FULL_SLIDE_SLIP_NORM`), `docs/spec.md`
  sections 4.2 and 11, `tests/validation/braking.test.ts`; values in owner-review R24.

## W16. V13 compares the same input samples; the worker applies each input at its timestamp

**Date:** 2026-12-18 · **Status:** Decided by the lead, pending owner review (`docs/owner-review.md`,
R25)

- **Decided:** Product Rule 4 is about the frame rate not changing the handling, so V13 (spec 11)
  compares runs fed the same input samples (the same driver signal sampled at the same instants)
  while the rate that delivers them differs (30 and 144 fps, with an irregular worker timer). Its
  1 cm is unchanged. The worker applies each `input` at its `sampledAtMs`, converted to its own
  clock with the main thread's `performance.timeOrigin` (an optional `timeOriginMs` on `init`, so
  the protocol version stays 1), plus a fixed input latency, mapped onto simulation time, but never
  later than its arrival plus that latency (so a wrong time origin cannot freeze the controls). An
  input that arrives after its step has run applies from the next step, never retroactively, and
  is counted (a `lateInputs` run event at the end of the run, also in the replay). The applied
  input of every step is still recorded, so replays re-simulate bit for bit (V11). A pause
  collapses the queued samples to the latest one, which applies from the first step after
  `resume`; the replay (W6) records the applied inputs, not the samples.
- **Latency:** the app's default is 8 ms (`INPUT_LATENCY_MS`, two worker timer periods): the app
  posts one sample per frame, in the same callback that takes it, so a sample only waits for its
  delivery and the worker's next tick. A sampler that takes samples at a fixed rate and posts a
  frame's samples together at the frame's end needs one 30 fps frame more: V13 runs that case with
  40 ms (`V13_SAMPLER_LATENCY_MS`), the parameter for that future sampler.
- **What V13 covers, and what not:** V13 tests the worker's delivery path: the same samples give
  the same steps whatever the frame rate and timer that deliver them. The app's own input layer
  still samples once per frame, with keyboard ramps stepped per frame and a speed-sensitive range
  read from the interpolated snapshot, so a 30 fps driver and a 144 fps driver with the same hands
  still get different samples (about 70 cm apart on the V13 drive). "V13 passes" does not cover
  the input layer: making input sampling independent of the frame rate is a follow-up issue that
  the lead opens.
- **Alternatives:** keep 40 ms in the app (about half the input-to-photon time at 60 fps, for no
  gain with one sample per frame); input sampled at a fixed rate in the input layer (the follow-up,
  R25 alternative 2); a wider tolerance, which would need a source.
- **Why:** with one sample per frame, 30 fps takes other samples than 144 fps and the run moves by
  about 70 cm: a different input, not different handling. A 1 ms shift of the input already moves
  the V13 drive by 1.9 cm, so 1 cm holds only when both runs apply every sample on the same step.
  Transport delay destabilises a driver in the loop, so the app keeps it as short as its delivery
  allows.
- **Where:** `src/worker/loop.ts` (`INPUT_LATENCY_MS`, the input queue), `src/worker/protocol.ts`
  (`InitMessage.timeOriginMs`, `InputMessage`), `tests/validation/determinism.test.ts`
  (`V13_SAMPLER_LATENCY_MS`).
- **To reverse:** change `INPUT_LATENCY_MS`, or drop `timeOriginMs` from `init` to apply inputs on
  arrival; V13 then fails at 30 fps.


## W17. V10's second half: a spinning tire on packed snow loses steering, not climb

**Date:** 2026-12-18 · **Status:** Confirmed by delegation, pending owner review
(`docs/owner-review.md`, R26)

- **Decided:** spec 11's V10 read "full throttle with TCS off: front slip over 0.3 and lower
  acceleration than gentle throttle". Measured slip curves of winter tires on packed snow show
  little or no drop past the peak (Shoop, CRREL Report 93-9, 1993, figure 3 after Domeck 1982,
  figures 5d, 5e; Svendenius, TFRT-7617, 2007, section 2.3), within the measured slip range (up to
  about 0.4). No source covers sustained full spin, and snow polishing under a spinning tire is not
  modelled, so the model climbs a little faster with the wheels spinning. The second half now
  reads: "front slip over 0.3, and the same steering (road wheels at 5° from 3 s, ESC off) turns
  the car per metre travelled by under 85 % of what it does at gentle throttle with TCS on and at
  full throttle with TCS on". Basis: combined slip and the friction ellipse (spec 4.2), and ICBC's
  warning that sudden starts spin the wheels and can start a skid (Learn to Drive Smart,
  chapter 8). No number of the spec is widened.
- **Drill 4 (#40) and free drive:** teach gentle throttle because spinning wheels steer poorly and
  can start a skid, and TCS keeps the wheels near their peak; they do not claim that flooring it
  climbs slower, and they must not reward the time or distance of a climb.
- **Alternatives:** a falling snow curve calibrated to the old wording (no source); modelling snow
  polishing under a spinning tire (no source for its rate, Phase 2 with ice); dropping the second
  half.
- **Why:** correct physics over spectacle (Product Rule 1); the measurement sets the target.
- **Where:** `tests/validation/hillStart.test.ts` (the old wording stays as an `it.fails` with its
  sources), `docs/spec.md` section 11 (V10 row).
- **To reverse:** restore the old V10 row and calibrate the snow curve (`src/physics/surfaces.ts`),
  or drop the steering half.

## W18. V8 restated: lift-off on packed snow is a tuck-in, measured with ISO 9816's values

**Date:** 2026-12-18 · **Status:** Decided by the owner (decision card, "Restate V8 from
sources"); the wording below is the lead's, pending owner review (`docs/owner-review.md`, R27)

- **Decided:** spec 11's V8 read "throttle lifted in 0.1 s or brake 0.3 applied: body slip angle
  exceeds 5° within 2 s", with thresholds derived, not sourced. With the sourced snow tire
  (Shoop and Coutermarsh, SAE 2006-01-1627) the lift alone moves the body slip by about a
  tenth of a degree and a brake application by 1 to 7°, not monotonic in the pedal. No published lift-off
  or brake-in-turn measurement on packed snow was found. V8 now asserts the direction ISO 9816
  defines and measures, not a magnitude:
  - **Lift alone** (ISO 9816 power-off in a turn, adapted to packed snow: the standard runs on a
    dry surface from about 4 m/s²; steering held, throttle released, values at t0 + 1 s averaged
    over ±0.1 s, steady values over t0 - 1.3 s to t0 - 0.3 s): yaw velocity ratio above 1, the
    ratio being the yaw rate at t0 + 1 s over the reference yaw rate v(t0 + 1 s) / R0 (ISO
    9816:2006, 9.4; the 2018 edition keeps the method), and the body slip grows in the tail-out
    direction (opposite to the yaw rate). Both move more than in a control run that holds the
    throttle at the same moment, so the test driver's drift cannot pass the test. Measured with
    the lift 25 s into the run: ratio 1.088 (control 1.002), body slip -1.34° to -1.47° (control
    -1.34° to -1.34°).
  - **Lift with brake 0.2 to 0.5** (ISO 7975 braking in a turn): the largest tail-out body slip
    over ISO's 2 s observation period is larger than with the lift alone.
  - Basis: engine braking on snow decelerates the car by about 0.05 g, so the load moved onto the
    front axle (m·a·h/L) is small; braking moves more, and the rear brakes also use up the
    rear tires' grip (combined slip). ICBC (Learn to Drive Smart, chapter 8)
    lists braking while steering and changing speed too suddenly among the causes of a skid.
- **V9** keeps its figures (under 3°, outer front brake) on V8's braked run at 0.3.
- **Drill 6 (#42):** a gentle lift on snow does not step the tail out with this tire. The drill
  gets its skid from its setup (entry speed near the limit of the curve, a brake or lift cue), by
  physics, and its own test must show a rear skid the coach detects across a range of driver
  inputs, not at one brake value (the braked response is not monotonic).
- **Alternatives:** reshape the snow tire to hit 5° (no source, against SAE 2006-01-1627: owner
  chose against it); assert "brake 0.4: over 5° within 2 s" (met at 0.4 with 5.42°, but 0.35
  gives 2.79° and 0.45 gives 3.86°: a threshold tuned to one pedal value); park V8 and drill 6.
- **Why:** correct physics over spectacle (Product Rule 1); the measured tire sets the behaviour
  and the test checks its direction, the only part a source supports.
- **Where:** `docs/spec.md` section 11 (V8, V9 rows), `tests/validation/liftOff.test.ts`.
- **To reverse:** restore the old V8 row and its `it.fails`; a published lift-off measurement on
  packed snow would let V8 assert a magnitude.

## W19. Graphics upgrade uses procedural textures generated at load, no downloaded image assets

**Date:** 2026-12-18 · **Status:** Decided by the lead (graphics upgrade, #108), pending owner
review (`docs/owner-review.md`, R52 for the light, sky and ground, R53 for the car and roadside)

- **Decided:** the graphics upgrade (#108) draws its textures from code when the page loads:
  seeded noise into small pixel maps, turned into textures once, cached and shared by every mesh.
  This covers the ground (snow, packed snow, asphalt, their normal and roughness maps) and the car
  and roadside objects (tyre tread, W-beam ridges, galvanised zinc, concrete, cone collars). No
  image file ships, downloads or is committed for them.
- **Alternatives:** CC0 texture sets from Poly Haven or ambientCG (photographic detail, but a few
  MB each, a licence the owner would need to confirm for a public repository, and the hosts cannot
  be reached from the build environment); textures streamed after the first drill starts (#108's
  proposal for the high preset, more moving parts, still open if photo textures are wanted later).
- **Why:** no download cost against the 10 MB budget (spec 10), no licence question, the same bytes
  on every run (the generators are deterministic for a seed, so tests can check them), and every
  object type gets its own look from its own module. The cost moves to the main thread at load:
  kept under about 150 ms at the medium preset.
- **Trees (R55):** the trees' textures are painted in a worker, from the same deterministic
  generators, so they add nothing to the main thread's load time.
- **Where:** `src/render/materials/` (generators, including `noise.ts` and `proceduralMaps.ts`, and
  one material module per object type), `src/render/sky.ts`.
- **To reverse:** add image files under `public/` with their licence and load them in the same
  material modules in place of the generators; the meshes already carry the UVs the maps read.
