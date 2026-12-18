import { expect, test } from '@playwright/test';
import { skipDisclaimer } from './disclaimer';

test('the page loads without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  await skipDisclaimer(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Winter Driving' })).toBeVisible();
  await expect(page.locator('#app')).toHaveAttribute('data-ready', 'true');
  expect(errors).toEqual([]);
});

test('the ?scene view renders the car on snow without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?scene');
  const app = page.locator('#app');
  // 'ready' after the first frame is drawn; 'no-webgl' with a visible message otherwise. The
  // Playwright config starts Chromium with software WebGL, so 'no-webgl' fails the test unless
  // ALLOW_NO_WEBGL=1 is set (a machine where even software WebGL is unavailable).
  await expect(app).toHaveAttribute('data-scene', /^(ready|no-webgl)$/);
  if ((await app.getAttribute('data-scene')) === 'no-webgl') {
    await expect(page.getByText('could not start WebGL')).toBeVisible();
    expect(
      process.env.ALLOW_NO_WEBGL,
      'WebGL is unavailable, so the scene did not render. Set ALLOW_NO_WEBGL=1 to accept the fallback message.',
    ).toBe('1');
  } else {
    await expect(page.locator('.scene-view canvas')).toBeVisible();
  }
  if (process.env.SCENE_SCREENSHOT) {
    await page.waitForTimeout(500);
    await page.screenshot({ path: process.env.SCENE_SCREENSHOT });
  }
  expect(errors).toEqual([]);
});

test('the ?scene view cycles the driver, chase and top-down cameras with C', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?scene');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-scene', /^(ready|no-webgl)$/);
  test.skip(
    (await app.getAttribute('data-scene')) === 'no-webgl',
    'WebGL unavailable: covered by the scene test',
  );
  for (const camera of ['driver', 'chase', 'topDown']) {
    await expect(app).toHaveAttribute('data-camera', camera);
    if (process.env.SCENE_SCREENSHOT_DIR) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${process.env.SCENE_SCREENSHOT_DIR}/camera-${camera}.png` });
    }
    await page.keyboard.press('c');
  }
  await expect(app).toHaveAttribute('data-camera', 'driver');
  await page.keyboard.press(']');
  await expect(page.locator('.scene-label')).toContainText('field of view 65°');
  expect(errors).toEqual([]);
});
