# Winter Driving: implementation workflow

**Status:** Decided, 2026-12-17. Adapted from the A320 Expert workflow (itself adapted from Bricolo
and Govern BC). What differs from A320 Expert: no backend, no Docker, no payments and no live users
yet; a public repository; physics validation as a merge gate.

This document describes how a lead agent and a team of implementer and reviewer agents build Winter
Driving. It is authoritative for process. `CLAUDE.md` carries the short version of the rules; a goal
document for an autonomous run may delegate more authority, but never less safety.

## 1. Decision in brief

One Claude Code **lead session** acts as engineering lead and project manager. It coordinates a
small team of **implementers** and **independent reviewers**, gives every implementation issue its
own **Git worktree, branch and draft PR**, and merges a PR only when it passes the **merge gate**
(section 8). **GitHub Issues, the GitHub project and pull requests** are the durable record; an
agent's task list is only a temporary queue.

Every PR of a project targets the project's **integration branch** (section 3), never `main`.
`main` holds the finished, integrated work; the release branch `release/web` is what gets
deployed (Netlify, W14). The owner gave the lead full control of the repository (W13): the lead
merges into `main` too, through a PR that passes the same merge gate. No branch has protection.
**A merge into `release/web` is a release** and waits for the owner's go (section 10).

**Delegated authority.** The lead merges every PR into the integration branch that passes the
merge gate and keeps the work moving, and merges the integration branch into `main` at each phase
boundary (W14). It does not wait for the owner on decisions: it takes the
decision, records it in [`docs/owner-review.md`](owner-review.md), and carries on. The owner reviews
that document from the integration branch and adjusts as a second step. A few actions stay
off-limits whatever the delegation (the hard stops in section 10).

```text
Product owner (Thomas)
  |  approves scope, physics validation, coaching wording, releases; merges into main
  v
Lead agent (one Claude Code session)
  |  reads the GitHub project and PRs, picks ready work, writes contracts and briefs,
  |  creates worktrees, assigns, integrates, merges into the integration branch
  +--- Implementer (physics)   -> .claude/worktrees/issue-12 -> draft PR
  +--- Implementer (client)    -> .claude/worktrees/issue-15 -> draft PR
  +--- Reviewer / physics reviewer -> independent review, verdict as a PR comment
  +--- Driver testers (personas)   -> use the local preview, report
  |
  +--- GitHub Actions          -> lint, typecheck, tests, build
  v
GitHub issues + project + PRs = durable state between sessions
```

**Principle:** parallel work is allowed only when issues are genuinely independent, or when they
build against a contract that is already merged. Worktrees prevent file collisions, not
disagreements about interfaces.

## 2. Roles

| Role               | Responsibilities                                                                                                   | Authority                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Product owner      | Scope, physics validation targets, coaching wording, look and feel, hosting, release acceptance                    | Reviews delegated decisions in `docs/owner-review.md`; can veto or revert any merge                              |
| Lead               | Picks ready issues, writes contracts and briefs, creates worktrees, assigns, tracks dependencies, integrates, merges | Commits and pushes branches, opens PRs, merges every PR that passes the gate, into the integration branch or `main` (W13) |
| Implementers       | Implement one bounded issue at a time with tests, open a draft PR, report                                          | Their assigned worktree and branch only                                                                           |
| Reviewers          | Review a PR against its issue, the spec, the decision log and the project rules; post a verdict                     | Read-only; never edit the implementation branch, never merge                                                      |
| Physics reviewer   | Reviews every change to `src/physics/` and `tests/validation/` against the spec and published data (section 8)      | Read-only                                                                                                         |
| Driver testers     | Use a build as a described driver persona and report                                                               | Read-only; never read the source code                                                                             |
| Security reviewers | Review what a project changed for the categories in section 9                                                       | Read-only; dynamic checks only against the local preview                                                          |
| GitHub Actions     | Reproducible checks                                                                                                | Required part of the merge gate                                                                                   |

Nobody reviews their own work as the only reviewer. A lead review is welcome but does not replace
the independent one.

**Specialists by area.** Long-lived implementers work best when they own one area and chain tasks in
it, matching the issue labels:

- **physics** (`physics`): `src/physics/`, `src/worker/`, `tests/validation/`;
- **client** (`rendering`, `ui`, `input`): Three.js scene, HUD and menus, input mapping;
- **content** (`scenarios`, `coach`): drills, roads, scoring, replay and coaching.

One-shot agents are better for research, a single review, or a driver test.

## 3. The durable record: GitHub

- **Projects.** Each project has its own GitHub project, integration branch, branch prefix, decision
  log and goal document:

  | Project | GitHub project                          | Integration branch | Issue branches   | Decision log                 | Goal                 | Phases                                    |
  | ------- | --------------------------------------- | ------------------ | ---------------- | ---------------------------- | -------------------- | ----------------------------------------- |
  | MVP     | "Winter Driving MVP" (created in setup) | `feat/mvp`         | `mvp/<N>-<slug>` | `docs/decisions.md` (W1...)  | `docs/goals/mvp.md`  | Setup, Physics, Client, Drills, Coaching, Validation, Ship, Later |

  The rest of this document says "the integration branch", "the decision log" and "the branch
  prefix" for the current project's entries. Later projects (Phase 2 surfaces, more cars) add a row.

- **The GitHub project** holds the plan: every issue has a **Phase** and a **Size** (S, M, L). An
  issue has a goal, what to do, and "Done when" criteria, which are its acceptance criteria.
- **Statuses:** `Todo` (approved and unblocked: ready to start), `In progress`, `In review`, `Done`.
  An issue with an open blocker stays in `Todo` but is not ready. The lead moves items.
- **Dependencies** are GitHub "blocked by" relations between issues, set by the lead from the
  "Depends on" lines in the issue bodies. An issue with an open blocker is not ready.
- **Closing issues:** closing keywords (`Fixes #N`) only close an issue when the PR merges into the
  default branch, `main`. For PRs into the integration branch, the lead closes the issue after the
  merge, with a comment linking the PR.
- **Label `owner-review`:** the issue or PR made a decision recorded in `docs/owner-review.md` for
  the product owner to review. It does not block a merge into the integration branch; the owner
  removes it once reviewed.
- **Label `blocked-by-owner`:** the issue hit a hard stop (section 10) and cannot go further without
  the owner. The lead records why in `docs/owner-review.md` and moves on to other work.
- **Progress updates:** at each phase boundary of a run, the lead posts a status update on the
  GitHub project (what is done, decisions made, what is next) and lists the merged PRs. On resume,
  the lead reconciles from the project and the open PRs first.
- **API budget:** GitHub's GraphQL API (used by projects) allows 5,000 points an hour shared by
  every agent. Look up project and field IDs once per session, use the REST API (`gh api`) for
  issues and comments, and when the limit is hit, wait for the reset instead of retrying.
- **Public repository.** Issues, PRs, comments and reports are public. Write them for a stranger
  reading them: no personal data, no private notes, no credentials, and security findings in a
  private security advisory rather than a public issue (section 9).

## 4. Branches and worktrees

- One implementation issue = one worktree = one branch = one draft PR.
- **Project issues** start from the integration branch, on a branch with the project's prefix: for
  example `mvp/12-magic-formula` from `origin/feat/mvp`. (A branch cannot be named
  `feat/mvp/...`, because `feat/mvp` already exists as a branch.)
- **Fixes on `main`** (Phase "Fix on main", once something is deployed) start from `origin/main`,
  branch `fix/<N>-<slug>`, PR into `main`. The lead merges them after the merge gate; they reach
  the project when the lead merges `main` into the integration branch.
- Location `.claude/worktrees/issue-<N>` (git-ignored), created by the lead:

  ```bash
  git fetch origin feat/mvp
  git worktree add -b mvp/<N>-<slug> \
    "$(git rev-parse --show-toplevel)/.claude/worktrees/issue-<N>" origin/feat/mvp
  cd "$(git rev-parse --show-toplevel)/.claude/worktrees/issue-<N>" && scripts/worktree-env.sh
  npm ci
  ```

- The lead records, for each assignment: issue, worktree path, branch, assignee, PR.
- **Keeping the branch current:** the lead merges `main` into the integration branch after every
  release and every fix on `main`, and tells implementers whose branches are affected.
- **Preflight:** before editing, the assignee runs and checks `pwd`, `git rev-parse --show-toplevel`,
  `git branch --show-current` and `git status --short` in its worktree.
- Every Bash call starts with `cd <assigned worktree> &&`; file tools use absolute paths under the
  worktree. This is a convention, not a sandbox: if routing proves unreliable, use the
  `issue-implementer` subagent (native `isolation: worktree`) instead. Never use both approaches on
  the same issue.
- Never modify the lead checkout or another agent's worktree.
- Remove a worktree only after its PR is merged or closed, its commits are pushed, and no untracked
  work remains. Never chain a worktree removal after a merge command: check the merge result first.

## 5. Checks and previews in each worktree

Everything runs on the host with Node (the version in `.nvmrc`). There is no server-side stack.

- **Checks.** `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`. They need no dev
  server and run in parallel across worktrees. Each Vitest run uses every CPU by default: with more
  than two runs at a time, pass `--maxWorkers=2`.
- **Ports.** The main checkout keeps Vite's default, 5173. In a worktree, `scripts/worktree-env.sh`
  writes a git-ignored `.env` with the first free slot N of 1 to 99: Vite on 5200+N, Playwright's
  preview on 5300+N. `vite.config.ts` reads `VITE_PORT` and uses `strictPort`, so a busy port fails
  instead of silently serving another checkout.
- **Previews.** A branch is previewed from its own worktree (`npm run dev`, or `npm run build &&
  npm run preview` to check the production bundle). Only the lead starts or stops the main
  checkout's preview.
- **Browser checks.** Playwright smoke tests run headless with software WebGL. They check that the
  page loads, the worker starts, a drill runs to completion with scripted inputs, and no console
  error appears. They do not judge feel.
- **Dependencies one at a time.** A PR that adds or upgrades a dependency in `package.json` needs
  the lead's approval, and the lead merges such PRs one at a time.

## 6. Contracts before parallel work

Parallel implementers need a shared contract, merged before they start. In the MVP the main
contracts are:

- **The vehicle state and driver input types** (`src/physics/types.ts`): what the physics consumes
  (normalised steering, throttle, brake, aid switches) and produces (body pose and velocities, per
  wheel slip ratio, slip angle, load, force, friction use, aid activity). Rendering, HUD, telemetry,
  replay and scoring all read it.
- **The worker protocol** (`src/worker/protocol.ts`): messages between the main thread and the
  physics worker (start, inputs, state snapshots at render rate, scenario load, reset), with a
  version number.
- **The scenario format** (`src/scenarios/types.ts`): road geometry, surface patches, start state,
  success and scoring criteria. Drills and free drive are data in this format.
- **The surface parameters** (`src/physics/surfaces.ts`): Magic Formula coefficients and peak
  friction per surface, with the source for each value. Only one open PR at a time changes them.
- **The replay record** (inputs and state snapshots each step): telemetry, replay and scoring build
  on it.

The lead writes or assigns the contract first, gets it reviewed and merged, then spawns the
implementers who build against it.

## 7. Issue-to-PR loop

1. **Discover.** The lead reads the current phase in the GitHub project (issues in `Todo`,
   blockers) and the open PRs, and checks for work already in progress.
2. **Prepare.** It picks up to the agreed number of independent issues, creates the worktrees and
   installs the dependencies, and writes one brief per assignment (below).
3. **Delegate.** The spawn or assignment message is short and points to the brief file. The lead
   moves the issue to `In progress`.
4. **Implement.** The implementer runs the preflight, implements with tests, runs the checks in its
   worktree (section 5), commits, pushes **once, when the checks pass**, and opens a **draft** PR
   into the integration branch using the PR template. It reports to the lead. A draft PR runs no CI:
   the checks in the worktree are the evidence.
5. **Review.** The lead marks the PR ready for review, which starts CI, moves the issue to
   `In review` and assigns an independent reviewer (and the physics reviewer for physics changes).
   CI and the review run side by side. Findings go back to the implementer through the lead.
6. **Correct.** The implementer fixes the blockers, pushes all the fixes in one push, and asks for a
   re-review of the new commit.
7. **Merge.** When the merge gate passes, the lead merges the PR, closes the issue with a link to
   the PR, and moves it to `Done`. Dependent issues are re-evaluated against the new integration
   branch.
8. **Repeat** until the phase boundary or the goal's end. A decision never stops the loop (it is
   recorded for owner review); a hard stop parks only the issue concerned.

**CI.** The repository is public, so GitHub Actions minutes are free, but runs still take time and
a push during a run cancels it. Push once per round of work. A draft PR runs nothing; a skipped job
reports as passed, so a PR's checks count only from the run that started after it was marked ready.
Pushes to the integration branch run no CI (each merge was tested by its PR): to test the
integration branch itself, run `gh workflow run ci.yml --ref feat/mvp`.

**Docs and setup PRs by the lead** (process docs, the decision log, agent settings, no application
code) are opened ready for review and need CI and the lead's own check, not an independent review.

### Briefs as files

A brief lives in the session's scratch directory, with a unique name per assignment (for example
`brief-issue-12.md`), never a shared file name. It contains:

- A shared rules block: the product rules from `CLAUDE.md` (correct physics, no hidden help, official
  technique, fixed step, SI units, physics free of DOM and Three.js), no merging, no pushing to
  `main` or the integration branch, no new dependencies without the lead's approval, keep contracts
  compatible, write PR descriptions for the owner, no em dashes.
- The issue: goal, what to do, "Done when" criteria, the spec sections and decisions it relies on,
  the contracts to build against, and anything already decided.
- The assigned worktree, branch and base branch, the exact checks to run, and deadlines as clock
  times if the run has a schedule.

### Report formats

Short and fixed, so the lead can process many of them:

- **Implementer** (under 30 lines): PR link, what was done, test evidence (commands and counts),
  screenshots taken, contract changes, decisions proposed, open questions.
- **Reviewer** (under 20 lines): verdict (`Blockers: none` or a numbered list), suggestions, what was
  checked.
- **Physics reviewer** (under 30 lines): verdict, each blocker with the expected and observed value
  and the source, then what was checked.
- **Security reviewer** (under 40 lines): findings by severity, each with file, line, scenario and
  fix, then what was checked per category.
- **Driver tester** (under 45 lines): the result first, then blockers, confusing moments, moments
  where the car did something surprising, what they liked, whether they would come back.

## 8. Review and merge gate

### Independent review

The reviewer works read-only, in its own throwaway checkout of the PR branch, runs the checks and
reads the full diff. For UI and rendering changes it asks the lead for the preview port and checks
the page at 1280x800 and 1920x1080, with keyboard input. It posts **one PR comment** starting with
`Independent review:` and a verdict line: `Blockers: none`, or a numbered list where each blocker
gives the file, the line and a concrete fix.

A **blocker** has a narrow definition. It:

- breaks a feature or the build,
- misses a "Done when" criterion of the issue,
- contradicts the spec or the decision log in a way a driver would notice,
- breaks a project rule (`CLAUDE.md`, `docs/knowledge/README.md`, this document), or
- is dishonest or unsafe: teaches a wrong technique, hides help from the driver, or overstates what
  the simulator can teach.

Everything else is a suggestion, which the implementer may apply or not.

### Winter Driving gates

- **Physics.** Every change to `src/physics/`, `src/worker/` or `tests/validation/` gets a
  `physics-reviewer` verdict in addition to the independent review. The validation suite passes;
  no expected range is widened without a source and a decision log entry; no scripted force, grip
  multiplier or hidden assist; units consistent; integration stable at the production step;
  same inputs give the same trajectory.
- **Input.** No auto counter-steer or stability help outside the car's ABS/TCS/ESC. Steering and
  pedal smoothing for the keyboard shows on the HUD.
- **Coaching.** Every coaching message matches the official technique and cites its source in the
  spec or decision log. Scoring ranks correct technique above survival.
- **Performance.** No regression of the frame-time budget in the spec on the reference scene; the
  physics step never depends on the frame rate.
- **Bundle.** Nothing loaded from a CDN at runtime; assets are in the repository or the build.
- **Accessibility and honesty.** The disclaimer (practice aid, not instruction) stays reachable.

### Merge gate (lead only)

The lead merges with a merge commit (`gh pr merge <N> --merge`), **only into the integration
branch**, and only when:

1. all required CI checks pass, in a run that started after the PR was marked ready,
2. the independent review (and the physics review where required) has no unresolved blocker,
   re-reviewed after fixes,
3. every "Done when" criterion of the issue is checked in the PR description,
4. the PR is mergeable without conflicts against the integration branch,
5. every decision the PR takes that section 10 lists is recorded in `docs/owner-review.md`, in the
   same PR,
6. no driver test is running on the preview, and
7. every commit message follows the commit style (`feat: ...`, `fix: ...`, `chore: ...`).

Implementers and reviewers never merge. PRs into `main`, including the final merge of the
integration branch, are merged by the lead under the same gate (W13), at phase boundaries (W14).
Merging into `release/web` releases the site: the lead does it only after the owner says go.

## 9. Driver tests and security review

### Driver tests

Persona agents use a build the way a real driver would, through a scripted browser (Playwright) with
keyboard input. Each brief describes a person and the rules: never seen the simulator, own browser,
no reading the source, keep going when confused, report in the fixed format. Starting personas,
from the concept's audience:

- an experienced driver new to BC winters, trying the "feel the grip" and ABS drills;
- a confident driver practising recovery, repeating the oversteer and overcorrection drills;
- a new driver on a laptop keyboard, with no gamepad, starting from the home screen;
- a friend opening a shared link with no explanation.

Merges and preview switches are frozen during a round; the lead turns each report into GitHub
issues within minutes. AI driver tests find blockers and confusing flows but are not people, and
cannot judge how a slide feels: reports never present them as feedback from drivers. Feel is
judged by the owner and the closed beta (`docs/release-qa.md`).

### Security review

The app is a static site with no backend and no accounts, so the review is short. Once a project's
build tasks are done, and before its final review, a `security-reviewer` agent reviews the full
difference between `main` and the integration branch for:

| Area                         | What to check                                                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Supply chain (A03, A08)      | New dependencies and lockfile changes, `npm audit` and osv-scanner on the lockfile, GitHub Actions pinned by SHA |
| Injection (A05)              | No `innerHTML` with data from storage, URLs or shared links; scenario and replay data validated before use       |
| Misconfiguration (A02)       | Content Security Policy and headers for the static host; no source maps or debug flags exposing more than intended |
| Data and privacy (A04, A09)  | Only progress and replays in the browser storage; no analytics or third-party request without a decision         |

Findings are reported to the lead. A confirmed finding is filed as a **private security advisory**
on the repository (never a public issue), fixed through the normal loop, and rechecked.
Gate: no critical or high finding open; medium findings fixed or accepted in `docs/owner-review.md`;
the report `docs/reports/<project>-security.md` merged, without exploit details.

## 10. Decisions and escalation

**Decision register.** `docs/decisions.md` records decisions with IDs (W1, W2, ...). A change to a
decision adds a new entry that supersedes the old one with a reference; never silently rewrite or
delete an entry. Only the lead adds entries; an implementer proposes a decision in its PR.

**Decisions for owner review.** Under the delegated authority (section 1), the lead takes these
decisions itself, records each one in `docs/owner-review.md` with the status **"Confirmed by
delegation, pending owner review"**, labels the PR `owner-review`, and carries on:

- a physics parameter, validation target or expected range not set by the spec, or a change to one;
- coaching wording or a scoring rule not in the spec;
- the controls (default bindings, smoothing rates, response curves);
- anything about privacy, storage, analytics or what the app sends anywhere;
- architecture changes (anything contradicting the spec or a decision), or features the spec defers;
- new dependencies of significant size or risk, or work outside the project's issues;
- a look-and-feel choice the spec doesn't settle, when a driver would notice it.

Each entry says what was decided, the alternatives, why, where it lives (PR, files), and how to
reverse it, so the owner can adjust without reading the code. Routine implementation inside an
issue needs no entry.

**Hard stops.** The lead never does these, whatever the delegation. It records the issue in
`docs/owner-review.md` under "Blocked", labels it `blocked-by-owner`, and moves on:

- merging into `release/web` (a release) without the owner's go, or into `main` outside the merge
  gate;
- anything that needs money, an external account, a domain, DNS, or credentials it doesn't have;
- creating or changing the Netlify site, its settings or secrets (the repository's `netlify.toml`
  is ordinary code);
- adding analytics, error tracking or any third-party service that receives data from users;
- changing the licence;
- changing permission settings, or bypassing a permission denial.

## 11. Guardrails

- **Committed settings** (`.claude/settings.json`) enable Agent Teams, allow a short list of exact,
  read-only commands, and deny pushing to `main` and the integration branch, force pushes, token and
  secret commands, and repository edits. Use exact commands in allow rules: wildcards such as
  `git diff*` also approve dangerous flags.
- **`npm`, `npx` and `scripts/` commands are not auto-approved.** `npm test` runs whatever the test
  files and config say, and `npm ci` can run install scripts, so an agent that edits those files and
  then runs them would execute arbitrary code. They are left to the session's permission mode, never
  to a blanket allow rule.
- **Deny rules are a guard, not a sandbox.** They match the command an agent types, not what a child
  process does. They prevent mistakes, not determined misuse.
- **No branch protection** (owner's choice, W13). The merge gate (section 8) is the rule: the lead
  merges only through PRs that pass it, never by pushing to `main` or the integration branch.
- **Never bypass a permission denial**, never modify settings to grant yourself permissions, and
  never use an unrestricted permission bypass mode to make a run unattended.
- **No secrets in the repository.** The app needs none. If hosting ever needs a token, it lives in
  GitHub secrets, set by the owner.

## 12. Continuity and limits

| Risk                                           | Mitigation                                                                                                     |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| An agent edits the wrong checkout              | Absolute-path assignments and preflight; check `git status` regularly; fall back to worktree-isolated subagents |
| Parallel work conflicts on interfaces          | Contracts merged first (section 6); one PR at a time on surface parameters; the lead relays interface facts    |
| A physics model that feels plausible but is wrong | Validation suite with sourced ranges, physics reviewer on every physics PR, owner and beta testers judge feel |
| The preview shows the wrong branch             | Each branch is previewed from its own worktree, on its own port (section 5)                                    |
| The integration branch drifts from `main`      | Merge `main` in after every release and fix                                                                    |
| GitHub's API limit stops the run               | Look up IDs once, prefer REST, wait for the reset instead of retrying                                          |
| Usage limits or a closed terminal stop the run | The project and PRs hold the state; on resume, reconcile, then send each agent a "Resume:" message             |
| Teammates are not restored by `/resume`        | Respawn them explicitly from the recorded assignments                                                          |
| Scratch files collide between agents           | Unique, issue-prefixed file names                                                                              |
| Cost                                           | Start with two implementers (physics, client) and one reviewer; stop idle agents; scale only if throughput improves |

Agent Teams are experimental. Treat each run as bounded (a phase or a goal), with GitHub preserving
the state for the next session.

## 13. Starting a run

A run starts in an interactive session in the repository, from a goal document
(`docs/goals/<project>.md`) that sets the scope, "Done when" list, delegated authority, schedule and
limits. A minimal kick-off message:

> You are the engineering lead for Winter Driving. Read `CLAUDE.md`, `docs/workflow.md`,
> `docs/spec.md`, `docs/decisions.md`, `docs/knowledge/README.md`, the goal
> `docs/goals/mvp.md` and the current phase of the GitHub project. Work only on issues in the
> current phase whose blockers are resolved. Write contracts first when issues depend on each other.
> Create an Agent Team with at most two implementers (physics, client) and one reviewer, give each
> implementation issue its own worktree and branch from `feat/mvp`, and verify each assignee's
> preflight. Keep the GitHub project and PRs as the durable record. Merge every PR that passes the
> merge gate, only into `feat/mvp`; never push to `main`. Don't wait for me: record the decisions
> listed in section 10 in `docs/owner-review.md` and carry on, and park only issues that hit a hard
> stop. First report the issues you picked, the dependency check, the planned worktrees and
> assignments; then begin.

**Assignment template** (sent to an implementer):

> #12. Your brief is in `<scratch>/brief-issue-12.md`: read it first and follow it exactly. Your
> worktree is `<repo>/.claude/worktrees/issue-12`, branch `mvp/12-magic-formula`, base `feat/mvp`.
> Run the preflight before any edit; all reads, writes, tests, commits and pushes target this
> worktree only. Open a draft PR into `feat/mvp` titled `feat: ...` with the PR template, then
> report to the lead in the implementer format.

## 14. Setup before the first run

**For each new project:** create its integration branch from `main`, and add it to the
`pull_request` branch list of `.github/workflows/ci.yml`, not to `push` (pushes to it run no CI,
section 7). Without it, PRs into the branch run no CI at all.

- [x] Add `.claude/worktrees/` and `.claude/settings.local.json` to `.gitignore`.
- [x] Commit `.claude/settings.json` (section 11).
- [x] Agents: `issue-implementer`, `pr-reviewer`, `physics-reviewer`, `security-reviewer`.
- [x] CI workflow (`.github/workflows/ci.yml`), skipped until `package.json` exists.
- [x] The tech spec, `docs/spec.md`, with the validation targets and their sources.
- [x] The MVP issues (#3 to #61), with "Done when" and "Depends on" lines and "blocked by" links.
- [ ] Owner: the GitHub project "Winter Driving MVP" with Phase and Size fields, created by
      `scripts/create-github-project.sh` from `scripts/mvp-issues.json`.
- [x] The integration branch `feat/mvp`.
- [x] The goal document `docs/goals/mvp.md`.
- [x] The setup issue: `package.json`, Vite, TypeScript, ESLint, Prettier, Vitest, Playwright,
      `.nvmrc`, `vite.config.ts` reading `VITE_PORT` with `strictPort`. Then update the Commands
      section of `CLAUDE.md`.
- [x] Owner: no branch protection on `main`; hosting on Netlify (W13).
