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
  independent review and CI before the lead merges, only the owner merges into `main`.
- **Added for this project:** a `physics-reviewer` agent and a physics gate on every change to the
  vehicle model, because a model that feels plausible but is wrong is the largest risk.
- **Dropped from A320 Expert:** Docker stacks, payments and mobile gates, Semgrep and the release
  branches, since the app is a static site with no backend yet.
