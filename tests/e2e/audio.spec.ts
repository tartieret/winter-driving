import { expect, test, type Page } from '@playwright/test';
import { SETTINGS_KEY, skipDisclaimer } from './disclaimer';

// Sound and rumble (issue #34, src/feedback/): no audio before a user gesture, sound suspended in
// the menus, settings kept, and nothing fetched from another origin. Rumble needs a real gamepad:
// it is in docs/release-qa.md.

declare global {
  interface Window {
    /** The audio contexts the page created, recorded by the init script below. */
    __audioContexts?: AudioContext[];
  }
}

/** Records every `AudioContext` the page creates, before any app code runs. */
async function recordAudioContexts(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const contexts: AudioContext[] = [];
    window.__audioContexts = contexts;
    const Native = window.AudioContext;
    window.AudioContext = class extends Native {
      constructor(options?: AudioContextOptions) {
        super(options);
        contexts.push(this);
      }
    };
  });
}

const contextStates = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window.__audioContexts ?? []).map((c) => c.state));

/** Every request the page makes that is not to its own origin (data: and blob: are local). */
function collectForeignRequests(page: Page, baseURL: string): string[] {
  const origin = new URL(baseURL).origin;
  const foreign: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol === 'data:' || url.protocol === 'blob:') return;
    if (url.origin !== origin) foreign.push(request.url());
  });
  return foreign;
}

async function openHome(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await skipDisclaimer(page);
  await page.goto('/');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', /^(home|no-webgl)$/);
  test.skip((await app.getAttribute('data-screen')) === 'no-webgl', 'WebGL unavailable');
  await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });
}

test('no audio before a gesture; sound runs while driving and is suspended when paused', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const foreign = collectForeignRequests(page, baseURL as string);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await recordAudioContexts(page);
  await openHome(page);

  // Booted, the worker ready, the menus shown: still no audio context.
  expect(await contextStates(page)).toEqual([]);
  await page.getByRole('button', { name: 'Free drive' }).click();
  expect(await contextStates(page)).toEqual([]);

  // Start (a click) creates the one audio context, and it runs while driving.
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'driving');
  await expect.poll(() => contextStates(page)).toEqual(['running']);
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(1500);
  await page.keyboard.up('ArrowUp');

  // Paused: silent, the context suspended. Resumed: running again, still one context.
  await page.keyboard.press('Escape');
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'pause');
  await expect.poll(() => contextStates(page)).toEqual(['suspended']);
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect.poll(() => contextStates(page)).toEqual(['running']);

  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test('mute, volume and rumble are kept across visits', async ({ page }) => {
  await openHome(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const mute = page.getByRole('checkbox', { name: 'Mute sound' });
  const rumble = page.getByRole('checkbox', { name: 'Gamepad rumble' });
  const volume = page.locator('input[name="audio-volume"]');
  await expect(mute).not.toBeChecked();
  await expect(rumble).toBeChecked();
  await expect(volume).toHaveValue('80');

  await mute.check();
  await rumble.uncheck();
  await volume.fill('35');
  await expect(page.getByText('Volume: 35%')).toBeVisible();

  const stored = await page.evaluate((key) => window.localStorage.getItem(key), SETTINGS_KEY);
  expect(JSON.parse(stored ?? '{}')).toMatchObject({
    audioMuted: true,
    rumble: false,
    audioVolume: 0.35,
  });

  await page.reload();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'home');
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(mute).toBeChecked();
  await expect(rumble).not.toBeChecked();
  await expect(volume).toHaveValue('35');
});
