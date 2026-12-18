import { devices, expect, test, type Page } from '@playwright/test';
import { SETTINGS_KEY } from './disclaimer';

// The disclaimer, "clear my data" and the desktop-only notice (issue #32; spec 1 and 13).

/** Pages the disclaimer may link to: official sites only (docs/owner-review.md, R35). */
const OFFICIAL_HOSTS = new Set(['www.icbc.com', 'icbc.com', 'www.drivebc.ca']);

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

/** Every request the page makes to another origin than the app's own. */
function collectForeignRequests(page: Page, origin: string): string[] {
  const foreign: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== origin) foreign.push(request.url());
  });
  return foreign;
}

test('first launch shows the disclaimer, a second launch does not, the menu reaches it', async ({
  page,
  baseURL,
}) => {
  const errors = collectErrors(page);
  const foreign = collectForeignRequests(page, new URL(baseURL as string).origin);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const app = page.locator('#app');

  // First launch: the disclaimer, before the home screen.
  await expect(app).toHaveAttribute('data-screen', 'about');
  await expect(page.getByRole('heading', { name: 'About this simulator' })).toBeVisible();
  await expect(page.getByText('It is not driving instruction')).toBeVisible();
  const links = page.locator('.menu-links a');
  await expect(links).toHaveCount(3);
  for (const link of await links.all()) {
    const href = new URL((await link.getAttribute('href')) as string);
    expect(href.protocol).toBe('https:');
    expect(OFFICIAL_HOSTS.has(href.hostname), href.hostname).toBe(true);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  // Esc does not dismiss it on first launch.
  await page.keyboard.press('Escape');
  await expect(app).toHaveAttribute('data-screen', 'about');
  await page.getByRole('button', { name: 'I understand' }).click();
  await expect(app).toHaveAttribute('data-screen', 'home');
  // Stored under the key the other tests seed (./disclaimer.ts).
  const saved = await page.evaluate((key) => localStorage.getItem(key), SETTINGS_KEY);
  expect(JSON.parse(saved ?? '{}')).toMatchObject({ disclaimerAcknowledged: true });

  // Second launch: straight to the home screen.
  await page.reload();
  await expect(app).toHaveAttribute('data-screen', 'home');
  await expect(page.getByRole('heading', { name: 'Winter Driving' })).toBeVisible();

  // The menu still reaches it, with Back instead of I understand; Esc closes it too.
  await page.getByRole('button', { name: 'About and safety' }).click();
  await expect(app).toHaveAttribute('data-screen', 'about');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(app).toHaveAttribute('data-screen', 'home');
  await page.getByRole('button', { name: 'About and safety' }).click();
  await page.keyboard.press('Escape');
  await expect(app).toHaveAttribute('data-screen', 'home');

  await expect(app).toHaveAttribute('data-boot', /^(ready|loading)$/);
  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test('clear my data empties localStorage and IndexedDB', async ({ page }) => {
  const errors = collectErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'about');
  await page.getByRole('button', { name: 'I understand' }).click();

  // Something in both stores: the settings just saved, a best score, a replay, and a key that
  // belongs to another app on the same origin (which must stay).
  await page.evaluate(async () => {
    localStorage.setItem('winter-driving:v1:best-score:abs-stop', '87');
    localStorage.setItem('someone-else', 'keep me');
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('winter-driving', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('last-replays');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('last-replays', 'readwrite');
        tx.objectStore('last-replays').put(new ArrayBuffer(16), 'abs-stop');
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  });
  const stored = async (): Promise<{ keys: string[]; databases: string[] }> =>
    page.evaluate(async () => ({
      keys: Object.keys(localStorage).sort(),
      databases: (await indexedDB.databases()).map((d) => d.name ?? '').sort(),
    }));
  expect(await stored()).toEqual({
    keys: ['someone-else', 'winter-driving:v1:best-score:abs-stop', 'winter-driving:v1:settings'],
    databases: ['winter-driving'],
  });

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Clear my data' }).click();
  // A confirmation first: Cancel keeps everything.
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect((await stored()).keys).toHaveLength(3);
  await page.getByRole('button', { name: 'Clear my data' }).click();
  await page.getByRole('button', { name: 'Yes, clear my data' }).click();
  await expect(page.getByText('Your data was cleared.')).toBeVisible();
  expect(await stored()).toEqual({ keys: ['someone-else'], databases: [] });

  // The next visit starts afresh, with the disclaimer.
  await page.reload();
  await expect(app).toHaveAttribute('data-screen', 'about');
  expect(errors).toEqual([]);
});

test.describe('on a phone', () => {
  const phone = devices['Pixel 7'];
  test.use({
    viewport: phone.viewport,
    userAgent: phone.userAgent,
    deviceScaleFactor: phone.deviceScaleFactor,
    isMobile: phone.isMobile,
    hasTouch: phone.hasTouch,
  });

  test('the desktop-only notice shows instead of the app', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/');
    const app = page.locator('#app');
    await expect(app).toHaveAttribute('data-screen', 'desktopOnly');
    await expect(page.getByRole('heading', { name: 'Desktop only, for now' })).toBeVisible();
    // Nothing boots behind it: no 3D view, no worker.
    await expect(page.locator('canvas')).toHaveCount(0);
    expect(await app.getAttribute('data-boot')).toBeNull();
    // Going on anyway starts the app, with the disclaimer first.
    await page.getByRole('button', { name: 'Continue anyway' }).click();
    await expect(app).toHaveAttribute('data-screen', /^(about|no-webgl)$/);
    expect(errors).toEqual([]);
  });

  test('screenshot of the notice (APP_SCREENSHOT_DIR=path)', async ({ page }) => {
    const dir = process.env.APP_SCREENSHOT_DIR;
    test.skip(!dir, 'set APP_SCREENSHOT_DIR to take it');
    await page.goto('/');
    await expect(page.locator('#app')).toHaveAttribute('data-screen', 'desktopOnly');
    await page.screenshot({ path: `${dir}/desktop-only.png` });
  });
});

test('screenshots of the disclaimer and settings (APP_SCREENSHOT_DIR=path)', async ({ page }) => {
  const dir = process.env.APP_SCREENSHOT_DIR;
  test.skip(!dir, 'set APP_SCREENSHOT_DIR to take them');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'about');
  await page.screenshot({ path: `${dir}/disclaimer.png` });
  await page.getByRole('button', { name: 'I understand' }).click();
  await page.screenshot({ path: `${dir}/home-with-about.png` });
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Clear my data' }).click();
  await page.screenshot({ path: `${dir}/clear-my-data.png`, fullPage: true });
});
