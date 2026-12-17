import { expect, test } from '@playwright/test';

test('the page loads without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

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
  // 'ready' after the first frame is drawn; 'no-webgl' with a visible message otherwise.
  await expect(app).toHaveAttribute('data-scene', /^(ready|no-webgl)$/);
  if ((await app.getAttribute('data-scene')) === 'no-webgl') {
    await expect(page.getByText('could not start WebGL')).toBeVisible();
  } else {
    await expect(page.locator('.scene-view canvas')).toBeVisible();
  }
  if (process.env.SCENE_SCREENSHOT) {
    await page.waitForTimeout(500);
    await page.screenshot({ path: process.env.SCENE_SCREENSHOT });
  }
  expect(errors).toEqual([]);
});
