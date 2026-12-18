import { expect, test } from '@playwright/test';
import { skipDisclaimer } from './disclaimer';

/**
 * Drill 1, feel the grip (issue #37), end to end in the app with a scripted keyboard input: the
 * drill starts on the dry strip at 50 km/h, the driver brakes at the line and holds the brake to
 * a stop; the drill moves on to the same stop on packed snow; the driver brakes again; the drill
 * ends with both stopping distances side by side in the end notice, and a score
 * (src/coach/drillResult.ts) that the app exposes as `data-drill-score` until the post-run screen
 * (#48) shows it.
 */
test('drill 1 runs both stops end to end and ends with a score', async ({ page }) => {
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

  await page.getByRole('button', { name: 'Drills' }).click();
  await page.getByRole('button', { name: 'Start: Feel the grip' }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(app).toHaveAttribute('data-drill-part', 'dry');
  const speed = page.locator('[data-testid="speed"]');

  // Each part: about 4 s to the line at 50 km/h, then the brake held until the car has stopped.
  for (const part of ['dry', 'snow']) {
    await expect(app).toHaveAttribute('data-drill-part', part, { timeout: 15_000 });
    await expect(speed).not.toHaveText('0', { timeout: 10_000 });
    await page.waitForTimeout(3500);
    await page.keyboard.down('ArrowDown');
    await expect(speed).toHaveText('0', { timeout: 15_000 });
    // Held through the 1 s the drill waits for a stop, then released.
    await page.waitForTimeout(1500);
    await page.keyboard.up('ArrowDown');
  }

  await expect(app).toHaveAttribute('data-screen', 'ended', { timeout: 15_000 });
  await expect(app).toHaveAttribute('data-drill-outcome', 'completed', { timeout: 10_000 });
  // Both stopping distances side by side in the end notice (issue #37), the snow one longer.
  const notice = page.locator('.drive-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('The run is over. Press R to try again.');
  const text = (await notice.textContent()) ?? '';
  const match = /Stopping distance: dry (\d+) m, packed snow (\d+) m\./.exec(text);
  expect(match, text).not.toBeNull();
  const [dry, snow] = [Number(match?.[1]), Number(match?.[2])];
  process.stdout.write(`drill 1 in the app: dry ${dry} m, packed snow ${snow} m\n`);
  expect(dry).toBeGreaterThan(0);
  expect(snow).toBeGreaterThan(dry);
  const score = Number(await app.getAttribute('data-drill-score'));
  process.stdout.write(`drill 1 in the app, scripted keyboard: score ${score}\n`);
  expect(score).toBeGreaterThan(50);
  expect(score).toBeLessThanOrEqual(100);
  if (process.env.SCENE_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SCENE_SCREENSHOT_DIR}/drill-1-ended.png` });
  }
  expect(errors).toEqual([]);
});
