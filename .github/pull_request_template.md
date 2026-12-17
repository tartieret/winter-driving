<!--
Title in the commit style ("feat: Short description"), like every commit in the PR. Write for the
product owner, who is not following the implementation: plain language, no file-by-file tour.
This repository is public: no personal data or private notes.
-->

Issue: #___

<!-- PRs into an integration branch (feat/...) don't close issues automatically: the lead closes the issue after the merge. -->

## What changes

<!-- What a driver can now see or do, or how the car now behaves, and why. Describe behaviour, not
code. Mention technical points only when they affect behaviour, risk or a future decision. -->

## Decisions

<!-- Every product or technical decision this PR makes or relies on, with its ID (W-number in
docs/decisions.md, R-number in docs/owner-review.md), the option chosen and the alternatives
rejected. Decisions listed in section 10 of docs/workflow.md are added to docs/owner-review.md in
this PR. Write "None" if there are none. -->

## Done when

<!-- Copy the "Done when" criteria from the issue and check each one. -->

- [ ] ...

## Verification

<!-- Commands run and results (test counts, validation results against their targets), and for UI
or rendering changes screenshots at 1280x800. -->

## Review rounds

<!-- What the independent (and physics) review rounds found, what was fixed, what was left out and why. -->

## Checklist

- [ ] Linked to its issue above, base branch is the project's integration branch (or `main` for a fix on main)
- [ ] `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass
- [ ] Physics: no scripted force, grip multiplier or hidden assist; validation ranges unchanged or sourced
- [ ] The decision log and `docs/owner-review.md` updated if a decision was taken
- [ ] Manual checks the tests cannot do added to `docs/release-qa.md`
