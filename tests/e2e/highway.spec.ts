import { expect, test } from '@playwright/test';
import { skipDisclaimer } from './disclaimer';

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
    const p95Ms = Number(await app.getAttribute('data-frame-p95-ms'));
    const renderMs = Number(await app.getAttribute('data-render-ms'));
    const calls = await app.getAttribute('data-draw-calls');
    const triangles = await app.getAttribute('data-triangles');
    const fps = Number(await app.getAttribute('data-fps'));
    process.stdout.write(
      `highway frame cost (${view.name}, medium, 1280x720, headless software WebGL): ` +
        `${frameMs.toFixed(2)} ms main thread per frame (95th percentile ${p95Ms.toFixed(2)} ms, ` +
        `render call ${renderMs.toFixed(2)} ms), ${fps.toFixed(1)} fps, ` +
        `${calls} draw calls, ${triangles} triangles\n`,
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

/**
 * Free drive on the mountain highway in the app (src/app/app.ts): the road is offered, the car
 * drives, and leaving the road puts it back on the road at rest a little behind (a safe reset,
 * src/scenarios/safeReset.ts), after which it drives on.
 */
test('free drive on the mountain highway: leaving the road resets the car to a safe point', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await skipDisclaimer(page);
  await page.goto('/');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', /^(home|no-webgl)$/);
  test.skip((await app.getAttribute('data-screen')) === 'no-webgl', 'WebGL unavailable');
  await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Free drive' }).click();
  await page.getByLabel('Mountain highway').check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  const speed = page.locator('[data-testid="speed"]');
  await expect(speed).toHaveText('0', { timeout: 20_000 });
  expect(await app.getAttribute('data-resets')).toBeNull();

  // The notice shows for 1.5 s (RESET_DELAY_MS); with the software renderer's long frames the test
  // may look only after it is gone, so the page records what it showed.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { noticesSeen: string[] }).noticesSeen = seen;
    new MutationObserver(() => {
      const notice = document.querySelector<HTMLElement>('.drive-notice');
      if (notice && !notice.hidden && notice.textContent) seen.push(notice.textContent);
    }).observe(document.body, {
      subtree: true,
      attributes: true,
      childList: true,
      characterData: true,
    });
  });

  // Pull away, then steer hard left for a moment: across the other lane and off the road.
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(5000);
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(1200);
  await page.keyboard.up('ArrowLeft');
  await expect(app).toHaveAttribute('data-resets', '1', { timeout: 30_000 });
  await page.keyboard.up('ArrowUp');
  expect(['leftRoad', 'collision']).toContain(await app.getAttribute('data-reset-reason'));
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { noticesSeen: string[] }).noticesSeen.join(' ')),
    )
    .toContain('The car goes back in its lane, a little behind.');

  // Back on the road at rest, still driving (not the end-of-run screen), and it drives on.
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(page.getByText('The car goes back in its lane, a little behind.')).toBeHidden({
    timeout: 5000,
  });
  await expect(speed).toHaveText('0', { timeout: 5000 });
  await page.keyboard.down('ArrowUp');
  await expect
    .poll(async () => Number(await speed.textContent()), { timeout: 10_000 })
    .toBeGreaterThan(5);
  await page.keyboard.up('ArrowUp');
  expect(await app.getAttribute('data-resets')).toBe('1');
  expect(errors).toEqual([]);
});
