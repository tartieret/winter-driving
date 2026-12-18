import { expect, test } from '@playwright/test';

/**
 * The mountain highway (#44) in the `?scene` development view: it renders without console errors,
 * and the frame cost measurable here is printed for the PR (spec 10: 60 fps at the medium preset
 * on the reference laptop, main-thread work under 12 ms per frame). Headless Chromium draws with
 * software WebGL (SwiftShader) on the CPU, so the frame rate here says nothing about a laptop GPU:
 * that check is the reference-laptop run of #53 (docs/release-qa.md). The main-thread time of the
 * frame callback (scene update and draw calls) is the comparable figure.
 */
test('the mountain highway renders, with its frame cost recorded', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  await page.setViewportSize({ width: 1280, height: 720 });
  const views = [
    { station: 2830, camera: 'chase', name: 'bridge' },
    { station: 3150, camera: 'driver', name: 'shaded-curve' },
  ];
  for (const view of views) {
    await page.goto(
      `/?scene&scenario=highway&quality=medium&camera=${view.camera}&station=${view.station}`,
    );
    const app = page.locator('#app');
    await expect(app).toHaveAttribute('data-scene', /^(ready|no-webgl)$/, { timeout: 30_000 });
    test.skip((await app.getAttribute('data-scene')) === 'no-webgl', 'WebGL unavailable');
    await expect(app).toHaveAttribute('data-scenario', 'mountainHighway');
    // Let the averages fill (120 frames) before reading them.
    await page.waitForTimeout(4000);
    const frameMs = Number(await app.getAttribute('data-frame-ms'));
    const fps = Number(await app.getAttribute('data-fps'));
    process.stdout.write(
      `highway frame cost (${view.name}, medium, 1280x720, headless software WebGL): ` +
        `${frameMs.toFixed(2)} ms main thread per frame, ${fps.toFixed(1)} fps\n`,
    );
    expect(Number.isFinite(frameMs)).toBe(true);
    if (process.env.SCENE_SCREENSHOT_DIR) {
      await page.screenshot({
        path: `${process.env.SCENE_SCREENSHOT_DIR}/highway-${view.name}.png`,
      });
    }
  }
  expect(errors).toEqual([]);
});
