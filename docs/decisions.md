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

## W16. V13 compares the same input samples; the worker applies each input at its timestamp

**Date:** 2026-12-18 · **Status:** Decided by the lead, pending owner review (`docs/owner-review.md`,
R22)

- **Decided:** Product Rule 4 is about the frame rate not changing the handling, so V13 (spec 11)
  compares runs fed the same input samples (the same driver signal sampled at the same instants)
  while the rate that delivers them differs (30 and 144 fps, with an irregular worker timer). Its
  1 cm is unchanged. The worker applies each `input` at its `sampledAtMs`, converted to its own
  clock with the main thread's `performance.timeOrigin` (an optional `timeOriginMs` on `init`, so
  the protocol version stays 1), plus a fixed input latency of 40 ms, mapped onto simulation time.
  An input that arrives after its step has run applies from the next step, never retroactively,
  and is counted (a `lateInputs` run event at the end of the run, also in the replay). The applied
  input of every step is still recorded, so replays re-simulate bit for bit (V11).
- **Cost:** 40 ms more input latency at every frame rate. A frame posts the samples taken during
  it at its end, so at 30 fps a sample waits up to 33 ms before it is sent; a shorter latency makes
  those samples late and the 30 fps run differs again (45.7 cm at 4 ms on the V13 drive).
- **Alternatives:** a 4 ms latency (one worker timer period) with the input sampled and posted on
  a main-thread timer rather than in the frame loop (the samples then reach the worker within a
  few ms at any frame rate, unless the main thread is busy); input sampled at a fixed rate in the
  input layer (R22, alternative 2); a wider tolerance, which would need a source.
- **Why:** with one sample per frame, 30 fps takes other samples than 144 fps and the run moves by
  about 70 cm: a different input, not different handling. A 1 ms shift of the input already moves
  the V13 drive by 1.9 cm, so 1 cm holds only when both runs apply every sample on the same step.
- **Where:** `src/worker/loop.ts` (`INPUT_LATENCY_MS`, the input queue), `src/worker/protocol.ts`
  (`InitMessage.timeOriginMs`, `InputMessage`), `tests/validation/determinism.test.ts`.
- **To reverse:** change `INPUT_LATENCY_MS`, or drop `timeOriginMs` from `init` to apply inputs on
  arrival; V13 then fails at 30 fps.
