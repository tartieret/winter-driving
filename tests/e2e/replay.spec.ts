import { expect, test, type Page } from '@playwright/test';
import { skipDisclaimer } from './disclaimer';
import { startHeldRun } from './hold';

/**
 * The replay viewer (issue #49; spec 8.3; W6).
 *
 * 1. From a drill's post-run screen into the replay of the run and back: the drill is driven with
 *    a scripted keyboard (drill 2, the brake held from the start until the car stops), Replay
 *    opens the viewer on the road with the telemetry strip, the controls work (pause, speed,
 *    camera, scrub) and Esc goes back to the post-run screen.
 * 2. Scrubbing a 90 s replay stays above 30 fps (issue #49, Done when). The drills are shorter
 *    than 90 s, so this uses the `?replay` development view (src/render/devReplay.ts): the same
 *    viewer, strip and 3D view over a synthetic 90 s recording. The frame rate is the page's own
 *    count of animation frames (`data-fps` on the viewer, src/ui/replayViewer.ts), read while the
 *    pointer drags across the strip. See the two tests below for why the WebGL draw is left out
 *    of the 30 fps check headless.
 */

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

test('a drill run replays from the post-run screen and returns to it', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await skipDisclaimer(page);
  await page.goto('/');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', /^(home|no-webgl)$/);
  test.skip((await app.getAttribute('data-screen')) === 'no-webgl', 'WebGL unavailable');
  await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });

  await page.getByRole('button', { name: 'Drills' }).click();
  await page.getByRole('button', { name: 'Start: ABS emergency stop' }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  // Brake from the start and hold it until the run ends (the car stops): held through the ready
  // hold, the brake is on from the first step (owner review R59).
  await page.keyboard.down('ArrowDown');
  await startHeldRun(page);
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 30_000 });
  await page.keyboard.up('ArrowDown');

  const replayButton = page.locator('[data-menu="postRun"]').getByRole('button', {
    name: 'Replay',
  });
  await expect(replayButton).toBeEnabled();
  await replayButton.click();
  await expect(app).toHaveAttribute('data-screen', 'replay');
  const viewer = page.locator('[data-testid="replay-viewer"]');
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveAttribute('data-playing', 'true');
  await expect(viewer).toHaveAttribute('data-camera', 'chase');
  await expect(page.locator('[data-testid="telemetry"]')).toBeVisible();
  // Drill 2's reference input trace (issue #51): its legend entry shows only when the drill has one.
  await expect(
    page.locator('.telemetry-key', { hasText: /^reference \(scripted\)$/ }),
  ).toBeVisible();

  // Slow motion, pause, top-down camera. Slow motion first: with software WebGL the replay can
  // reach its end before a click lands, and a click on the button then would restart it.
  await viewer.getByRole('button', { name: '0.25x' }).click();
  await expect(viewer).toHaveAttribute('data-speed', '0.25');
  if ((await viewer.getAttribute('data-playing')) === 'true') {
    await viewer.getByRole('button', { name: 'Pause' }).click();
  }
  await expect(viewer).toHaveAttribute('data-playing', 'false');
  await viewer.getByRole('button', { name: 'Top-down' }).click();
  await expect(viewer).toHaveAttribute('data-camera', 'topDown');

  // Scrub on the strip: the middle of the plot shows a time inside the run.
  const time = page.locator('[data-testid="replay-time"]');
  const strip = page.locator('[data-testid="telemetry"]');
  const box = await strip.boundingBox();
  if (!box) throw new Error('no telemetry strip');
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
  const [now, total] = ((await time.textContent()) ?? '').match(/[\d.]+/g)?.map(Number) ?? [];
  expect(total).toBeGreaterThan(1);
  expect(now).toBeGreaterThan(0);
  expect(now).toBeLessThan(total ?? 0);

  // Keys: Space plays, the arrows step, Esc goes back.
  await page.keyboard.press('Space');
  await expect(viewer).toHaveAttribute('data-playing', 'true');
  if (process.env.SCENE_SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCENE_SCREENSHOT_DIR}/replay-drill-1280x800.png`,
    });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await viewer.getByRole('button', { name: 'Chase' }).click();
    await page.waitForTimeout(1000);
    await page.screenshot({
      path: `${process.env.SCENE_SCREENSHOT_DIR}/replay-drill-1920x1080.png`,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  await page.keyboard.press('Escape');
  await expect(app).toHaveAttribute('data-screen', 'postRun');
  await expect(viewer).toBeHidden();
  await expect(replayButton).toBeFocused();
  // P opens it again.
  await page.keyboard.press('KeyP');
  await expect(app).toHaveAttribute('data-screen', 'replay');
  await viewer.getByRole('button', { name: 'Back to the results' }).click();
  await expect(app).toHaveAttribute('data-screen', 'postRun');
  expect(errors).toEqual([]);
});

/**
 * Main-thread budget of the replay's part of a frame, ms (mean over 60 frames): an eighth of a
 * 60 Hz frame, so the 3D draw keeps the rest. Measured near 0.2 ms here.
 */
const FRAME_BUDGET_MS = 2;

interface ScrubFigures {
  /** Frames per second while playing, before the scrub. */
  playing: number;
  /** The lowest frames per second read while scrubbing. */
  worst: number;
  /**
   * The highest mean main-thread time of a frame without the WebGL draw (over the page's last 60
   * frames) read while scrubbing, ms: the replay clock, the frame blend, the strip's playhead, the
   * car, camera and cones (the app's `ReplayFramer`).
   */
  frameMs: number;
  /** The longest single such frame since the page opened, ms (printed, not checked). */
  frameMsMax: number;
}

/**
 * Opens the `?replay` view on a synthetic 90 s recording (`render=off`: without the WebGL draw),
 * lets it play, then drags back and forth across the whole strip for about 4 s, reading the
 * page's frame rate as it goes.
 */
async function scrub90s(page: Page, draw: boolean): Promise<ScrubFigures> {
  await page.setViewportSize({ width: 1280, height: 800 });
  // With the draw, the low preset: software WebGL draws the physically based ground of medium
  // and high at a few frames a second, too slow for the drag below; the check is relative.
  await page.goto(`/?replay&seconds=90${draw ? '&quality=low' : '&render=off'}`);
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-replay', /^(ready|no-webgl)$/, { timeout: 20_000 });
  test.skip((await app.getAttribute('data-replay')) === 'no-webgl', 'WebGL unavailable');
  const viewer = page.locator('[data-testid="replay-viewer"]');
  const time = page.locator('[data-testid="replay-time"]');
  await expect(time).toHaveText(/\/ 90\.0 s$/);

  await page.waitForTimeout(1500);
  const playing = Number(await viewer.getAttribute('data-fps'));

  const strip = page.locator('[data-testid="telemetry"]');
  const box = await strip.boundingBox();
  if (!box) throw new Error('no telemetry strip');
  const y = box.y + box.height / 2;
  const left = box.x + 140;
  const right = box.x + box.width - 12;
  await page.mouse.move(left, y);
  await page.mouse.down();
  const samples: number[] = [];
  const costs: number[] = [];
  const times = new Set<string>();
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let i = 0; i <= 30; i++) {
      const share = sweep % 2 === 0 ? i / 30 : 1 - i / 30;
      await page.mouse.move(left + share * (right - left), y);
      await page.waitForTimeout(30);
      if (i % 7 === 0) {
        samples.push(Number(await viewer.getAttribute('data-fps')));
        costs.push(Number(await app.getAttribute('data-frame-ms')));
        times.add((await time.textContent()) ?? '');
      }
    }
  }
  await page.mouse.up();
  // The scrub moved the replay through the run.
  expect(times.size).toBeGreaterThan(4);
  // The figure is a mean over the last 60 frames: skip the first samples, taken before the window
  // held only scrubbing frames.
  const scrubbing = samples.slice(3);
  const worst = Math.min(...scrubbing);
  const frameMs = Math.max(...costs.slice(3));
  const frameMsMax = Number(await app.getAttribute('data-frame-ms-max'));
  process.stdout.write(
    `replay of 90 s, ${draw ? 'with' : 'without'} the WebGL draw: ${playing.toFixed(1)} fps playing, ${worst.toFixed(1)} fps at worst while scrubbing, ${frameMs.toFixed(2)} ms main thread per frame without the draw (mean of 60 frames, highest read; longest frame ${frameMsMax.toFixed(2)} ms)\n`,
  );
  return { playing, worst, frameMs, frameMsMax };
}

/**
 * Issue #49, Done when: scrubbing a 90 s replay stays above 30 fps. Headless Chromium draws WebGL
 * in software (SwiftShader), which holds any 3D view of the app near 10 fps on this runner,
 * replay or not (the `?scene` view of tests/e2e/highway.spec.ts measures the same). So the check
 * runs the whole replay frame without the WebGL draw, which is what the replay adds to a frame;
 * the draw itself is the 3D view's budget (spec 10), checked on real GPUs in docs/release-qa.md.
 *
 * Without the draw, the browser's animation frames run at the display rate whatever a frame costs
 * up to about 16 ms, so the frame rate alone would miss a regression (a strip that redraws every
 * trace each frame). The test therefore also holds the main-thread time of the replay's part of a
 * frame under `FRAME_BUDGET_MS`.
 */
test('scrubbing a 90 s replay stays above 30 fps (without the software WebGL draw)', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const errors = collectErrors(page);
  const figures = await scrub90s(page, false);
  expect(figures.worst).toBeGreaterThan(30);
  expect(figures.frameMs).toBeLessThan(FRAME_BUDGET_MS);
  expect(errors).toEqual([]);
});

/**
 * The same scrub with the WebGL draw (at the low preset, see `scrub90s`): scrubbing must not be
 * slower than playing (the strip draws only its playhead per frame). The absolute rate is printed
 * for the PR, not checked (see above).
 */
test('scrubbing a 90 s replay costs no more than playing it', async ({ page }) => {
  test.setTimeout(60_000);
  const errors = collectErrors(page);
  const figures = await scrub90s(page, true);
  expect(figures.worst).toBeGreaterThan(figures.playing * 0.8);
  if (process.env.SCENE_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SCENE_SCREENSHOT_DIR}/replay-90s-1280x800.png` });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: `${process.env.SCENE_SCREENSHOT_DIR}/replay-90s-1920x1080.png` });
  }
  expect(errors).toEqual([]);
});

/** A held arrow key keeps stepping the replay (key repeat), 1 s per step. */
test('a held arrow key steps the replay repeatedly', async ({ page }) => {
  test.setTimeout(60_000);
  const errors = collectErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?replay&seconds=90&render=off');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-replay', /^(ready|no-webgl)$/, { timeout: 20_000 });
  test.skip((await app.getAttribute('data-replay')) === 'no-webgl', 'WebGL unavailable');
  const viewer = page.locator('[data-testid="replay-viewer"]');
  const time = page.locator('[data-testid="replay-time"]');
  const now = async (): Promise<number> =>
    Number(((await time.textContent()) ?? '').match(/[\d.]+/)?.[0] ?? Number.NaN);
  await expect(viewer.getByRole('button', { name: 'Back to the results' })).toBeHidden();
  // Pause, then step with held arrows from where it stopped.
  await page.keyboard.press('Space');
  await expect(viewer).toHaveAttribute('data-playing', 'false');
  const before = await now();
  // One press and four repeats of the right arrow, as a held key sends them.
  for (let i = 0; i < 5; i++) await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await expect.poll(now).toBeCloseTo(before + 5, 0);
  for (let i = 0; i < 3; i++) await page.keyboard.down('ArrowLeft');
  await page.keyboard.up('ArrowLeft');
  await expect.poll(now).toBeCloseTo(before + 2, 0);
  // A held Space toggles once, not on every repeat.
  for (let i = 0; i < 4; i++) await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await expect(viewer).toHaveAttribute('data-playing', 'true');
  expect(errors).toEqual([]);
});
