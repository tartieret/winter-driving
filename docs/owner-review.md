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

### R2. The technique checks a drill can score

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #6 ·
**PR:** #69

- **Decided:** the "Correct technique" part of the score (spec 8.4) is a list of named checks that
  each drill picks from: brake progressively (drill 1), gentle throttle when pulling away (1, 4),
  press and hold the brake with ABS (2), do not pump ABS (2), steer around the obstacle (2), ease
  off a locked brake to steer with ABS off (3), ease off in a skid (5 to 7), no added steering in
  understeer (5), brake released in a rear-wheel skid (6), look and steer where you want to go
  (6, 7), straighten the wheels as the car straightens (7).
- **Alternatives:** only the four checks spec 8.4 names (no pumping, brake released in a rear skid,
  steering toward the intended path, no added lock in understeer), which leave drills 1, 3 and 4
  without a technique check; free-form checks written per drill.
- **Why:** each drill scores the technique it teaches, in the official wording (ICBC Learn to Drive
  Smart, Canada Safety Council, Manitoba Public Insurance), and the scoring (#46) has a fixed list
  to implement and test.
- **Where:** `src/scenarios/types.ts` (`TECHNIQUE_CHECK_IDS`); the scoring implements them.
- **To reverse:** edit the list; the validator and the drills that use a removed check follow.

### R4. Keyboard and gamepad smoothing rates the spec does not set

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #26 ·
**PR:** #76

- **Decided:** keyboard steering ramps from centre to the current range in 0.75 s and returns to
  centre in 0.4 s from it, both capped at 720°/s at the steering wheel (the gamepad's limit), so a
  return from full lock at parking speed takes 0.73 s. The range shrinks linearly with speed
  between 20 km/h (full lock) and 100 km/h (25 %). Keyboard pedals reach full in 0.5 s (spec) and
  release from full in 0.2 s. On the gamepad, the dead zone (0.05, rescaled so the output still
  runs from 0 to 1) and the `|x|^1.5` curve apply to the stick and both triggers; only steering is
  rate limited, the triggers are not ramped. The device used last drives the car, switched on a
  change, never on a held value: the gamepad takes over when a stick or trigger value moves by
  more than 0.01 (after dead zone and curve) between frames, the keyboard when a driving key is
  newly pressed. The steering continues from its current value without a jump; the gamepad
  pedals are not ramped, so a switch to a trigger sets the pedal to the trigger's value at once.
  Only pads with the browser's standard mapping are used, and the gamepad reads neutral while the
  page is unfocused or hidden. Default keys: arrows or WASD (physical positions, so
  ZQSD on an AZERTY keyboard), Shift for the 50 % cap; gamepad left stick, right trigger
  throttle, left trigger brake.
- **Alternatives:** steering rates in absolute units (the same wheel speed at every speed, so the
  small high-speed range would be reached almost at once); a pedal release as slow as the apply
  (0.5 s), which delays easing off the brake in a skid; the curve on the stick only.
- **Why:** range-relative ramps keep the keyboard equally fine at every speed; the 720°/s cap keeps
  the keyboard no faster than a gamepad; a quick release lets the driver ease off as the coaching
  asks; the curve on the triggers gives finer control at light pressure for progressive braking.
- **Where:** `src/input/tuning.ts` (`INPUT_TUNING`, every value in one place), `src/input/bindings.ts`
  (`DEFAULT_BINDINGS`).
- **To reverse:** change the values there; `src/input/mapping.test.ts` states the expected timings.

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
