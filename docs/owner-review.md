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

## Blocked

### B1. Hosting for the public site

**Status:** Blocked, waits for the owner · **Date:** 2026-12-17 · **Issue:** #56

- **Decided:** Netlify (W13). The lead adds `netlify.toml` (build command, publish folder,
  headers) in #56.
- **Needed:** the owner creates the Netlify site and links it to this repository, with
  `release/web` as the production branch (W14; in progress on 2026-12-17).

### B2. Release QA and closed beta

**Status:** Blocked, waits for the owner · **Date:** 2026-12-17 · **Issue:** #57

- **Needed:** the owner runs `docs/release-qa.md` and invites the closed beta (drivers who have
  taken a skid-control course; spec, section 14, question 2).
- **Then:** the lead turns the feedback into issues or decision log entries.
