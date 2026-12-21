# Release QA

Manual checks for the next release: what the automated tests cannot judge (how a drill feels,
keyboard and gamepad behaviour, browsers and GPUs, performance on a weak laptop, rumble, audio).
The rules for adding an entry are in `CLAUDE.md`, section "Release QA Notes". Before a release, run
the checks under `Unreleased`, then rename that heading to the release version.

## Standing checks (every release)

- Chrome, Firefox and Safari on a laptop with integrated graphics: the free drive holds the
  frame-rate target in `docs/spec.md`.
- Keyboard only: every MVP drill can be completed with the correct technique.
- Gamepad (Xbox and PlayStation): analog steering, throttle and brake respond, and rumble fires on
  ABS and wheelspin where the browser supports it.
- The disclaimer is reachable from the home screen.

## Unreleased

- **Loading screen, and drill 1's stops side by side and on the road (issue #167, R60, PR
  #168).** On a slow connection (browser developer tools, "Slow 4G" and CPU slowed 4x), in
  Chrome, Firefox and Safari: open the site and check that the first thing shown is the dark
  screen with "Winter Driving" and "Loading...", never "Under construction" or a white page, and
  that the title does not move when the home screen (or, on a first visit, the disclaimer) takes
  over. With JavaScript turned off, check the message that the app needs JavaScript and WebGL.
  In the developer tools, block the request URL pattern `*assets/app-*` and reload: check that
  the loading line turns into "Winter Driving could not load..." rather than "Loading..." forever.
  Then drive drill 1 with the keyboard, once in the chase view and once in the driver view: during
  the packed snow part, check that the amber line and the "Your dry stop" sign are readable on the
  approach and do not hide the stop line or the cones, and that you can tell whether the snow stop
  ran past the mark (in the chase view at rest, a long overshoot leaves the mark behind the camera;
  the replay's top-down view shows both). On the results screen, check the two bars with the speed at
  braking under each name (in km/h, then in mph after switching the unit in Settings), the "times
  the distance" line (worded "At the same speed" when the two speeds differ by more than 2 km/h),
  the note that the sign counted from the stop line, and the white ticks (12 m and 33 m) at 1280x800 and 1920x1080, with the
  Retry and Next drill buttons still in view. Why: the tests check that each piece is there; only
  a person can judge whether the comparison reads at a glance and whether the sign is legible at
  speed on a real screen.

- **Navigation between drills and the ready hold (issue #165, R59, PR #166).** With the keyboard only, then
  with an Xbox or PlayStation gamepad only (no keyboard), on a laptop at 1280x800: start drill 1
  from the drill list and check that the car waits at its start with the brief and "Press Space
  (or A on a gamepad) to start." in the bar, the speed on the HUD not changing, for as long as you
  wait; change the camera (C) and open and close the pause menu during the wait; then start it.
  Check that drill 1's packed snow part waits again, and that drill 4's car does not roll back
  before you start. Finish a drill well and one badly: after the good run "Next drill" is
  highlighted and Enter (or A) starts the next drill, waiting at its start; after the bad run
  "Retry" is highlighted; after drill 7, "Drill list". Try R, N, P and Esc on the results screen,
  and Resume, Retry, Drill list and Home in the pause menu (R retries there too). With the gamepad:
  A presses the highlighted button, the D-pad moves between buttons, B goes back, X retries, Start
  pauses and resumes. Check that holding the brake through the wait brakes from the first moment,
  and that a gamepad button never moves the car. Why: the end-to-end tests drive the keyboard
  only; whether the wait feels natural, whether the highlighted action is the one a driver wants,
  and how a real gamepad behaves need a person and a pad.

- **Drill instructions at the bottom, what to do and when, and the score explained (issue #163,
  R58, PR #164).** With someone who has never used the simulator, on a laptop at 1280x800 and on a
  1920x1080 screen: open the drill list and ask them, without help, what drill 1 asks, when to
  brake and what earns points (open "What to do, and how it is scored"). Then run drills 1, 2, 3,
  6 and 7 in the driver view and in the chase view. Check that the bar at the bottom never hides
  the road ahead, the stop line or the cones, and does not cover the HUD or the mouse steering
  mark (Settings, Controls, Steer with the mouse); that the brief can be read before the cue
  replaces it (drill 1 gives about 4 s); that each cue appears at the line where the action is
  due and says the action plainly; and that drill 1 says "Part 2 of 2: packed snow" on the second
  stop. Ask them afterwards whether they knew what to do and when, and whether the score
  breakdown matched what the list told them. Why: the tests check the text, the cue markers and
  the bar's position, not whether a first-time driver understands them in time.

- **The car looks like a compact hatchback after the second-generation Toyota Matrix (issue #158,
  R57, PR #159).** On a real GPU, at medium and high, in the free drive: look at the car with the
  chase camera in the sun, and turn the camera round it in a replay (or open
  `/?scene&scenario=highway&camera=chase&orbit=38`, then `orbit=90`, `orbit=120` and `orbit=145`).
  Check that someone who knows the Matrix recognises the shape, from behind too (the hatch glass
  should look raked, not like a van's), that no logo or lettering shows anywhere, that the glass
  reads as tinted glass with the sky in it, that the paint reads as a dark red, and that the head
  and tail lamps sit where they should; the high-mounted stop lamp under the spoiler is dark until
  the brake is pressed and lights with the tail lamps. Then from the driver's seat at 60 and 90
  degrees of field of view: no red paint or gap shows between the dashboard and the windscreen or
  below the side windows, the hood is visible beyond the dashboard, and the higher eye point feels
  like sitting in a hatchback. At 90 degrees only a thin band of hood shows beyond the dashboard: in
  the understeer drills, check that this band is still enough to judge where the car points (if not,
  the dashboard can drop a little, R57). At high, the snow at the base of the windscreen should look
  like a little snow on the cowl, not a white bar. At low, check the car still looks complete and
  the frame rate holds. Why: the tests check the size, the windows, the mirrors and the cabin's
  coverage with rays, not how the car looks or whether it is recognisable.

- **Trees: BC conifers in winter, near and far (issue #108, R55, PR #157).** On the reference
  laptop of R50 with `/?perf` at medium, free drive on the mountain highway: check the readout
  still shows at least 59 fps and under 12 ms main-thread time per frame at the start, in the
  forest past the bridge and in the shaded curve, and the same at high on a stronger GPU. Then
  look, at medium and high: from the driver's seat, trees at 30 to 200 m read as spruce, fir and
  pine with snow on the branches, not as cones; no tree pops, flickers or changes shape where it
  passes from the full model to the flat far version (about 80 m at medium, 160 m at high: drive
  past a stand and watch it); the needles' edges do not crawl or shimmer while driving; trees in
  the shaded curve look darker and bluer like the ground there; at low, the far versions alone
  still look like trees. Far stands near the vanishing point show no pale or white specks, and
  the snow on far trees fades out gradually rather than at one distance (on a real GPU with
  MSAA, at 1280x800 and 1920x1080). Right after a first load, the trees may appear a moment after the road:
  check it is not noticeable once a drive starts. Why: the tests check the models, textures,
  placement and the gathering of near trees, not how the forest looks or what it costs on a real
  GPU (the software renderer used in the tests draws the alpha-tested cards slower than a GPU).

- **A failed run scores at most 60, in every drill (R51, the failed-run cap PR).** Run each of
  drills 2 to 7 once to a failure (drive into the obstacle, off the road, or let the time run out)
  and once to completion. Check that every failed run shows 60 or less, that the results screen
  shows "A failed run scores at most 60: this run would have scored N." when the cap lowered it,
  and that the breakdown and coaching lines still say what went right. In drill 3, brake at the
  threshold but late enough to clip the cones, then drive into them without braking: both read
  60. Note whether the breakdown makes the difference clear enough, since the coaching lines are
  the same for both (R51). In drill 1, make a good dry stop, then run off the snow pad: the drill
  reads 60, with one note giving the mean of the parts before the cap. Why: the tests check the
  totals and the note's text; whether a driver
  reads a capped score as fair, next to the breakdown, needs a person.

- **Graphics upgrade: light, sky and ground (issue #108, R52).** On the reference laptop of R50
  (Iris Xe, 1920x1080, current Chrome), free drive on the mountain highway with `/?perf` at the
  medium preset: check the readout still shows at least 59 fps and under 12 ms main-thread time per
  frame on the straight at the start, on the bridge and in the shaded curve. Then look, at medium
  and high, and on a second GPU if one is at hand (an AMD or NVIDIA laptop, a Mac): the sky is
  blue overhead with no seam where the fog meets it; sunlit snow is bright but keeps its texture
  (not flat white); the car's shadow is crisp near the car with soft edges and does not flicker or
  crawl while driving; the polished wheel tracks on packed snow look glossy at a low angle without
  shimmering or moire into the distance; from the driver's seat on packed snow (highway, drill 2
  start) the dashed centre line and both edge lines read at a glance, partly covered, and the
  road's edges stand out from the snowbank; the faint sheen on dry asphalt (drill 1's dry strip)
  stays at the edges, out of the wheel paths; the car's shadow at medium and high ends at a 24 m
  square around the car, so a long shadow (the guard rail's, with the low sun) can stop short in
  the chase view, which is expected; the snowbanks look soft; at high, the snow glints here and there as the view moves, without
  flickering noise. At low, check the ground looks as plain as before and the frame rate is the
  best of the three. Why: headless tests draw with a software renderer, so neither the look on a
  real GPU nor its frame rate can be judged there; the new materials cost GPU time at medium.

- **Graphics upgrade: sky, distant mountains, bloom and anti-aliasing (issue #108, R56).** On
  the reference laptop of R50 (Iris Xe, 1920x1080, current Chrome), production build, free drive
  on the mountain highway with `/?perf`. (1) At medium, record the frame rate and the mean
  main-thread time on the start straight, the bridge and the shaded curve: they should stay at the
  R50 targets (at least 59 fps, under 12 ms). Repeat at high, where the bloom and SMAA add
  full-screen passes on the GPU, and note the figures; if high drops well below medium, say so.
  (2) Look, at low, medium and high: the sky is a deeper blue overhead, still with no seam where
  the fog meets it; at medium and high, soft clouds drift slowly and never pop or crawl as the
  camera turns; the snow-capped ranges on the horizon read as distant mountains (bluer and paler
  far away), never as a painted wall, and their foot melts into the fog with no hard line or
  stair steps; they never move against the trees as the car drives. (3) On the highway near
  station 1,500 (the straight heading toward the sun), from the driver's seat: the sun shows as a
  small bright disc with a soft glow, and at high a gentle halo; the sun's glint on the hood
  glows a little at high without washing over the dashboard. (4) At high, thin lines (guard rail
  posts, the edge lines far ahead, tree tips) should crawl less than at medium. Why: headless
  tests draw with a software renderer, so neither the look of the bloom, the clouds' motion nor
  the GPU cost of the post-processing on a real laptop can be judged there.

- **Graphics upgrade: the car, trees, guard rails and cones (issue #108, R53).** On a laptop
  with a real GPU (the reference laptop of R50 if at hand), production build, full screen at
  1920x1080. (1) Free drive on the mountain highway at medium with `/?perf`: drive the start
  straight, the bridge and the shaded curve, and record the frame rate and the mean main-thread
  time; it should stay at the R50 targets (at least 59 fps, under 12 ms). Repeat at high and
  note the figures, with the triangle count the readout shows (most of it is trees); at low,
  the trees are thinned to 40 %: check the forest still reads as one. (2) At medium and high, chase camera: the car reads as a modern sedan, the
  paint shows a clear-coat highlight, the tail lamps brighten the moment the brake is pressed and
  dim when released, the wheels steer and spin; the rims and tyre tread show when the car turns.
  At high, check the snow on the roof. At low, check the car still reads (no clear coat, fewer
  segments) and that switching low, medium, high in Settings from the pause menu changes the look
  when the run resumes, and the run does not go on behind a frozen picture. Start each drill once:
  the picture may hold still for a moment before the car moves, never once it moves. (3) The guard rails on the bridge look like steel W-beams on posts; the
  trees stand on the snow (none floating or sunk), none on the road or in the creek under the
  bridge; cones in drill 2 show their white collars; the trees read as dark green spruces with
  snow on the upper face of each branch layer, some slim, some broad. (4) Driver camera (the
  default) at low, medium and high: a dark dashboard across the bottom with the red hood beyond
  it, the A-pillar on the left, the roof's edge along the top and the interior mirror at the top
  right; no door mirror floating in view; the hood reads as red paint with a soft reflection,
  not a pale glare. Step the field of view with `[` and `]` from 40° to 90°: the cabin stays
  attached to the view and never covers the road ahead of the hood. Switch to the chase camera
  with C: the door mirrors are back and no dashboard shows. Why: headless tests run software
  WebGL, where the frame rate and the look of the lighting say nothing about a laptop GPU, and
  whether the cabin frames the view well is a judgement no test makes.

- **Graphics upgrade: tire tracks, snow spray and the cabin (issue #108, R54).** On a laptop
  with a real GPU (the reference laptop of R50 if at hand), production build, 1920x1080. (1) At
  medium with `/?perf`, free drive on the mountain highway and drive the start straight, the
  bridge and the shaded curve: the frame rate and main-thread time stay at the R50 targets (at
  least 59 fps, under 12 ms); note the draw calls (two more than before). (2) Chase camera at
  medium and high: drill 2, brake hard and hold: four tracks run back from the tyres, a step
  darker than the snow, with a fine tread print, and fade out far behind; they do not flicker or
  float above the road, and do not show on the dry strip of drill 1. Drill 5 or 7, make the car
  slide: the sliding tyres' marks turn wider and smoother, and snow puffs from the wheels and
  falls within about a second, more the harder the tyres slip. Press R to restart: the tracks
  are gone. Watch the replay and scrub it: scrubbed back, the tracks start again from there;
  scrubbed forward, they leave a gap (both expected); switching the camera keeps them. At low there is no spray and the tracks are shorter. (3) Driver camera at 1280x800
  and 1920x1080: the interior mirror sits under the grip and heading panel, not behind it, and
  right of the coaching text; step the field of view up to 90° with `]`: no gap shows between
  the dashboard, the pillars and the roof's edge, and no red paint shows under the dashboard.
  Why: headless tests draw with a software renderer at a few frames per second, so how the
  tracks and spray look and move at 60 fps, and their cost on a real GPU, need a person.

- **Browser smoke tests on Firefox and WebKit (issue #52).** On a machine with Playwright's
  browsers (`npx playwright install firefox webkit`), run `npm run test:smoke:all` and check that
  the three @smoke tests pass on Firefox and WebKit as they do on Chromium (first launch and the
  disclaimer, drill 2 to the post-run screen with a score, the physics worker rate). Then open the
  production build (`npm run build && npm run preview`) in desktop Firefox and Safari, run one
  drill to the post-run screen, and check the browser console shows no error. Why: CI runs the
  smoke tests on Chromium only; Firefox and WebKit, and real Safari, were not run by the change.

- **Reference input traces (issue #51, R48).** On `/`, Drills, at 1280x800: run drills 1 to 7
  once each, press Replay, and check that the dashed reference lines (steering, throttle, brake)
  are readable under your own inputs and do not hide them, that the legend shows "reference
  (scripted)", and that each reference looks like the technique the drill teaches (drill 2: brake
  down and held, the wheel still as the car stops; drill 5: off the throttle as the front slides;
  drill 6: off the brake as the rear slides). End a run early (off the road) and check that the
  reference stops at the run's end. Why: the tests
  check that each trace scores well when driven again; whether it helps a driver compare needs a
  person.

- **Frame rate, main-thread time and physics budget on the reference laptop (issue #53, R50).**
  On the reference laptop of R50 (Core i5-1135G7, Iris Xe, 8 GB dual-channel, 1920x1080 at 60 Hz,
  on mains power, Windows power mode "Best performance", current Chrome, no other tab or app
  open). Record the exact model, the Windows display scaling and Chrome's version.
  1. Open the release build at `/?perf` (or locally: `npm run build && npm run preview`, then
     `http://localhost:4173/?perf`). Press F11 for full screen. In Settings, check that the quality
     preset is Medium (the default).
  2. Free drive, Mountain highway, Start. Drive in the right lane at about 80 km/h for the whole
     road. The readout at the top of the view shows the frame rate, the mean and 95th percentile
     main-thread time per frame, the render call's share, and the draw calls and triangles. Write
     down all of them after 10 s on the straight at the start, on the bridge, and in the shaded
     curve after it (let each settle for about 5 s).
  3. Pass: at least 59 fps and a mean under 12 ms at all three places, and the low-frame-rate and
     "running slow" warnings never show. If it fails, note the draw calls and triangles and try
     the Low preset (Settings) to see whether the GPU or the main thread is the limit (a frame rate
     that rises on Low while the main-thread time stays well under 12 ms points at the GPU).
  4. Main-thread work outside the frame callback (input timer, worker messages, HUD layout and
     paint, garbage collection): with DevTools open (F12, then the Performance panel; DevTools makes
     the page a little slower), record 10 s of driving on the bridge. In the Main track, check that
     the work of each frame (the tasks between two frame markers) stays under 12 ms apart from rare
     spikes, and note the longest.
  5. Physics real-time ratio: in the same recording, open the physics worker's track (a worker
     thread named after `physics.worker`), select the 10 s and read "Scripting" in the Summary tab: under 1 s (10 % of a core,
     spec 10). Then open `/?worker&seconds=30`: it must report 1000 steps per second (within 1 %),
     never running slow.
  6. Repeat steps 1 to 3 in Firefox (the readout works the same; Firefox's timer is coarser, so
     trust the mean more than the 95th percentile). Put the figures in
     `docs/reports/mvp.md` (Performance).
  Why: tests run headless with software WebGL (SwiftShader) on a cloud machine with no GPU, at
  about 5 to 10 fps; the frame rate and the cost of the draw calls on a laptop GPU can only be
  measured on the laptop.

- **Replay viewer and telemetry strip (issue #49, PR #141, R47).** On `/`, Drills, at 1280x800 and
  1920x1080, in Chrome and Firefox on a laptop with integrated graphics: run drills 1, 2, 5, 6 and
  7 (once well, once badly), press Replay (or P) on the post-run screen. Check that the replay
  shows the run as you drove it (where the car slid, where it stopped, cones hit disappearing at
  the hit), that 0.25x and 0.5x are smooth, that the chase and top-down cameras keep the car in
  sight above the panel, that dragging across the strip and the scrubber is smooth, also on
  `/?replay` (a synthetic 90 s recording; at least 30 fps: drag for a few seconds and watch for
  stutter), and that the strip is readable at 1280x800, also the slip and yaw rows of a short
  drill with small slip: the skid marker lines up with the slip angles growing and the yaw rate
  leaving its dashed target (in drill 5, the understeer drill, the actual yaw rate stays under the
  target through the plough, while the dotted ESC target drops onto it), a reaction marker with
  the steering or pedal change, and each marker colour can be told apart in the legend. In drill
  1, switch between the dry and packed snow parts. Keyboard only: Tab through the controls, Space,
  the arrows (held: the replay keeps stepping), C and Esc. Why: headless tests draw WebGL in
  software at about 10 fps, so the frame rate with the 3D view, and whether the strip helps a
  driver see what went wrong, need a person on real hardware.

- **Post-run screen (issue #48, PR #137, R46).** On `/`, Drills, at 1280x800 and 1920x1080 (and
  a laptop at 1366x768), run drills 1, 2, 5, 6 and 7 with the keyboard, once well and once badly (drill 5: no
  steering, off the bank). Check that the screen comes up right after each run, that the outcome,
  score, events and coaching lines agree with what happened on the road, that drill 1 shows both
  stops side by side, that the coaching is readable without scrolling at 1280x800, that Tab
  goes from Retry to Drill list (Replay is disabled and skipped), that R and Esc work, that Retry
  feels instant, and that the drill list then shows the end-of-session message with working ICBC
  and DriveBC links and its Back button still on screen. In drill 7, let the slide grow again
  after a first counter-steer and check that the event list reads sensibly ("The slide grew
  again. Your next reaction ..."). Repeat once in mph. Why: the tests check that the screen shows and retries in
  under 1 s; whether it reads clearly and helps a driver fix the next run needs a person.

- **Drill 5, too fast into a curve (issue #41, PR #132, R42).** On `/`, Drills, Drill 5, with the
  keyboard and then a gamepad, in Chrome and Firefox: keep the throttle into the curve and check
  that the front of the car visibly slides wide (the nose points into the curve, the car goes
  straighter) and that the run ends, failed, as soon as a wheel reaches the snowbank, before the
  bank pushes the car back; then, on the next run, take the foot off the accelerator as the front
  slides and hold the steering where it is, and check that the car tightens its line and reaches
  the end of the curve on the road. Winding on more lock instead also tightens the line in this
  tire model (R42 owner question): check whether the lower score and its feedback line are enough
  to make the lesson clear. Holding the left arrow key through the slide is not scored as added
  lock as the keyboard's range widens with the car slowing. Why: the tests judge scripted
  drivers; whether the slide is readable on screen, the end on the bank is fair, and the cure
  feels like the cure, with a keyboard's ramped steering, needs a person.

- **Drill 7, overcorrection (issue #43, PR #135, R44).** With the keyboard, then a gamepad, run drill 7 a few
  times: change lanes around the cones at 70 km/h, briskly enough that the rear slides, catch it,
  and straighten the wheels as the car straightens; then hold the counter-steer on purpose. Check
  that the first slide is catchable and feels like a slide (not a spin from nowhere), that holding
  the counter-steer swings the tail the other way, that the cue shows at the painted line, and
  that the finish line 100 m past the cones is visible; let the car run wide once and check that
  the run ends, failed, as a wheel reaches the snowbank. With the keyboard, check whether taps are
  enough for a lane change at this speed (the keyboard's range is about half of full lock at
  70 km/h, so a held key turns far more than a lane change needs). Why: the tests drive scripted
  steering through the model; they cannot judge the feel, or whether a keyboard driver can do the
  lane change without spinning.

- **Input sampled independently of the frame rate (#100, R45).** On the reference laptop, in
  Chrome, Firefox and Safari, drive free drive on packed snow with the keyboard, then a gamepad,
  then mouse steering, at the high quality preset and again at the low one (or with Chrome's
  DevTools CPU throttling at 4x to drop the frame rate toward 30 fps). Check that a key press, a
  trigger squeeze and a stick move take effect without a felt delay and feel the same at both
  frame rates; that the keyboard steering still narrows with speed and comes back to centre
  smoothly; that the HUD's request line (the thin mark on each bar) follows the keys and the pad;
  and that after Esc and Resume the car starts from centred steering and released pedals. Why: the
  tests check that the same key presses give the same run at 30 and 144 fps; they cannot judge
  the felt latency (8 ms plus the display), whether a busy main thread on a weak laptop delays key
  events past that latency, or how the 4 ms gamepad timer behaves in each browser.

- **Mouse steering and key bindings (PR #122, R37).** On `/`, open Settings, Controls, tick "Steer
  with the mouse", then drive free drive on packed snow with a real mouse and with a laptop
  trackpad, in Chrome, Firefox and Safari. Check that the centre mark at the bottom of the screen
  is easy to see on the snow and on the road; that the pointer over the mark drives straight; that
  steering feels proportional and reaches full lock near the end marks without having to leave the
  window; that holding a lane at 60 to 80 km/h is possible (mouse steering is linear, with no
  speed-sensitive range, so small hand moves matter at speed); that the pedal keys and Shift work
  alongside it; that an arrow key takes the steering back and a mouse move takes it again; and
  that after Esc and Resume, or switching to another window and back, the car does not swerve
  toward where the pointer was left. Then remap a key or two (including one taken from another
  action), reload, drive with the new keys, and use "Reset to defaults"; with an arrow key moved
  to another action, check that Tab, Enter, Space and the arrows still work every menu. Why: the tests check the
  mapping, the take-over rules and that bindings are stored; they cannot judge how mouse steering
  feels, whether full lock at 90 % of the half width suits a trackpad, or whether the mark is
  visible on every surface and camera.

- **Drill 6, lift-off in a curve (#42, R43).** On `/`, Drills, start "Lift-off in a curve
  (oversteer)", with the keyboard and with a gamepad. Read the brief at the start, keep about
  62 km/h into the curve and brake when the "For this drill only: brake now." cue shows; when the
  rear slides, come off the brake and steer where you want to go. Check that the brief can be read
  before the curve at 62 km/h (it shows over the road as the run starts); that the HUD speed makes
  it easy to keep the speed with the keyboard; that braking
  at the cue makes the rear slide often enough to practise (try a light, a firm and a sudden
  pedal); that the slide can be caught with the keyboard's steering ramp and speed-sensitive
  range as well as with a stick; that the "do not brake" cue comes after the brake cue, readable,
  and not so late that the car has already spun; and that a spin ends the run quickly. Why: the
  tests check with a scripted driver that braking at the cue makes the rear slide across pedal
  levels and that the technique scores higher; they cannot judge whether a person keeps the
  speed, reads the cues in time or can catch the slide with each device.

- **Drill prompts on the road, every drill (#42, R43).** Start drills 2, 5 and 6 and watch the
  line in the upper middle of the view: the drill's brief at the start, then each cue as the car
  reaches its line, one at a time, gone after a few seconds and when the run ends; nothing in free
  drive or over a menu. Check that it is readable on a bright snow scene, does not cover the HUD or
  the road ahead in the chase and bumper cameras, and that the brief is not too long to read while
  the car rolls. Why: the tests check which text shows and when; they cannot judge legibility,
  placement or reading time.

- **Drill 1, feel the grip (#37, R38).** On `/`, open Drills and start "Feel the grip", with the
  keyboard and with a gamepad. Keep about 50 km/h, brake at the painted line beside the cones and
  hold the brake to a stop; after the notice, do the same on the snow lane. Check that the stop
  line and its cones are easy to find at 50 km/h, that the snow lane is clearly the one beside the
  dry strip, that the 1.5 s pause between the parts is long enough to read the notice and see
  where the car stopped, that the snow stop feels clearly longer, and that the end notice shows the dry and snow stopping
  distances side by side. Do one run braking gently (half pedal) on both parts: the snow distance is
  then less than double the dry one (on dry the pedal limits the stop, on snow the grip), so check
  that the notice still reads sensibly. Try R during the pause and
  after the end: the drill starts again on the dry strip. Why: the tests check the distances, the
  scores and that a scripted keyboard driver completes the drill, not whether a driver can see
  where to brake or feels the difference.

- **Drill 4, gentle start on a hill (#40, R41).** On `/`, Drills, start "Gentle start on a hill"
  with a gamepad, then the keyboard. Pull away gently with TCS on, then switch TCS off and floor
  it, then floor it with TCS on. Check that a gentle trigger pulls away without the TCS light;
  that flooring it with TCS off spins the front wheels (sound, rumble, the car wanders and steers
  poorly); that with TCS on the TCS light shows; that the car rolls back if no pedal is pressed
  and that this is clear rather than surprising; and whether a keyboard driver can pull away
  gently at all (Shift caps the pedal at 50 %, above where the wheels spin on this grade; R41
  owner question). Also check that nothing in the drill suggests that flooring it climbs slower:
  in the model a spinning tire on packed snow climbs a little faster (W17, R26). Why: the tests
  script steady pedals; they cannot judge how the spin feels, whether a gamepad's trigger gives
  enough resolution below 30 %, or how a keyboard driver copes.

- **Drill 2, ABS emergency stop (#38, R39).** On `/`, Drills, start "ABS emergency stop" with the
  keyboard, then with a gamepad. Brake hard at the painted line and hold it: the ABS light, the
  pedal pulse (rumble) and the ABS sound should be clear, and steering into the left lane while
  holding the brake should take the car past the cones. Then pump the brake on purpose. Check that
  the braking line comes early enough to react but late enough to feel like an emergency, that the
  run ends soon after the car stops, and that R starts it again at once. Why: the tests script the
  inputs; they cannot judge whether the timing feels like an emergency or whether a keyboard
  driver can hold the brake and steer at once.

- **Training area (#36, R31).** On `/`, open Free drive, choose "Training area" and drive one
  lap with the keyboard and with a gamepad, with the chase and top-down cameras. Check that the
  dry strip, the cones and the painted lines are easy to see; that the 40 m pad reads as a pad
  (the road texture is stretched across it, so the lane markings and wheel tracks look wide); that
  the curves and the hill feel drivable at moderate speed; that a cone you hit disappears and
  comes back after R; and that the loop's seam near the start is smooth. Also drive off the inside
  of the loop on purpose: the ground ends about 60 m from the road, and the middle of the infield
  (about 55 m wide beside the pad) has no ground, so a car that gets there falls until R. Note
  whether a driver reaches it in ordinary practice. Why: the tests check the geometry, the starts
  and that a scripted driver can lap it; they cannot judge what the area looks like, whether a
  driver can find their way, or how often the infield gap is met.

- **Disclaimer, desktop-only notice and clear my data (#32, R35).** In a fresh browser profile,
  open the site: the disclaimer should show first; open each of its three links and check each
  lands on the intended official page (ICBC winter driving, DriveBC, ICBC driving schools) and that
  none is broken or redirected elsewhere. Press "I understand", reload: home shows directly, and
  "About and safety" opens the disclaimer again. On a real phone and on a tablet (iOS and Android)
  the desktop-only notice should show; on a touch-screen laptop it should not. In Settings, clear
  my data after a drive, then check in the browser's developer tools (Application tab) that no
  `winter-driving:` key and no `winter-driving` database remain. Why: the tests emulate a phone in
  Chromium and cannot follow external links or judge real devices.

- **HUD readable during a slide (#33, R33).** On `/`, free drive on packed snow, at 1280x800 and
  at 1920x1080 on a laptop screen: drive at 50 km/h, then steer hard into a bend and lift off or
  brake so the car slides, with ESC on and then off (once a drill allows it). Without pausing,
  read the grip bars (which tires are at their limit), the ABS, TCS and ESC lights, the steering
  wheel angle and the heading-against-travel inset. Each should read at a glance, from the bar
  lengths alone (try it in a greyscale display mode), without the eyes leaving the road for long;
  the lights should not flicker too fast to read during ABS braking. With ABS off (once a drill
  allows it), lock the wheels: their bars should go full and red, not amber. Drive a wheel up a
  snowbank until it lifts: its cell should show dashed and empty, with "off the ground" in its
  tooltip. On a weak laptop at a low frame rate, short ABS or ESC interventions should still light. Lower the graphics quality on
  a weak laptop and check that the low-frame-rate warning appears only when the picture really
  stutters, and goes again. Why: the tests check that the gauges move and what they cost, not
  whether a driver can read them in the middle of a slide.
- **App shell menus with the keyboard and a gamepad (#31, R28).** On `/`: wait for "Ready to
  drive", then go through Free drive, Drills and Settings with the mouse and with Tab, Enter and
  Esc only. In Settings, move each field-of-view slider and switch quality and the speed unit:
  the change should show at once in the drive and be kept after a reload. While driving, press
  Esc, then Restart: the car should be back at the start at once; Resume should drive on without
  a jolt from keys held before the pause. Switch to another tab while driving: the pause menu
  should be showing on return. Why: the Playwright tests check the screens and the timings, not
  how the menus feel or how they read on a small laptop screen.

- **Mountain highway: frame rate on the reference laptop, and how it drives (PR #117, R32).** In
  free drive, choose "Mountain highway" and drive its full length on the reference laptop at the
  medium preset, with the keyboard and with a gamepad. Check that it holds 60 fps, in particular
  at the bridge and the shaded corners (the frame cost was only measured in headless Chromium
  with software rendering, which says nothing about a laptop GPU; #53 owns the performance work).
  `/?scene&scenario=highway&quality=medium` also shows the road and puts the frame cost on the
  page (`data-frame-ms`, `data-fps` on `#app`). Also check: the grades and curves feel like an
  ordinary mountain highway at everyday speeds, the shaded corners read as shade and not as a
  different surface, the rails and the bridge look solid; sliding off the road and into a rail
  each put the car back in its lane a little behind, after a short pause with a line saying why,
  and the pause feels neither too short nor too long; crossing the end puts the car back at the
  start; Esc during that pause, then Resume, drives on from the reset point; a car nosed into a
  snowbank can be steered out (or R). Drive more than 10 minutes without leaving the road (the
  loop is easiest): the drive must go on. Why: the tests check the geometry, the colliders, the
  reset rules and one scripted reset; they cannot judge the frame rate on real hardware or how
  the road and the resets feel.

- **Run score feels fair (#46, R30).** Once the drills and the post-run screen show the score,
  run each drill three ways with the keyboard and with a gamepad: calmly with the correct
  technique, with a panic reaction (brake hard, steer into the skid, saw at the wheel), and
  doing nothing. The calm run should score clearly highest even when it ends off the road; note
  any part of the breakdown that looks unfair. In particular, tap the arrow keys to steer (as many
  keyboard drivers do) and check that smoothness does not drop for ordinary tapping. Why: the
  tests check the ranking on scripted runs; they cannot tell whether the numbers make sense to a
  driver or whether keyboard tapping counts as sawing at the wheel.
- **Handling on snow: understeer at the limit, lift-off, and ESC catching it (PR #102, R27).** In
  the drivable preview (`/`) on packed snow, with the keyboard and a gamepad: take a long bend
  faster and faster with ESC off; the front should wash wide first, progressively. Then, in the
  same bend at a moderate speed, lift off and brake gently, then firmly: with ESC off the tail
  should step out a little and need a small counter-steer; with ESC on it should stay nearly in
  line, and the car should not feel as if the brake pedal was taken away from you. Why: ESC now
  acts on a growing body slip from about 2° and releases the inner rear wheel's brake while you
  brake in a slide; the tests check the angles, not how a slide builds or whether the
  intervention feels natural.
- **ESC light activity in ordinary snow driving (PR #102, R27).** In the drivable preview on
  packed snow with ESC on, drive for a few minutes as a careful driver would: steady bends at
  moderate speed, gentle lane changes, braking in a straight line and in a gentle bend. The ESC
  light should stay off in steady driving and come on only in a real slide or a hard manoeuvre;
  note any flicker in a steady bend or a gentle lane change, and how often it comes on. Why: the
  oversteer dead band is narrower and ESC now watches the body slip's growth, which almost
  doubles ESC activity in the 60 s V11 drive (about 5000 steps, was about 2900); the tests show
  steady cornering never wakes it, but not how often a driver sees the light.

- **Input latency (#25, W16).** In the drivable preview (`/`), with the keyboard and, if available,
  a gamepad, at 60 fps and with the browser throttled to about 30 fps: steer into a bend, flick
  the wheel for a lane change, brake hard, and on packed snow catch a quick oversteer (lift off in
  a bend with ESC off, then counter-steer and release). The car should respond without a lag you
  can feel next to the HUD bars, and the catch should not lead to over-correction. Why: the worker
  now applies each input 8 ms after it was sampled (owner-review R25); delay shows most in a
  quick catch, and only a person can judge it.

- **Physics step cost on the reference laptop (#25).** On the reference laptop, plugged in and on
  battery, run `npx vitest run tests/validation/physicsBudget.test.ts` and read the
  `physics budget:` line. It should stay under 100 µs per step (spec 5). Why: CI prints the figure
  on its own runner, which is faster than a five-year-old laptop.

- **Locked wheels do not steer; slides (#22, once a drill with braking is wired in).** On packed
  snow at 50 km/h with ABS off, brake fully, wait until the wheels lock, then steer hard: the car
  should keep going straight. With ABS on, the same steering should turn it. Then provoke a slide
  in a curve (lift off, or brake in the bend) with ESC off and catch it: the slide should build
  and recover progressively, without a snap. Why: the tire force of a sliding tire now points
  against its slide (W15), which changes how every skid develops; the tests check the numbers, not
  how a slide feels to catch.

- **Electronic stability control (#17).** In the drivable preview (`/`) on packed snow and on the
  dry road, with a keyboard and, if available, a gamepad: corner briskly at a steady speed and
  check that ESC never brakes (no tug, no loss of speed you did not ask for). Then swerve hard left
  and right at 60 to 80 km/h, as for a lane change: the car should come back straight instead of
  spinning, and the braking should feel like the car's, not like a hand on the steering wheel.
  Why: the tests check the sine with dwell and a lift-off run; whether ESC feels like a production
  system and never surprises a driver in normal driving needs a person.

- **Collisions (#19, once a drill or the free drive has objects).** Drive into a stopped car at
  about 50 km/h, graze a guard rail at a shallow angle at 80 km/h, and clip a cone. The car should
  stop at the stopped car and roll back a little, slide along the rail and keep most of its speed,
  and lose almost no speed on the cone; it should never pass through an object or jitter against
  it while resting on it. Why: the tests check the numbers, not whether the response looks
  believable on screen.

- **Drivable preview (#91).** On a laptop in Chrome, Firefox and Safari, open `/`
  (on a build: `npm run build && npm run preview`), press Start on packed snow, then on a dry road.
  Drive a full lap with the keyboard and, if available, a gamepad: the car should accelerate,
  brake, steer and follow the bends without stutter; the HUD bars should move smoothly, with the
  line (requested) leading the bar (smoothed) on the keyboard. Check R returns the car to the start
  at rest with the camera behind it, C cycles chase, top-down and driver, Esc shows the overlay and
  Start begins a fresh run, and switching tabs while driving pauses the car. Why: the Playwright
  test only checks that the speed rises; how it drives and looks needs a person. Also brake hard
  on packed snow from 50 km/h: the ABS light should come on and the car should still steer.

- **Traction control (#16).** In the drivable preview (`/`), start on packed snow and press the
  throttle fully from rest, on the keyboard and on a gamepad: the car should pull away without the
  engine flaring or the front wheels howling, with no surging or shuddering as TCS holds the
  wheels; ease off and press again, and the pull should come back smoothly. Then try a gentle
  throttle from rest: TCS should stay out of it. Why: the tests check the slip and that the cut
  settles without oscillating; whether the pull feels steady, and whether a driver notices the
  intervention, needs a person (no TCS light on the preview HUD yet).

- **Physics worker rate (#20).** On the reference laptop in Chrome, Firefox and Safari, open
  `/?worker&seconds=30` (on a build: `npm run build && npm run preview`) and wait for the result
  line. It should read 990 to 1010 steps per second, with no running-slow report. Repeat with
  another heavy tab open. Why: CI measures the rate on a fast runner only; the 1000 Hz budget
  (spec 5 and 10) must hold on a weak laptop.

- **Keyboard and gamepad feel** (#76, once the HUD and a drill are wired in). On the
  keyboard: tap and hold left and right at low speed and at 100 km/h; the steering should ramp
  smoothly to full lock (low speed) or a quarter of lock (100 km/h) and return to centre without a
  snap; the HUD should show the requested and the actual steering and pedals; Shift should hold the
  pedals at half. Switch to another window while holding a key: the car must not keep steering or
  accelerating, with the keys or the pad. Typing in a text field and browser shortcuts (Ctrl, Cmd,
  Alt) must work as usual; on macOS, pressing Cmd releases the driving keys. With a pad connected
  and left untouched, the keyboard must still drive. With a real Xbox and a PlayStation pad: the
  car should not drift with the stick released (dead zone), small stick and trigger movements
  should give fine control, a slow squeeze of a trigger after using the keyboard should drive the
  car, and a full flick of the stick should turn the wheel visibly but not instantly (720°/s).
  Why: smoothing rates and the curve are calibration values (owner review R4) that only a driver
  can judge.

- **Road and terrain (#29, PR #81).** Open `/?scene`, `/?scene&station=60` and `/?scene&station=150` in
  Chrome, Firefox and Safari on a laptop with integrated graphics. Check the road meets the snow
  along both edges with no gap or flicker, the yellow centre dashes show only in patches on the
  snowy part and clearly on the dry start, the snowbanks read as low ridges beside the road, and the
  road surface does not shimmer badly at a distance. Why: headless tests use software WebGL and
  cannot judge texture filtering or the look on real GPUs.
- **Scene and sedan (#28, PR #77).** Open `/?scene`, then `/?scene&quality=low` and
  `/?scene&quality=high`, on a laptop with integrated graphics in Chrome, Firefox and Safari. Check
  the car sits on the snow with all four tires touching, the front wheels steer and all four turn,
  shadows appear at medium and high only, and the view stays smooth. Why: headless tests use
  software WebGL and cannot judge the look or the frame rate on real GPUs.
- **Cameras and smooth motion (#30).** Open `/?scene` on a laptop and on a 120 Hz or 144 Hz screen
  if one is available, in Chrome, Firefox and Safari. Press C to cycle driver, chase and top-down,
  and [ and ] to change the field of view. Check for each camera: the car and the road edges
  move without stutter or judder; the driver view sits in the left seat, the horizon stays level
  and the hood stays still; the chase view follows without lag that feels sluggish or sway that
  feels queasy; five minutes in the driver and chase views cause no discomfort or motion
  sickness, at the default field of view and at the narrowest and widest. In the driver view at
  1280x800, the red hood fills roughly the bottom 30 % of the screen (eye 1.2 m high, belt line
  0.9 to 0.95 m): check the road ahead stays readable; if not, raise the eye (`DRIVER_EYE_HEIGHT`
  in `src/render/cameras.ts`, R10) or lower the cowl in `src/render/sedan.ts`. Why: tests check
  the interpolation and camera placement, not how the motion feels on real displays.

- **ABS stops (#15, once a drill with braking is wired in).** On snow and on dry asphalt, brake
  fully from 50 and 100 km/h with ABS on, then off, on the keyboard and with a pad. With ABS on,
  check the HUD's ABS light and per-wheel activity flicker while the wheels cycle and stop below
  walking pace, the car keeps turning when you steer during the stop, and any rumble or sound
  pulses rather than buzzing constantly; with ABS off, check the wheels lock and the car barely
  turns. Why: the tests check cycle rates, lock times and stopping distances, not whether the
  pulsing reads as ABS to a driver.

- **Pulling away and gear changes (#13, once the vehicle model and a drill are wired in).** On dry
  asphalt and on snow, pull away gently and at full throttle, on the flat and up the 8 % grade at
  light throttle (spec 11 V10), climb a 7 % grade at a steady pedal, cruise at 50 and 90 km/h,
  then brake to a stop. Check the engine sound or rev display rises smoothly while the clutch takes
  up, the shifts come at sensible moments, the car never shifts back and forth at a steady speed or
  on the climb, and the engine settles at idle when stopped. With ABS off on snow, brake hard
  enough to lock the wheels from 50 and 90 km/h and release: the car steers again at once, there
  is no jolt as the clutch takes up again, and the rev display never passes the limiter. Repeat
  with locks of 2 to 4 s from 90 and 130 km/h: on release with no throttle the revs stay under
  about 3000 rpm (no flare to the limiter, R15). Why: the shift schedule, launch clutch and
  rev-match are calibration values (owner review R12) that only a driver can judge.
- **The assembled car (#14, once the worker and a drill are wired in).** On dry asphalt and on
  snow, with the keyboard and a gamepad: turn in gently at 50 and 90 km/h and hold the turn, then
  push until the car runs wide. Check the car answers the wheel at once and in the right
  direction, leans out of the turn a little, and on snow the front gives up first (the car runs
  wide rather than spinning) when the throttle is held. Stop hard with ABS off and check the small
  rock back at the end is a settle, not a lurch. Park on the 8 % snow grade with the brake held:
  the car must not creep. Why: the model's understeer in the linear range is small (R15) and only
  a driver can say whether the car feels too neutral or too nervous.

- **Stored progress and clear my data (#50, once the menus use it).** In Chrome, Firefox and
  Safari: change a setting, finish a drill, reload, and check the setting, the best score and the
  last replay are still there; press "clear my data", reload, and check all three are gone (DevTools,
  Application or Storage tab: no `winter-driving:` key in Local Storage, no `winter-driving`
  database in IndexedDB). Repeat in a private window: the app must work and keep progress until the
  window closes. With the app open in two tabs, clear the data in one: the other must keep working and show
  the defaults and no best score; a lower score finished in one tab must not replace a higher best
  set in the other.
  Why: the tests use in-memory stand-ins for `localStorage` and IndexedDB, not real browsers.

- **Sound and rumble (#34, R36).** With headphones and with laptop speakers, in Chrome, Firefox
  and Safari: nothing plays on the home screen; pressing Start in free drive starts the engine
  note, which rises with speed and drops on each upshift. On packed snow, brake hard from about
  60 km/h with ABS: the clicks and buzz should be clearly audible and stop when the car stops.
  Take a curve too fast: the tire scrub should rise as the HUD grip bars go amber and red, and
  sound like a squeal on the dry strip of the training area and a hiss on snow. Esc must silence
  everything at once, Resume must bring it back (check Safari especially: resuming from the pause
  menu with the Esc key may stay silent until the next key press, which should bring it back), and Mute and the volume slider in Settings
  must take effect while paused and after a reload. With an Xbox and a PlayStation pad in Chrome
  and Edge: the pad rumbles under ABS braking (strongest on each pedal pulse) and with wheelspin
  when accelerating hard from rest on packed snow (brief while TCS works), stops at once on Esc or
  when the car stops, and never rumbles with "Gamepad rumble" off. Note whether the mix (engine
  under scrub and ABS) and the loudness feel right. Why: the tests check the mappings, that no
  audio starts before a gesture and that settings persist; they cannot hear the sound or feel a
  pad.

- **Drill 3, braking without ABS (PR #124, R40).** From Drills, run drill 3 with the keyboard and
  with a gamepad. With the brake held down, turn the steering: the car should go straight on, and
  the HUD grip meter should show the front tires sliding. Then brake firmly with the gamepad
  trigger short of the lock and steer: the car should turn. With the keyboard, brake without
  locking by pulsing the brake key (two or three short presses a second) and note whether a
  keyboard driver can do it: the pedal reaches full in 0.5 s and the wheels lock past about a third
  of it. The pulses should not cost smoothness points (the drill allows them, R40). Check that the
  run ends with "The run is over. Press R to try again." once the car stops, and that R restarts
  it. Then drive into the cones braking lightly or not at all, and stamp and hold the brake in
  another run: the failed run scores 60 (every failed run is capped, R51), under a completed stamp
  and hold without steering (about 70) but above one with steering (about 55). Why: the tests drive the model with scripted pedals
  and keys; they cannot judge whether threshold braking is learnable on a keyboard or a trigger,
  how the lock feels, or how a driver reads a high score on a failed run.
