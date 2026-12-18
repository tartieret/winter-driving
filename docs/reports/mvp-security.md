# MVP security review

**Issue:** #55 · **Date:** 2026-12-18 · **Process:** `docs/workflow.md`, section 9

## Result

No critical, high or medium finding. Three low findings, two fixed and one accepted (below). The
gate of section 9 is met: nothing critical or high open, no medium to fix or accept.

## Scope

The whole tree of the integration branch `feat/mvp` at commit `31774dd`, which is the full
difference between `main` and `feat/mvp` for this project. The app is a static site with no backend
and no accounts.

Section 9 expects the review once the build tasks are done and before the final review. It ran
after the Drills release instead, while the polish issue (#54) was still open, so changes merged
after `31774dd` are not covered (see "Still outstanding").

## Method

### Supply chain

- `package-lock.json`: every package resolved from the public npm registry with an integrity hash;
  `npm ci` installs from it alone.
- Two runtime dependencies, both pinned to an exact version (`three`, `@dimforge/rapier3d-compat`).
  Neither runs an install script. The only package in the lockfile with an install script is
  `fsevents`, an optional, macOS-only dependency of the build tools that never ships to the browser
  and is not installed on Linux.
- `npm audit --omit=dev`: no known vulnerability in the runtime dependencies.
- GitHub Actions: every third-party action pinned by commit SHA, with its tag in a comment;
  checkout keeps no credentials; the CI workflow token is read-only (`contents: read`); the PR labeler workflow also has
  `pull-requests: write`, to label PRs, on the `pull_request` trigger.
- The pre-commit hook repository was pinned by tag (L1).

### Injection

- No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval` or `new Function`
  in `src/`. The UI builds its elements through one helper, `el()`, which sets text with
  `textContent`.
- Settings and scores from `localStorage` are parsed field by field, each checked for type and
  range, with a default for anything missing or malformed.
- Replays are read only from the app's own IndexedDB store, and only through `decodeReplay`, which
  checks the format before use. No replay, scenario or setting is loaded from a URL or shared link.
- URL flags select a development view and its options only (L2).

### Configuration

- `netlify.toml` sets a strict Content Security Policy (this origin only, no inline script or
  style, `wasm-unsafe-eval` for the physics WebAssembly, no framing, no forms, no plugins) and
  `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy`.
- The policy was checked against the built app served with these headers: the home screen, a
  drill, the replay viewer and the development views load with no policy violation in the console.
- The production build has no source maps (`sourcemap: false`) and no debug flag beyond the
  development views of L2.

### Data and privacy

- Only the browser's own storage: `localStorage` for settings and progress, IndexedDB for replays.
- No network request after the page loads, no cookies, no analytics, no third-party script, font
  or image.

### Secrets

- The git history was searched for keys, tokens, passwords and private keys: none found. The
  pre-commit hooks include `detect-private-key`.

## Findings

| ID  | Severity | Finding                                                                                                                                                       | Outcome                                                                                                                                                                                      |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Low      | `.pre-commit-config.yaml` pinned its hook repository by tag, which can be moved.                                                                              | Fixed: pinned by commit SHA, with the tag in a comment.                                                                                                                                      |
| L2  | Low      | The development views (`?scene`, `?worker`, `?replay`) are reachable on the production build.                                                                 | Accepted (`docs/owner-review.md`, R49): the browser tests and the release QA run them on a production build. They read only their own URL flags, no stored data, and send nothing.         |
| L3  | Low      | CI ran no dependency check, so a known vulnerability in a runtime dependency would not be flagged.                                                            | Fixed: CI runs `npm audit --omit=dev --audit-level=high` and fails on a high or critical advisory.                                                                                           |

No finding needed a private security advisory.

## Still outstanding

- osv-scanner (section 9) was not run on the lockfile; `npm audit` covers the same npm advisory
  data for the runtime dependencies, but not the build tools.
- The headers in `netlify.toml` were checked against a local server, not on the deployed site.
- Re-run this review on the final tree: after the polish issue (#54) merges and before the final
  review (#57), on the difference between `main` and `feat/mvp`.
