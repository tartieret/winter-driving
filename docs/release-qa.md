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
