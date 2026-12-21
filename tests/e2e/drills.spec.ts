import { expect, test } from '@playwright/test';
import { skipDisclaimer } from './disclaimer';
import { startHeldRun } from './hold';

/**
 * Drill 1, feel the grip (issue #37), end to end in the app with a scripted keyboard input: the
 * drill starts on the dry strip at 50 km/h once the driver presses Space (the ready hold, R59), the driver brakes at the line and holds the brake to
 * a stop; the drill moves on to the same stop on packed snow; the driver brakes again; the drill
 * ends on the post-run screen (#48) with both stopping distances side by side, and a score
 * (src/coach/drillResult.ts), also exposed as `data-drill-score`.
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
  // Each part waits at its start for the start key (the ready hold, owner review R59).
  const view = page.locator('.scene-view');
  for (const part of ['dry', 'snow']) {
    await expect(app).toHaveAttribute('data-drill-part', part, { timeout: 15_000 });
    // The dry part has no stop mark; the snow part shows the dry stop across its lane (#167).
    if (part === 'dry') await expect(view).not.toHaveAttribute('data-stop-marks', /.*/);
    else await expect(view).toHaveAttribute('data-stop-marks', 'dry');
    await startHeldRun(page);
    await expect(speed).not.toHaveText('0', { timeout: 10_000 });
    await page.waitForTimeout(3500);
    await page.keyboard.down('ArrowDown');
    await expect(speed).toHaveText('0', { timeout: 15_000 });
    // Held through the 1 s the drill waits for a stop, then released.
    await page.waitForTimeout(1500);
    await page.keyboard.up('ArrowDown');
  }

  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 15_000 });
  await expect(app).toHaveAttribute('data-drill-outcome', 'completed', { timeout: 10_000 });
  // Both stops side by side on the post-run screen (issues #37, #48), the snow one longer, with
  // the speed at braking.
  const stops = page.locator('[data-menu="postRun"] table.post-run-stops');
  await expect(stops).toBeVisible();
  await expect(stops.locator('thead th')).toHaveText(['', 'dry', 'packed snow']);
  // The two stops compared at the top, as bars, with the same distances (issue #167).
  const compare = page.getByTestId('post-run-compare');
  await expect(compare).toBeVisible();
  // Each bar names the speed at braking; the headline compares at the same speed when the two
  // speeds differ by more than 2 km/h, and gives the raw ratio otherwise (owner-review R60).
  await expect(
    compare.getByRole('img', { name: /^Dry road: \d+ m, braking from \d+ km\/h$/ }),
  ).toBeVisible();
  await expect(
    compare.getByRole('img', { name: /^Packed snow: \d+ m, braking from \d+ km\/h$/ }),
  ).toBeVisible();
  await expect(compare.locator('.post-run-compare-speed')).toHaveText([
    /^from \d+ km\/h$/,
    /^from \d+ km\/h$/,
  ]);
  await expect(compare).toContainText(
    /On packed snow the car needed \d+\.\d times the distance|At the same speed, the car would need about \d+\.\d times the distance on packed snow/,
  );
  await expect(compare).toContainText('The sign on the road counted from the stop line');
  await expect(compare).toContainText('dry road 12 m, packed snow 33 m');
  const distanceCells = stops.getByRole('row', { name: /^Stopping distance/ }).locator('td');
  const [dry, snow] = (await distanceCells.allTextContents()).map((t) =>
    Number(/(\d+) m/.exec(t)?.[1]),
  );
  process.stdout.write(`drill 1 in the app: dry ${dry} m, packed snow ${snow} m\n`);
  await expect(compare.locator('.post-run-compare-value')).toHaveText([`${dry} m`, `${snow} m`]);
  expect(dry).toBeGreaterThan(0);
  expect(snow).toBeGreaterThan(dry ?? Infinity);
  await expect(stops.getByRole('row', { name: /^Speed at braking/ }).locator('td')).toHaveText([
    /km\/h$/,
    /km\/h$/,
  ]);
  const score = Number(await app.getAttribute('data-drill-score'));
  process.stdout.write(`drill 1 in the app, scripted keyboard: score ${score}\n`);
  expect(score).toBeGreaterThan(50);
  expect(score).toBeLessThanOrEqual(100);
  if (process.env.SCENE_SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCENE_SCREENSHOT_DIR}/drill-1-post-run-1280x800.png`,
    });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.screenshot({
      path: `${process.env.SCENE_SCREENSHOT_DIR}/drill-1-post-run-1920x1080.png`,
    });
  }
  expect(errors).toEqual([]);
});
