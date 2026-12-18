import { expect, test, type Page } from '@playwright/test';
import { skipDisclaimer } from './disclaimer';

// The HUD while driving (src/ui/hud.ts, issue #33): the gauges move with the car, and the HUD's own
// script time stays under 1 ms per frame (docs/spec.md, section 10; the HUD measures itself and
// writes the mean and worst of each 60 frames on its root).

/** Budget for the HUD's script time per frame, ms (issue #33). */
const HUD_BUDGET_MS = 1;

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

/** Home, then free drive on packed snow (the first surface), Start; waits for the car at rest. */
async function startFreeDrive(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await skipDisclaimer(page);
  await page.goto('/');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', /^(home|no-webgl)$/);
  test.skip(
    (await app.getAttribute('data-screen')) === 'no-webgl' && process.env.ALLOW_NO_WEBGL === '1',
    'WebGL unavailable',
  );
  await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Free drive' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });
}

/** Heights of the four grip bars, percent of their track (FL, FR, RL, RR). */
async function gripHeights(page: Page): Promise<number[]> {
  return page
    .locator('.hud-grip-fill')
    .evaluateAll((fills) => fills.map((f) => parseFloat((f as HTMLElement).style.height) || 0));
}

test('the HUD follows the car and costs under 1 ms per frame', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await startFreeDrive(page, 1280, 800);
  const hud = page.locator('.hud');
  await expect(hud).toBeVisible();
  await expect(page.locator('.hud-grip-fill')).toHaveCount(4);
  await expect(page.locator('.hud-light')).toHaveCount(3);
  // At rest on the road every wheel is on the ground: no grip cell reads as off the ground.
  await expect(page.locator('.hud-grip-cell.airborne')).toHaveCount(0);
  await expect(page.locator('.hud-wheel-text')).toHaveText('Wheel centred');
  await expect(page.locator('[data-testid="running-slow"]')).toBeHidden();

  // Accelerate: the throttle bar fills, the driven front tires use grip.
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(2500);
  const throttleWidth = await page
    .locator('.hud-track-pedal .hud-bar')
    .first()
    .evaluate((n) => parseFloat((n as HTMLElement).style.width) || 0);
  expect(throttleWidth).toBeGreaterThan(50);
  await expect.poll(async () => Math.max(...(await gripHeights(page)))).toBeGreaterThan(5);

  // Steer left: the wheel turns left, the travel arrow shows.
  await page.keyboard.down('ArrowLeft');
  await expect(page.locator('.hud-wheel-text')).toHaveText(/left/);
  await expect(page.locator('.hud-travel-arrow.shown')).toHaveCount(1);
  await page.waitForTimeout(1500);
  await page.keyboard.up('ArrowLeft');
  await page.keyboard.up('ArrowUp');

  // The HUD's own script time per frame (mean of the last 60 frames).
  const costMs = Number(await hud.getAttribute('data-cost-ms'));
  const costMaxMs = Number(await hud.getAttribute('data-cost-max-ms'));
  console.log(`HUD cost per frame: mean ${costMs} ms, worst ${costMaxMs} ms (over 60 frames)`);
  expect(Number.isFinite(costMs)).toBe(true);
  expect(costMs).toBeLessThan(HUD_BUDGET_MS);
  expect(errors).toEqual([]);
});

test.describe('HUD screenshots', () => {
  test('during a slide on packed snow (HUD_SCREENSHOT_DIR=path)', async ({ page }) => {
    const dir = process.env.HUD_SCREENSHOT_DIR;
    test.skip(!dir, 'set HUD_SCREENSHOT_DIR to take them');
    test.setTimeout(120_000);
    for (const [width, height] of [
      [1280, 800],
      [1920, 1080],
    ] as const) {
      await startFreeDrive(page, width, height);
      await page.keyboard.down('ArrowUp');
      await page.waitForTimeout(4000);
      await page.keyboard.down('ArrowLeft');
      await page.waitForTimeout(900);
      await page.screenshot({ path: `${dir}/hud-${width}x${height}-turn.png` });
      await page.keyboard.up('ArrowUp');
      await page.keyboard.down('ArrowDown');
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${dir}/hud-${width}x${height}-brake.png` });
      await page.keyboard.up('ArrowDown');
      await page.keyboard.up('ArrowLeft');
    }
  });
});
