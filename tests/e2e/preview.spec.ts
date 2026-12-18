import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// The drivable preview on the default page (src/app/preview.ts): Start, then hold the throttle and
// check the speed readout rises. This runs the real worker, Rapier, input and rendering together.

/** The Content Security Policy the site is served with (netlify.toml). */
function productionCsp(): string {
  const toml = readFileSync(new URL('../../netlify.toml', import.meta.url), 'utf8');
  const match = /Content-Security-Policy = "([^"]+)"/.exec(toml);
  if (!match?.[1]) throw new Error('no Content-Security-Policy in netlify.toml');
  return match[1];
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

async function speedKmh(page: Page): Promise<number> {
  return Number(await page.locator('[data-testid="speed"]').textContent());
}

async function startAndAccelerate(page: Page, place?: RegExp): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-preview', /^(menu|no-webgl)$/);
  test.skip(
    (await app.getAttribute('data-preview')) === 'no-webgl' && process.env.ALLOW_NO_WEBGL === '1',
    'WebGL unavailable',
  );
  await expect(page.getByRole('heading', { name: 'Winter Driving' })).toBeVisible();
  await expect(page.getByText('Unvalidated preview')).toBeVisible();
  if (place) await page.getByRole('radio', { name: place }).check();
  const start = page.getByRole('button', { name: 'Start' });
  await expect(start).toBeEnabled({ timeout: 20_000 });
  await start.click();
  await expect(app).toHaveAttribute('data-preview', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(2000);
}

test('the default page drives: Start, hold the throttle 2 s, the speed rises', async ({ page }) => {
  test.setTimeout(60_000);
  const errors = collectErrors(page);
  await startAndAccelerate(page);
  await expect.poll(() => speedKmh(page)).toBeGreaterThan(5);
  await page.keyboard.up('ArrowUp');

  // C cycles the camera, R resets to the start at rest, Esc goes back to the start overlay.
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-camera', 'chase');
  await page.keyboard.press('c');
  await expect(app).toHaveAttribute('data-camera', 'topDown');
  await page.keyboard.press('r');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await expect(app).toHaveAttribute('data-preview', 'menu');
  await expect(page.getByRole('button', { name: 'Start' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the training area loads and drives (issue #36)', async ({ page }) => {
  test.setTimeout(60_000);
  const errors = collectErrors(page);
  await startAndAccelerate(page, /Training area/);
  await expect.poll(() => speedKmh(page)).toBeGreaterThan(5);
  await page.keyboard.up('ArrowUp');
  // Esc and Start again reload the area; the test loop still loads after it.
  await page.keyboard.press('Escape');
  await page.getByRole('radio', { name: /Test loop/ }).check();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-preview', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });
  expect(errors).toEqual([]);
});

test('the preview runs under the production Content Security Policy', async ({ page }) => {
  test.setTimeout(60_000);
  const csp = productionCsp();
  // Serve every response with the netlify.toml policy, as the production site does.
  await page.route('**/*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': csp },
    });
  });
  const errors = collectErrors(page);
  await startAndAccelerate(page);
  await expect.poll(() => speedKmh(page)).toBeGreaterThan(5);
  await page.keyboard.up('ArrowUp');
  expect(errors).toEqual([]);
});

test.describe('screenshot', () => {
  test.use({ deviceScaleFactor: 2 });
  test('of the running preview (PREVIEW_SCREENSHOT=path)', async ({ page }) => {
    const path = process.env.PREVIEW_SCREENSHOT;
    test.skip(!path, 'set PREVIEW_SCREENSHOT to take it');
    test.setTimeout(60_000);
    await startAndAccelerate(page);
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path ?? '' });
    await page.keyboard.up('ArrowLeft');
    await page.keyboard.up('ArrowUp');
  });

  test('of the training area (TRAINING_SCREENSHOT=path)', async ({ page }) => {
    const path = process.env.TRAINING_SCREENSHOT;
    test.skip(!path, 'set TRAINING_SCREENSHOT to take it');
    test.setTimeout(60_000);
    await startAndAccelerate(page, /Training area/);
    await page.keyboard.up('ArrowUp');
    await page.keyboard.press('c');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path ?? '' });
  });
});
