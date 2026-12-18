import { expect, test } from '@playwright/test';
import { skipDisclaimer } from './disclaimer';

/**
 * The frame-cost readout of the app's driving view (`/?perf`, src/app/session.ts; spec 10, issue
 * #53): free drive on the mountain highway at the medium preset (the default), driving with the
 * real physics worker, HUD and input. The figures are printed for the PR and docs/reports/mvp.md.
 * Headless Chromium draws with software WebGL (SwiftShader) on the CPU, so the frame rate here says
 * nothing about a laptop GPU; the main-thread time of the frame callback is the comparable figure,
 * and the reference-laptop run of docs/release-qa.md is the real check.
 */
test('the ?perf readout measures the frame cost while driving the mountain highway', async ({
  page,
}) => {
  test.setTimeout(90_000 + 1000 * Number(process.env.PERF_DRIVE_S ?? 0));
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  await page.setViewportSize({ width: 1280, height: 720 });
  await skipDisclaimer(page);
  await page.goto('/?perf');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', /^(home|no-webgl)$/);
  test.skip((await app.getAttribute('data-screen')) === 'no-webgl', 'WebGL unavailable');
  await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Free drive' }).click();
  await page.getByLabel('Mountain highway').check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 20_000 });

  const view = page.locator('.scene-view');
  // PERF_DRIVE_S lengthens the drive for a steadier figure (the window is 120 frames).
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(1000 * Number(process.env.PERF_DRIVE_S ?? 8));
  const frameMs = Number(await view.getAttribute('data-frame-ms'));
  const p95Ms = Number(await view.getAttribute('data-frame-p95-ms'));
  const renderMs = Number(await view.getAttribute('data-render-ms'));
  const calls = await view.getAttribute('data-draw-calls');
  const triangles = await view.getAttribute('data-triangles');
  const fps = Number(await view.getAttribute('data-fps'));
  await page.keyboard.up('ArrowUp');
  process.stdout.write(
    `app frame cost (free drive, mountain highway, medium, 1280x720, headless software WebGL): ` +
      `${frameMs.toFixed(2)} ms main thread per frame (95th percentile ${p95Ms.toFixed(2)} ms, ` +
      `render call ${renderMs.toFixed(2)} ms), ${fps.toFixed(1)} fps, ` +
      `${calls} draw calls, ${triangles} triangles\n`,
  );
  expect(Number.isFinite(frameMs) && frameMs > 0).toBe(true);
  expect(Number.isFinite(fps) && fps > 0).toBe(true);
  await expect(page.locator('.perf-readout')).toContainText('ms main thread per frame');
  expect(errors).toEqual([]);
});
