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

test('the page shows a loading screen until the app takes over (issue #167)', async ({ page }) => {
  await skipDisclaimer(page);
  // Hold the scripts back, so the page shows what index.html and the stylesheet alone draw.
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/*.{js,ts}', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/', { waitUntil: 'commit' });
  const loading = page.locator('[data-boot-screen]');
  await expect(loading.getByRole('heading', { name: 'Winter Driving' })).toBeVisible();
  await expect(loading.getByRole('status')).toHaveText('Loading...');
  await expect(page.getByText('Under construction')).toHaveCount(0);
  // The title sits where the home screen's does, so nothing jumps when the app takes over.
  const before = await loading.getByRole('heading').boundingBox();
  release();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', /^(home|no-webgl)$/);
  await expect(loading).toHaveCount(0);
  const home = page.locator('[data-menu="home"]').getByRole('heading', { name: 'Winter Driving' });
  const after = await home.boundingBox();
  expect(before).not.toBeNull();
  expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(2);
  expect(Math.abs((after?.x ?? 0) - (before?.x ?? 0))).toBeLessThan(2);
});

test('when the app fails to download, the loading line says so (issue #167)', async ({ page }) => {
  await skipDisclaimer(page);
  // The entry script loads; the app's own chunk (dist/assets/app-*.js) does not, as when offline.
  await page.route(/\/assets\/app-[^/]*\.js$/, (route) => route.abort());
  await page.goto('/');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-load-failed', 'true');
  const status = page.locator('[data-boot-screen]').getByRole('status');
  await expect(status).toHaveText(
    'Winter Driving could not load. Check your connection, then reload the page.',
  );
  await expect(page.locator('[data-boot-screen] progress')).toHaveCount(0);
});

test('without JavaScript, the page says it needs JavaScript and WebGL (issue #167)', async ({
  request,
}) => {
  // Chromium's script switch in Playwright does not render <noscript>, so the page's HTML is read.
  const html = await (await request.get('/')).text();
  const noscript = [...html.matchAll(/<noscript>([\s\S]*?)<\/noscript>/g)].map((m) => m[1] ?? '');
  // One hides the loading line, the other says why nothing loads.
  expect(noscript.some((n) => /\.menu-boot\.boot-loading\s*\{\s*display:\s*none/.test(n))).toBe(
    true,
  );
  expect(noscript.some((n) => /needs JavaScript and WebGL/.test(n))).toBe(true);
});
