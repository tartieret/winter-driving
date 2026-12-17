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

- **Scene and sedan (#28, PR #77).** Open `/?scene`, then `/?scene&quality=low` and
  `/?scene&quality=high`, on a laptop with integrated graphics in Chrome, Firefox and Safari. Check
  the car sits on the snow with all four tires touching, the front wheels steer and all four turn,
  shadows appear at medium and high only, and the view stays smooth. Why: headless tests use
  software WebGL and cannot judge the look or the frame rate on real GPUs.
- **Cameras and smooth motion (#30).** Open `/?scene` on a laptop and on a 120 Hz or 144 Hz screen
  if one is available, in Chrome, Firefox and Safari. Press C to cycle driver, chase and top-down,
  and [ and ] to change the field of view. Check for each camera: the car and the marker posts
  move without stutter or judder; the driver view sits in the left seat, the horizon stays level
  and the hood stays still; the chase view follows without lag that feels sluggish or sway that
  feels queasy; five minutes in the driver and chase views cause no discomfort or motion
  sickness, at the default field of view and at the narrowest and widest. In the driver view at
  1280x800, the red hood fills roughly the bottom 30 % of the screen (eye 1.2 m high, belt line
  0.9 to 0.95 m): check the road ahead stays readable; if not, raise the eye (`DRIVER_EYE_HEIGHT`
  in `src/render/cameras.ts`, R10) or lower the cowl in `src/render/sedan.ts`. Why: tests check
  the interpolation and camera placement, not how the motion feels on real displays.
