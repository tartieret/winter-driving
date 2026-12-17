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

### R3. Replay snapshots stored in single precision

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #7 ·
**PR:** #75

- **Decided:** the replay record stores its 60 Hz state snapshots with 32-bit floats (about 7
  significant digits), and the driver inputs of every step rounded to 1/32767 (steering) and
  1/65535 (pedals). A 90 s drill run takes about 2.8 MB.
- **Alternatives:** full 64-bit snapshots, exact but about 5.5 MB for 90 s, over the 5 MB budget of
  issue #7; 64-bit with compression, which would need an asynchronous decoder or a new dependency.
- **Why:** the replay never re-simulates (W6): what single precision rounds is what the replay and
  the telemetry strip draw, and the rounding (0.1 mm at 1 km, microseconds of time) is far below
  what a driver can see. The record keeps a flag for 64-bit snapshots, which the determinism tests
  use. The input rounding (3e-5 of full travel) is below what a gamepad or the keyboard ramp can
  resolve, so the worker loop (#20) feeds the rounded input (`quantiseInput`) to the physics and
  records that same value: the recorded input is exactly the one the car used, and re-simulating a
  record from its inputs reproduces its 64-bit snapshots exactly.
- **Where:** `src/coach/replay.ts` (`encodeReplay`, `snapshotPrecision`).
- **To reverse:** make 64-bit the default in `encodeReplay` and raise the size budget, or reduce
  the snapshot rate.

### R5. Look of the scene and the generic sedan

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #28 ·
**PR:** #77

- **Decided:** an overcast winter look: pale blue-grey sky with fog of the same colour, white snow,
  a soft sky light plus a high sun from the front left that casts shadows at the medium and high
  presets. The car is a generic low-poly four-door sedan in a muted red (so it stands out on snow),
  dark tinted glass, black tires with grey rims and a bar across each rim so wheel spin is visible,
  pale headlights and red tail lights. No logo or brand shape. Presets: low (no sun shadows but a
  soft dark contact shadow under the car, 300 m draw distance, pixel ratio 1), medium (shadows,
  600 m, up to 1.5), high (sharper shadows, 1200 m, up to 2); medium is the default. The fog starts
  at 60 m on every preset, so a preset only changes where the fog becomes opaque.
- **Alternatives:** a white or silver car (hard to see on snow); a clear blue sky (less typical of
  snowfall conditions); a loaded 3D model file (adds an asset and a licence to track).
- **Why:** a readable car against snow, a calm low-poly style that holds the frame rate (spec 9,
  10), and nothing to license (W11).
- **Where:** `src/render/scene.ts` (`SCENE_COLOURS`), `src/render/sedan.ts` (`SEDAN_COLOURS`,
  body shape), `src/render/quality.ts` (`QUALITY_PRESETS`).
- **To reverse:** change the colour constants, the body profile or the preset table; nothing else
  depends on them.

### R9. Look of the roads and terrain

**Status:** Confirmed by delegation, pending owner review · **Date:** 2026-12-17 · **Issue:** #29 ·
**PR:** #81

- **Decided:** roads are marked as a BC two-lane highway: a dashed yellow centre line (3 m dashes,
  6 m gaps) and solid white edge lines 0.3 m inside each edge, all 12 cm wide. The 3 m / 6 m
  centre line follows the Alberta Highway Pavement Marking Guide (2003, broken yellow centre line
  on rural two-lane highways) and the Ontario Traffic Manual Book 11; in Ontario 3 m / 9 m is the
  rural pattern for white lane lines between lanes of the same direction, not for the centre line.
  The BC MoTI Manual of Standard Traffic Signs and Pavement Markings (section 7.2.2) could not be
  read from this environment, so the owner should confirm against it; those guides also give
  10 cm lines, so 12 cm may be slightly wide. On packed snow the
  road is pale grey-white with darker packed wheel tracks in each lane, and the paint shows only
  in patches where the snow cover is thin; on dry asphalt it is dark grey with clear markings and
  a little drifted snow along the edges. The ground beside the road stays at the road's level for
  4 m, with a snowbank (its height comes from the scenario) between about 0.4 m and 3.6 m from the
  edge, then rolls up or down by up to 4 m over the next 16 m (seeded, so the same scenario always
  has the same hills). Under a bridge the ground drops 8 m. The terrain is flat-shaded low-poly
  snow. All textures are generated in code, nothing to license. Where the terrain of one road
  reaches over another road (two roads side by side, the legs of a switchback), it is clamped to
  stay at least 0.1 m under that road's surface and rises from its edge no steeper than 1 in 1, so
  it never shows through a road or becomes a hidden bump for the collider. Known gaps for #18 and
  the highway issue (#44): under a bridge the ground drops right at the paved edge, so the deck
  shows as a sheet with an open side, and there is no terrain beyond station 0 or the road's end.
- **Alternatives:** fully white snow roads with no visible markings (no lane cue for the driver);
  clear markings on snow (unrealistic, and suggests more grip than there is); image textures (an
  asset and a licence to track); a rectangular terrain grid (too many vertices for the 10 km
  highway).
- **Why:** partly covered markings are what spec 9 asks for and what drivers see in BC winters;
  the wheel tracks give a lane cue on snow; the flat zone and snowbank keep the edge readable and
  the terrain never rises into the road.
- **Where:** `src/render/roadMesh.ts` (`ROAD_COLOURS`, `MARKING_PERIOD`, `DASH_LENGTH`,
  `LINE_WIDTH`), `src/scenarios/terrain.ts` (`TERRAIN_RELIEF`, `FLAT_DISTANCE`, `RELIEF_RAMP`,
  `SNOWBANK_PROFILE`, `BRIDGE_DROP`, `ROAD_CLEARANCE`, `ROAD_CLAMP_SLOPE`, `ROAD_CLAMP_REACH`).
- **To reverse:** change those constants; the terrain shape also changes the collider (#18), so
  physics tests that drive off the road may need new expected values.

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
