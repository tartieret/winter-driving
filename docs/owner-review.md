# Owner review

Decisions the lead took under delegated authority, and issues parked at a hard stop, for the product
owner to review from the project's integration branch (see `docs/workflow.md`, sections 1 and 10).
An entry ships only when the owner merges that branch into `main`.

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

None yet.

## Blocked

### B1. Hosting for the public site

**Status:** Blocked, waits for the owner · **Date:** 2026-12-17 · **Issue:** #56

- **Needed:** choose GitHub Pages (proposed, W8) or Cloudflare Pages, and enable it. Creating the
  hosting is a hard stop (`docs/workflow.md`, section 10).
- **Then:** the lead adds the deploy workflow and records the choice in `docs/decisions.md`.

### B2. Release QA and closed beta

**Status:** Blocked, waits for the owner · **Date:** 2026-12-17 · **Issue:** #57

- **Needed:** the owner runs `docs/release-qa.md` and invites the closed beta (drivers who have
  taken a skid-control course; spec, section 14, question 2).
- **Then:** the lead turns the feedback into issues or decision log entries.
