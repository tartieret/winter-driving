# Goal: Winter Driving MVP

**Status:** Draft for owner review · **Date:** 2026-12-17 · **Integration branch:** `feat/mvp` ·
**GitHub project:** "Winter Driving MVP" · **Issues:** #3 to #57 (Setup to Ship), #58 to #61 (Later)

The MVP is Phase 1 of the concept: one front-wheel-drive sedan on winter tires, packed snow and dry
asphalt, drills 1 to 7 on a training area, free drive on one mountain highway, and the full coaching
loop (live HUD, replay with telemetry, score). `docs/spec.md` defines it; this document sets how an
autonomous run builds it (`docs/workflow.md`, section 13).

## 1. Done when

- [ ] Every issue in the phases Setup to Ship is closed, except those labelled `blocked-by-owner`
      (#56 deploy, #57 release QA and closed beta), which are ready for the owner.
- [ ] `feat/mvp` passes CI: lint, typecheck, unit tests, the validation suite V1 to V13, the build
      and the browser smoke tests.
- [ ] The validation suite passes with every target range as `docs/spec.md`, section 11 sets it, and
      every calibrated value recorded in `docs/owner-review.md`.
- [ ] Drills 1 to 7 and free drive run end to end in the browser, each ending with a score and a
      replay, with keyboard and with gamepad.
- [ ] The performance and download budgets of spec section 10 are measured on the reference laptop
      and met, or the gap is recorded in `docs/owner-review.md`.
- [ ] A driver test round with the four personas is done and its blockers fixed.
- [ ] The security review gate of `docs/workflow.md`, section 9, is met.
- [ ] `docs/release-qa.md` lists every manual check the owner must run before release.
- [ ] The report `docs/reports/mvp.md` is merged (section 8 below).
- [ ] `feat/mvp` is merged into `main` (through a PR that passes the merge gate), and a PR from
      `main` into `release/web` is open for the owner's go: merging it releases the site (W14).

## 2. Read first

1. `CLAUDE.md`, especially the Product Rules.
2. `docs/workflow.md`, in full.
3. `docs/spec.md`, in full, and `docs/decisions.md` (W1 to W12).
4. `docs/knowledge/README.md` and `docs/owner-review.md`.
5. The concept, the Claude Doc
   [Winter driving simulator: concept](https://claude.ai/artifact/NwSoxzdzCL1U4QB7xFZTT5), for the
   drill table (technique column) and the sources.
6. The GitHub project "Winter Driving MVP": phases, sizes, statuses and "blocked by" links.

## 3. Scope

The phases run in this order. A phase starts when its issues have no open blocker; issues of the
next phase may start early when their blockers are merged.

| Phase      | Issues    | Content                                                                                  |
| ---------- | --------- | ---------------------------------------------------------------------------------------- |
| Setup      | #3 to #8  | Toolchain, then the contracts: types, worker protocol, scenario format, replay format, surfaces |
| Physics    | #9 to #20 | Frames, tire, transient slip, body, drivetrain, sedan, ABS, TCS, ESC, Rapier, collisions, worker |
| Validation | #21 to #25 | Harness, then V1 to V13 with calibration                                                |
| Client     | #26 to #34 | Input, scene, road mesh, cameras, app shell, disclaimer, HUD, audio                     |
| Drills     | #35 to #44 | Scenario runtime, training area, drills 1 to 7, mountain highway                        |
| Coaching   | #45 to #51 | Events, scoring, coaching text, post-run screen, replay viewer, storage, reference traces |
| Ship       | #52 to #57 | Smoke tests, performance, driver tests, security review, deploy, release QA             |

Validation is listed third because it gates content: by Product Rule 5, the training area (#36) and
the highway (#44) depend on the validation issues and do not merge before them. Client work runs in
parallel with Physics and Validation once the Setup contracts are merged.

**Critical path:** #3, #4, #8 to #14, #15 to #17, #21 to #25, #35, #36, the drills, #51, #54,
#55. The physics chain is the long pole: start it first and keep one implementer on it.

**Out of scope:** the Later phase (#58 to #61) and everything `docs/spec.md`, section 1, lists as
not in the MVP. Any work outside the issues needs a decision recorded in `docs/owner-review.md`.

## 4. Delegated authority

As `docs/workflow.md`, sections 1 and 10. The lead merges every PR into `feat/mvp` that passes the
merge gate, and takes alone, recording each in `docs/owner-review.md`:

- calibration values marked "(calibration)" in the spec, inside the ranges the spec allows;
- coaching wording within the official technique, with its source;
- default bindings, smoothing rates and response curves;
- look and feel the spec does not settle;
- the reference laptop for performance measurements;
- the 2 ms step fallback of spec section 5, only if V11 to V13 pass at that step.

**Not delegated:** widening a validation range, changing a "(sourced)" value, adding a dependency
beyond Three.js, Rapier and the Setup toolchain without a recorded decision, and every hard stop of
section 10 (accounts, the Netlify site's settings, money, domains, analytics, licence,
permissions). Those park the issue with `blocked-by-owner`. Merging `feat/mvp` into `main` is
delegated, at each phase boundary (W13, W14); merging into `release/web` releases the site and
waits for the owner's go.

## 5. Team

- One lead (this session).
- Two implementers to start, as `docs/workflow.md`, section 12 advises: **physics** (`physics`
  label: `src/physics/`, `src/worker/`, `tests/validation/`) and **client** (`rendering`, `ui`,
  `input`). A third, **content** (`scenarios`, `coach`), joins once the scenario format and the
  replay format are merged and the client queue is shorter than the content queue.
- One `pr-reviewer` per PR, and the `physics-reviewer` on every physics PR. Reviewers are fresh
  agents and never the implementer of the change.
- `security-reviewer` once for #55; driver-test personas for #54.

## 6. Schedule and limits

- No deadline. The run is bounded by phase: post a status update on the GitHub project at each
  phase boundary and stop for the owner after Validation and after Ship.
- **Dead ends.** Stop iterating on an issue and record it in `docs/owner-review.md` when:
  - a validation target still fails after three calibration rounds inside the allowed ranges (the
    model, not the numbers, is probably wrong: bring the question to the owner);
  - review rounds go in circles twice, or question the design (`CLAUDE.md`, Independent Review);
  - the physics budget cannot be met at 1 ms or 2 ms.
- Respect the GitHub API budget (`docs/workflow.md`, section 3).

## 7. Testing

Automated: unit tests and the validation suite in Vitest, smoke tests in Playwright (spec,
section 12). Driver tests use the four personas of `docs/workflow.md`, section 9, on a preview of
`feat/mvp`:

| Persona                                   | Must try                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| Experienced driver new to BC winters      | Drills 1 (feel the grip) and 2 (ABS stop); reads the post-run feedback   |
| Confident driver practising recovery      | Drills 5, 6 and 7, several retries each; the replay and telemetry        |
| New driver on a laptop keyboard           | Starts from the home screen, no gamepad; drills 1 to 4, then free drive  |
| Friend opening a shared link              | Arrives with no explanation; the disclaimer, finding a first drill       |

Personas never read the source code. Their reports are not driver feedback: feel is judged by the
owner and the closed beta (`docs/release-qa.md`).

## 8. Report

`docs/reports/mvp.md`, merged into `feat/mvp` before the PR into `main`:

- what was built, issue by issue, with PR links;
- the validation results V1 to V13 with the measured value next to each target;
- every calibration value that changed, and where it is recorded;
- the performance and download measurements and the reference laptop;
- driver test findings and what was done with each;
- decisions taken under delegation (links to `docs/owner-review.md`) and blocked items;
- known limits and what the owner must check by hand.
