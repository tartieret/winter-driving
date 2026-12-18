# Winter Driving Development Guide

## Project Overview

Winter Driving is a free, public, browser-based 3D simulator where BC drivers feel a car lose grip
on a winter road and practise getting it back. The point is muscle memory and judgement, not
entertainment. The concept (vision, audience, physics approach, drills, controls, coaching, risks)
is the Claude Doc [Winter driving simulator: concept](https://claude.ai/artifact/NwSoxzdzCL1U4QB7xFZTT5).
The technical spec is `docs/spec.md` and the decision log is `docs/decisions.md` (W1...).

The repository is **public**. Everything committed, every issue, PR and comment is visible to anyone:
no secrets, no personal data, no private notes.

## Product Rules (apply to every change)

1. **Correct physics over spectacle.** Every handling behaviour traces back to the tire, load,
   drivetrain or driver-aid model. Never a scripted effect, never a drill that triggers a skid by
   magic: a drill sets speed, surface and geometry, and the physics produces the skid.
2. **No hidden help.** The input layer never counter-steers, stabilises or assists beyond the car's
   real ABS, TCS and ESC. Keyboard smoothing (ramped steering and pedals, speed-sensitive range) is
   allowed because it is visible on the HUD and does not act on the car's state.
3. **Teach the official technique.** Coaching text follows ICBC's Learn to Drive Smart and
   Transport Canada wording (look and steer where you want to go, ease off, press and hold with ABS,
   do not pump). A new coaching message cites its source in the decision log or the spec.
4. **Frame rate never changes handling.** Physics runs in a Web Worker at a fixed step (500 Hz or
   more), deterministic for the same inputs; rendering interpolates between steps.
5. **Validated before new content.** No new surface, car or scenario merges until the physics
   validation tests for what exists pass (concept, "MVP scope").
6. **Honest about limits.** The app says it is a practice aid, not instruction or certification, and
   points to real skid-control courses.

## Tech Stack (set by `docs/spec.md`, W2 to W4)

- **Language and build:** TypeScript (strict), Vite
- **Rendering:** Three.js (WebGL renderer)
- **Vehicle physics:** custom model in TypeScript (Pacejka Magic Formula tires, friction ellipse,
  load sensitivity, relaxation length, sprung body, drivetrain, ABS/TCS/ESC), in a Web Worker at
  a fixed 1 ms step
- **Collisions and terrain:** Rapier (WebAssembly), in the worker, for wheel ray casts and
  collisions only
- **Input:** Gamepad API and keyboard events (mouse steering optional)
- **Storage:** localStorage (settings, scores) and IndexedDB (replays); no accounts, backend or
  analytics
- **Hosting:** static, on Netlify, deployed from the release branch `release/web` (W13, W14)
- **Tests:** Vitest for unit and physics validation tests, Playwright for browser smoke tests

If `docs/spec.md` and this section disagree, the spec wins: update this section in the same PR.

## Commands

Node runs on the host (no Docker), version in `.nvmrc`.

```bash
npm ci               # install from the lockfile
npm run dev          # Vite dev server (port from VITE_PORT in .env, default 5173, strictPort)
npm run lint         # ESLint + Prettier check (npm run format fixes formatting)
npm run typecheck    # tsc --noEmit
npm test             # Vitest, including the physics validation suite
npm run build        # typecheck, then the production build into dist/
npm run size         # compressed size of dist/ (after the build), fails over 10 MB (spec 10)
npm run test:e2e     # Playwright browser tests against a production preview (PREVIEW_PORT in .env, default 4173)
npm run test:smoke   # the @smoke subset on Chromium, as CI runs it on every PR
npm run test:smoke:all  # the @smoke subset on Chromium, Firefox and WebKit
```

Playwright needs its Chromium (`npx playwright install chromium`; `firefox webkit` too for
`test:smoke:all`). On a machine with a preinstalled Chromium of another Playwright version, set
`PW_CHROMIUM_PATH` to its executable. A smoke test imports `test` from `tests/e2e/guard.ts`, which
fails it on a console error or a request to another origin.

## Code Organisation (target)

- `src/physics/`: the vehicle model, pure TypeScript with no DOM or Three.js imports, so it runs in
  the worker and in Vitest alike. SI units everywhere (m, s, kg, N, rad); name a variable with its
  unit when it is not SI (`speedKmh`).
- `src/worker/`: the fixed-step loop and the message protocol between the worker and the main
  thread (a contract: see `docs/workflow.md`, section 6).
- `src/render/`: Three.js scene, cameras, interpolation. Reads physics state, never writes it.
- `src/input/`: keyboard, gamepad and mouse mapping into a normalised driver input (steering
  -1..1, throttle 0..1, brake 0..1).
- `src/scenarios/`: drills and free-drive roads as data (geometry, surface patches, start state,
  success criteria).
- `src/coach/`: telemetry, replay, scoring and coaching messages.
- `src/feedback/`: sound (Web Audio, synthesised) and gamepad rumble, driven by the snapshots.
  Reads physics state, never writes it.
- `src/ui/`: the HTML overlay (HUD, menus, telemetry charts).
- `tests/validation/`: physics validation tests against published figures (one per surface and
  manoeuvre), with the source of each expected range in a comment.

## Testing Guidelines

- Every physics change comes with tests. The validation suite runs fixed manoeuvres (straight-line
  stop with and without ABS, step steer, lift-off in a curve, hill start) and checks results stay in
  the ranges `docs/spec.md` sets, each with its source.
- Physics tests run the model directly, without the worker or rendering, at the production step.
- Tests make no network call.
- Handling that a test cannot judge (feel, keyboard and gamepad usability) goes in
  `docs/release-qa.md` (see "Release QA Notes").

## Git Workflow

- Branch from `main`, or from the project's integration branch (`docs/workflow.md`, section 3).
  Create PRs for review.
- Commit messages follow the [Udacity Git Style Guide](https://udacity.github.io/git-styleguide/):
  `feat: ...`, `fix: ...`, `docs: ...`, `chore: ...`, `refactor: ...`, `test: ...`.
- Pre-commit hooks: `pre-commit install` once, `pre-commit run --all-files` by hand.
- No em dashes in docs, PR descriptions, comments or UI text.

### Independent Review Before Opening a PR

Before opening a PR for a non-trivial code change (anything beyond docs, a typo or a mechanical
one-line fix), have the diff reviewed by an independent reviewer: a fresh agent that did not write
the change (the `pr-reviewer` agent, or `physics-reviewer` for a change under `src/physics/` or
`tests/validation/`). Give it the goal and the diff, not your own conclusions. Then iterate:

1. Address each relevant finding: fix it, or note why it does not apply.
2. Have the updated diff reviewed again by a fresh reviewer.
3. Stop when a round raises nothing relevant, when the findings go in circles (a dead end), or when
   they question the overall design. In the last two cases, stop patching and bring the question to
   the product owner.

The PR description summarizes what the review rounds found and what was left out, and why. On a
project's integration branch, the independent review of the open PR (`docs/workflow.md`, section 8)
still applies.

## Agent Workflow

Multi-agent work follows `docs/workflow.md`. The short version:

- Each project has an integration branch (section 3 of the workflow): `feat/mvp` for the MVP.
  Project PRs target it, never `main`. One issue = one worktree (`.claude/worktrees/issue-<N>`) =
  one branch (`mvp/<N>-<slug>`) = one draft PR.
- Only the lead merges, after CI and an independent review: issue PRs into the integration branch,
  and the integration branch into `main` at each phase boundary (W13, W14). No branch protection;
  the merge gate is the rule. Merging into `release/web` releases the site: only with the owner's
  go.
- Decisions listed in section 10 of the workflow are recorded in `docs/owner-review.md` and do not
  stop the work; hard stops (accounts, money, credentials, domains, DNS, the Netlify site's
  settings, analytics, the licence, permission settings) park the issue.
- Each worktree runs its own dev server: `scripts/worktree-env.sh` writes a git-ignored `.env` with
  its own Vite port (5200+N). Tests need no server and run in parallel.
- The MVP's goal is `docs/goals/mvp.md`, its decisions are in `docs/decisions.md` (W-numbers).

## Repository Knowledge Base

`docs/knowledge/README.md` holds repository-specific lessons that are hard to rediscover. Read it
before starting a task.

**Adding an entry is the exception, not an end-of-task step.** Most tasks add nothing. Add one only
when all four hold:

1. **It will bite again.** A future, unrelated change is likely to hit it, not just a re-run of the
   current task.
2. **The code doesn't already teach it.** Reading the module, its docstrings or its tests would not
   reveal it.
3. **It has no better home.** In order of preference: a test that fails when the rule is broken; a
   comment at the spot where the mistake would be made; the topic's document in `docs/`; the
   decision logs (`docs/decisions.md`, `docs/owner-review.md`) for decisions. The knowledge base is
   for lessons that cut across modules or that no single place in the code can show.
4. **It isn't already there.** Search the file first. If an entry covers the topic, edit that entry
   instead of adding a new one.

**Never add:** a narrative of what was done or how it was found; measurements, timings, sizes or
counts that will drift; the design rationale of one specific fix; anything that stops being true
once the current PR merges; local-dev trivia; PR or issue numbers as the substance (one reference
for context is fine).

**Format:** one bullet under the matching `##` section. A bold one-sentence rule, then at most three
more short sentences saying why it fails and which helper, file, setting or test to use.

**Keep it small.** Around 4,000 words at most. When you add an entry, look in the same section for
one to merge or delete. If an entry is wrong, correct it in place. Commit knowledge-base changes in
their own `docs:` commit.

## Release QA Notes

`docs/release-qa.md` lists the manual checks for the next release. Whenever a change needs a check
that the automated tests do not cover (how a drill feels, keyboard or gamepad behaviour, a browser
or GPU, performance on a weak laptop, rumble, audio), add an entry under its `Unreleased` section in
the same change. Each entry names the pull request, what to check and how, and why.
