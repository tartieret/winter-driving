import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { skipDisclaimer } from './disclaimer';
import { startHeldRun } from './hold';

// The app shell on the default page (src/app/app.ts): home, free drive, pause, restart, drills and
// settings. This runs the real worker, Rapier, input and rendering together.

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

/**
 * The longest time without a drawn frame allowed in the first 1.5 s after a run starts, ms, on
 * the software renderer of the tests, in the `FRAME_GAP_VIEWPORT` (a frame there takes up to about
 * 200 ms at medium; compiling the scene's shaders at the start took 630 to 810 ms).
 */
const START_MAX_GAP_MS = 400;

/**
 * Viewport of the start-gap checks. The software renderer's cost grows with the pixels drawn: at
 * 1280x800 a steady frame with the physically based ground takes about 420 ms, as long as the
 * stall the check looks for, while compiling shaders costs the same at any size.
 */
const FRAME_GAP_VIEWPORT = { width: 640, height: 400 };

async function speed(page: Page): Promise<number> {
  return Number(await page.locator('[data-testid="speed"]').textContent());
}

/**
 * Arms the brake for the next run, in the page: the HUD speed is integrated every 10 ms over the
 * page's own clock while the driving screen shows and the run goes (not in the ready hold), and once the car has covered `metres` (or a
 * drill cue shows, if that comes first) the page presses the brake key itself, at once. Call it
 * before starting the run. The press happens where the distance is measured, so no Playwright
 * round trip or polling interval delays it. With software WebGL on a loaded runner the main thread
 * can be busy for a second or more as a run's first frames draw, with the car already moving in
 * the worker: a press timed from the test then came late enough for the car to reach drill 2's
 * cones. The press now comes at the first moment the page can run any script past `metres`.
 */
async function armBrakeAtDistance(page: Page, metres: number): Promise<void> {
  await page.evaluate((target) => {
    const w = window as unknown as { travelled: number; peakKmh: number; brakedAt?: number };
    w.travelled = 0;
    w.peakKmh = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const host = document.getElementById('app');
      // Not while the drill waits at its start (the ready hold): the car is not moving yet.
      if (host?.dataset['screen'] === 'driving' && host.dataset['hold'] === undefined) {
        const kmh = Number(document.querySelector('[data-testid="speed"]')?.textContent ?? 0);
        w.travelled += ((kmh / 3.6) * (now - last)) / 1000;
        w.peakKmh = Math.max(w.peakKmh, kmh);
        const prompt = document.querySelector<HTMLElement>('[data-testid="drill-prompt"]');
        if (w.travelled >= target || prompt?.dataset['kind'] === 'cue') {
          w.brakedAt = w.travelled;
          clearInterval(timer);
          window.dispatchEvent(
            new KeyboardEvent('keydown', { code: 'ArrowDown', key: 'ArrowDown' }),
          );
        }
      }
      last = now;
    }, 10);
  }, metres);
}

/**
 * Waits for the brake `armBrakeAtDistance` pressed, then holds the key from the test as well (the
 * release at the end of the run comes from the test); returns the peak speed before it, km/h.
 */
async function holdArmedBrake(page: Page): Promise<number> {
  await page.waitForFunction(
    () => (window as unknown as { brakedAt?: number }).brakedAt !== undefined,
    undefined,
    { timeout: 15_000 },
  );
  await page.keyboard.down('ArrowDown');
  const { brakedAt, peakKmh } = await page.evaluate(() => {
    const w = window as unknown as { brakedAt: number; peakKmh: number };
    return { brakedAt: w.brakedAt, peakKmh: w.peakKmh };
  });
  process.stdout.write(`drill 2: brake pressed ${brakedAt.toFixed(1)} m after the start\n`);
  return peakKmh;
}

/**
 * Screenshots at 1280x800 and 1920x1080 into SCENE_SCREENSHOT_DIR, when set (the review sizes of
 * docs/workflow.md, section 8); back to 1280x800 after.
 */
async function shoot(page: Page, name: string): Promise<void> {
  const dir = process.env.SCENE_SCREENSHOT_DIR;
  if (!dir) return;
  await page.screenshot({ path: `${dir}/${name}-1280x800.png` });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.screenshot({ path: `${dir}/${name}-1920x1080.png` });
  await page.setViewportSize({ width: 1280, height: 800 });
}

/** Opens the home screen and waits for the start-up to finish. */
async function openHome(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await skipDisclaimer(page);
  await page.goto('/');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', /^(home|no-webgl)$/);
  test.skip(
    (await app.getAttribute('data-screen')) === 'no-webgl' && process.env.ALLOW_NO_WEBGL === '1',
    'WebGL unavailable',
  );
  await expect(page.getByRole('heading', { name: 'Winter Driving' })).toBeVisible();
  await expect(page.getByText('Unvalidated preview')).toBeVisible();
  await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });
  await expect(page.getByText('Ready to drive')).toBeVisible();
}

/**
 * Home, then free drive on the first road (or on the road whose label matches `road`), then
 * Start; waits for the car at rest.
 */
async function startFreeDrive(page: Page, road?: RegExp): Promise<void> {
  await openHome(page);
  await page.getByRole('button', { name: 'Free drive' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'freeDrive');
  if (road) await page.getByRole('radio', { name: road }).check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });
}

test('home, free drive, drive for 5 s with no console errors', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await startFreeDrive(page);
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(2500);
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(500);
  await page.keyboard.up('ArrowLeft');
  await page.waitForTimeout(2000);
  await expect.poll(() => speed(page)).toBeGreaterThan(5);
  await page.keyboard.up('ArrowUp');

  // C cycles the camera, R restarts at rest.
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-camera', 'chase');
  await page.keyboard.press('c');
  await expect(app).toHaveAttribute('data-camera', 'topDown');
  await page.keyboard.press('r');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });
  expect(errors).toEqual([]);
});

test('the training area loads and drives (issue #36)', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await startFreeDrive(page, /^Training area/);
  await page.keyboard.down('ArrowUp');
  await expect.poll(() => speed(page)).toBeGreaterThan(5);
  await page.keyboard.up('ArrowUp');
  // Home, then the loop still loads after it.
  await page.keyboard.press('Escape');
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'pause');
  await page.getByRole('button', { name: 'Home' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'home');
  await page.getByRole('button', { name: 'Free drive' }).click();
  await page.getByRole('radio', { name: 'Loop on packed snow', exact: true }).check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });
  expect(errors).toEqual([]);
});

test('pause: restart is instant, resume and back to the menu work', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await startFreeDrive(page);
  const app = page.locator('#app');
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(2000);
  await page.keyboard.up('ArrowUp');
  await expect.poll(() => speed(page)).toBeGreaterThan(5);

  // Esc pauses: the speed holds while paused.
  await page.keyboard.press('Escape');
  await expect(app).toHaveAttribute('data-screen', 'pause');
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
  const pausedSpeed = await speed(page);
  await page.waitForTimeout(500);
  expect(await speed(page)).toBe(pausedSpeed);

  // Restart from the pause menu: back on the road at rest in under 1 s, from the click to the
  // driving screen with the speed at 0, timed in the page (Playwright's own round trips, slow
  // under load, do not count), as the drill 2 Retry test does.
  await page.evaluate(() => {
    const w = window as unknown as { restartMs?: number };
    const host = document.getElementById('app');
    const speedNode = document.querySelector('[data-testid="speed"]');
    const restartButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Restart' && b.offsetParent !== null,
    );
    restartButton?.addEventListener(
      'click',
      () => {
        const t0 = performance.now();
        const done = (): boolean =>
          host?.dataset['screen'] === 'driving' && speedNode?.textContent === '0';
        const observer = new MutationObserver(() => {
          if (!done()) return;
          w.restartMs = performance.now() - t0;
          observer.disconnect();
        });
        if (host)
          observer.observe(host, {
            attributes: true,
            childList: true,
            characterData: true,
            subtree: true,
          });
      },
      { once: true },
    );
  });
  await page.getByRole('button', { name: 'Restart' }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0');
  const restartMs = await page
    .waitForFunction(() => (window as unknown as { restartMs?: number }).restartMs, undefined, {
      timeout: 5000,
    })
    .then((h) => h.jsonValue() as Promise<number>);
  process.stdout.write(
    `pause restart: driving at rest ${restartMs.toFixed(0)} ms after the click\n`,
  );
  expect(restartMs).toBeLessThan(1000);

  // Esc then Resume drives on; Esc then Home shows home.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Home' }).click();
  await expect(app).toHaveAttribute('data-screen', 'home');
  expect(errors).toEqual([]);
});

test('the drill list shows drills 1 to 7, each with its Start button', async ({ page }) => {
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'drills');
  await expect(page.locator('.drill-item')).toHaveCount(7);
  // Drill 2 is playable (#38).
  await expect(
    page.locator('.drill-item[data-drill="drill-2-abs-stop"]').locator('.drill-start'),
  ).toHaveCount(1);
  // Drill 3 is playable (#39).
  await expect(
    page.locator('.drill-item[data-drill="drill-3-abs-off"]').locator('.drill-start'),
  ).toHaveCount(1);
  await expect(page.getByText('ABS emergency stop', { exact: true })).toBeVisible();
  // Drill 4 is playable (#40).
  await expect(
    page.locator('.drill-item[data-drill="drill-4-hill-start"]').locator('.drill-start'),
  ).toHaveCount(1);
  await expect(page.getByText('Gentle start on a hill', { exact: true })).toBeVisible();
  // Drill 6 is playable (#42).
  await expect(
    page.locator('.drill-item[data-drill="drill-6-lift-off"]').locator('.drill-start'),
  ).toHaveCount(1);
  // Drill 7 is playable (#43).
  await expect(
    page.locator('.drill-item[data-drill="drill-7-overcorrection"]').locator('.drill-start'),
  ).toHaveCount(1);
  await expect(page.getByText('Overcorrection', { exact: true })).toBeVisible();
  // Each drill says what it asks and what its score rewards before it starts (issue #163).
  const grip = page.locator('.drill-item[data-drill="drill-1-feel-the-grip"]');
  await expect(grip.locator('.drill-goal')).toHaveText(
    'Feel how much further the car needs to stop on packed snow than on a dry road.',
  );
  await grip.getByText('What to do, and how it is scored').click();
  await expect(grip.locator('.drill-steps')).toContainText(
    'At the stop line, press the brake hard and hold it down until the car stops.',
  );
  await expect(grip.locator('.drill-score li').first()).toHaveText(
    'Correct technique 30: no wheel locked while braking (with ABS on: press hard and hold, do not pump).',
  );
  await expect(grip.locator('.drill-score')).toContainText('scores 60 at most.');
  await expect(page.locator('.drill-score')).toHaveCount(7);
  await page.keyboard.press('Escape');
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'home');
  expect(errors).toEqual([]);
});

test('drill 2: press the brake and hold it, the run ends on the post-run screen, retry in under 1 s', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  const item = page.locator('.drill-item[data-drill="drill-2-abs-stop"]');
  await armBrakeAtDistance(page, 10);
  await page.setViewportSize(FRAME_GAP_VIEWPORT);
  await item.getByRole('button').click();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await startHeldRun(page);
  // At 50 km/h, 30 m (about 2.2 s) before the braking line: brake 10 m after the start, or at
  // the drill's cue if that comes first, and hold it until the run ends (the keyboard ramps it to
  // full in 0.5 s). The car stops near the line, well short of the cones 35 m after it.
  const peakKmh = await holdArmedBrake(page);
  expect(peakKmh).toBeGreaterThan(40);
  // The clock starts only once the new world's shaders are compiled (src/app/session.ts, "Start
  // without a frozen screen"): in the first 1.5 s of the run, frames keep coming. A compile
  // stall here took over 1 s.
  const view = page.locator('.scene-view');
  await expect(view).toHaveAttribute('data-start-max-gap-ms', /^\d+$/);
  const startGapMs = Number(await view.getAttribute('data-start-max-gap-ms'));
  expect(startGapMs).toBeLessThan(START_MAX_GAP_MS);
  await page.setViewportSize({ width: 1280, height: 800 });
  // The run ends on the post-run screen (issue #48): a score and at least one event with a time.
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 30_000 });
  await page.keyboard.up('ArrowDown');
  await expect(app).toHaveAttribute('data-run-outcome', 'completed', { timeout: 10_000 });
  const score = Number(await app.getAttribute('data-run-score'));
  expect(score).toBeGreaterThan(0);
  expect(score).toBeLessThanOrEqual(100);
  const postRun = page.locator('[data-menu="postRun"]');
  await expect(postRun).toBeVisible();
  await expect(postRun.getByRole('heading', { name: 'ABS emergency stop: results' })).toBeVisible();
  await expect(postRun.getByText('Completed.', { exact: true })).toBeVisible();
  await expect(postRun.locator('[data-testid="post-run-score"]')).toHaveText(
    `Score: ${Math.round(Number(await app.getAttribute('data-drill-score')))} / 100`,
  );
  await expect(postRun.locator('.post-run-score-table tbody tr').first()).toBeVisible();
  const events = postRun.locator('.post-run-event');
  expect(await events.count()).toBeGreaterThanOrEqual(1);
  await expect(events.first().locator('.post-run-time')).toHaveText(/^\d+\.\d s$/);
  expect(await postRun.locator('.post-run-line').count()).toBeGreaterThanOrEqual(1);
  // The stop, with the speed at braking.
  await expect(postRun.getByRole('rowheader', { name: 'Speed at braking' })).toBeVisible();
  await expect(postRun.getByRole('button', { name: 'Replay' })).toBeEnabled();
  // After a completed run, the next drill is the primary action, focused (owner review R59).
  await expect(postRun.getByRole('button', { name: /^Next drill: / })).toBeFocused();
  await expect(postRun.getByRole('button', { name: 'Retry' })).toBeVisible();
  await shoot(page, 'post-run-drill-2');
  // Retry starts the drill again in under 1 s (issue #48): from the click to the car back at its
  // start at 50 km/h, waiting for the start key (the ready hold, R59), timed in the page
  // (Playwright's own round trips do not count).
  await page.evaluate(() => {
    const w = window as unknown as { retryMs?: number };
    const speedNode = document.querySelector('[data-testid="speed"]');
    const retry = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-menu="postRun"] .menu-button'),
    ].find((b) => b.textContent === 'Retry');
    retry?.addEventListener(
      'click',
      () => {
        const t0 = performance.now();
        const observer = new MutationObserver(() => {
          const app = document.getElementById('app');
          if (
            app?.dataset['screen'] === 'driving' &&
            app.dataset['hold'] === 'ready' &&
            Number(speedNode?.textContent) > 40
          ) {
            w.retryMs = performance.now() - t0;
            observer.disconnect();
          }
        });
        if (speedNode)
          observer.observe(speedNode, { childList: true, characterData: true, subtree: true });
      },
      { once: true },
    );
  });
  await postRun.getByRole('button', { name: 'Retry' }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  const retryMs = await page
    .waitForFunction(() => (window as unknown as { retryMs?: number }).retryMs, undefined, {
      timeout: 5000,
    })
    .then((h) => h.jsonValue() as Promise<number>);
  process.stdout.write(
    `drill 2 retry: back at the start at speed ${retryMs.toFixed(0)} ms after the click\n`,
  );
  expect(retryMs).toBeLessThan(1000);
  await expect(app).not.toHaveAttribute('data-run-outcome', /.*/);
  await startHeldRun(page);
  // The run ends again; R on the post-run screen retries too, Esc goes to the drill list with
  // the end-of-session message and its official links.
  await page.waitForTimeout(1500);
  await page.keyboard.down('ArrowDown');
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 30_000 });
  await page.keyboard.up('ArrowDown');
  await page.keyboard.press('KeyR');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await startHeldRun(page);
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(40);
  await page.waitForTimeout(1500);
  await page.keyboard.down('ArrowDown');
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 30_000 });
  await page.keyboard.up('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(app).toHaveAttribute('data-screen', 'drills');
  const endOfSession = page.locator('.end-of-session');
  await expect(endOfSession).toBeVisible();
  await expect(endOfSession.getByRole('link', { name: /DriveBC road conditions/ })).toHaveAttribute(
    'href',
    'https://www.drivebc.ca/',
  );
  // At 1280x800 the drill list's Back button stays on screen below the message.
  await expect(page.locator('[data-menu="drills"] .menu-back')).toBeInViewport();
  await shoot(page, 'drill-list-end-of-session');
  expect(errors).toEqual([]);
});

test('after a drill: Next drill waits at its start for Space; Retry and R hold it again (issue #165)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  await armBrakeAtDistance(page, 10);
  await page.locator('.drill-item[data-drill="drill-2-abs-stop"]').getByRole('button').click();
  const app = page.locator('#app');
  // Drill 2 waits at its start (owner review R59): the car at 50 km/h on the HUD, the clock
  // stopped (the speed does not change), the start key in the bar.
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(app).toHaveAttribute('data-hold', 'ready');
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(40);
  const held = await speed(page);
  await page.waitForTimeout(1500);
  expect(await speed(page)).toBe(held);
  await expect(app).toHaveAttribute('data-hold', 'ready');
  await page.keyboard.press('Space');
  await expect(app).not.toHaveAttribute('data-hold', /.*/);
  await holdArmedBrake(page);
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 30_000 });
  await page.keyboard.up('ArrowDown');
  await expect(app).toHaveAttribute('data-drill-outcome', 'completed', { timeout: 10_000 });

  // A completed run: Next drill is the primary action, focused, with Retry beside it.
  const postRun = page.locator('[data-menu="postRun"]');
  const next = postRun.getByRole('button', { name: 'Next drill: Braking without ABS' });
  await expect(next).toBeFocused();
  await expect(next).toHaveAttribute('data-primary', 'true');
  await expect(postRun.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(postRun.locator('.post-run-keys')).toContainText('N: next drill.');
  await shoot(page, 'post-run-completed');

  // Enter presses it: drill 3, waiting at its start for the start key.
  await page.keyboard.press('Enter');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(app).toHaveAttribute('data-hold', 'ready');
  const prompt = page.getByTestId('drill-prompt');
  await expect(prompt).toContainText('Stop without ABS');
  await expect(prompt).toContainText('Press Space (or A on a gamepad) to start.');
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(40);
  const held3 = await speed(page);
  await page.waitForTimeout(1000);
  expect(await speed(page)).toBe(held3);
  // Space starts it: the brake now slows the car.
  await page.keyboard.press('Space');
  await expect(app).not.toHaveAttribute('data-hold', /.*/);
  await page.keyboard.down('ArrowDown');
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeLessThan(30);
  await page.keyboard.up('ArrowDown');

  // The pause menu: Resume, Retry, Drill list, Settings, Home. Retry holds the drill at its
  // start again.
  await page.keyboard.press('Escape');
  await expect(app).toHaveAttribute('data-screen', 'pause');
  const pause = page.locator('[data-menu="pause"]');
  await expect(pause.getByRole('button')).toHaveText([
    'Resume',
    'Retry',
    'Drill list',
    'Settings',
    'Home',
  ]);
  await shoot(page, 'pause-drill');
  await pause.getByRole('button', { name: 'Retry' }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(app).toHaveAttribute('data-hold', 'ready');
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(40);
  // Resume from a pause during the hold keeps the hold: only the start key starts the run.
  await page.keyboard.press('Escape');
  await pause.getByRole('button', { name: 'Resume' }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(app).toHaveAttribute('data-hold', 'ready');
  await page.keyboard.press('Space');
  await expect(app).not.toHaveAttribute('data-hold', /.*/);
  // R restarts at once: back at the start, waiting.
  await page.waitForTimeout(500);
  await page.keyboard.press('KeyR');
  await expect(app).toHaveAttribute('data-hold', 'ready');
  // Pause, then Drill list: the list, with drill 3's Start focused.
  await page.keyboard.press('Escape');
  await pause.getByRole('button', { name: 'Drill list' }).click();
  await expect(app).toHaveAttribute('data-screen', 'drills');
  await expect(
    page.locator('.drill-item[data-drill="drill-3-abs-off"]').locator('.drill-start'),
  ).toBeFocused();
  expect(errors).toEqual([]);
});

test('drill 3 (braking without ABS) runs from the drill list to its end (issue #39)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  const item = page.locator('.drill-item[data-drill="drill-3-abs-off"]');
  await item.getByRole('button').click();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await startHeldRun(page);
  // The drill starts at 50 km/h with ABS off; holding the brake stops the car short of the
  // cones (locked) and ends the run, completed, on the post-run screen (#48).
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(40);
  await page.keyboard.down('ArrowDown');
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 30_000 });
  await page.keyboard.up('ArrowDown');
  await expect(app).toHaveAttribute('data-run-outcome', 'completed', { timeout: 10_000 });
  const score = Number(await app.getAttribute('data-run-score'));
  expect(score).toBeGreaterThan(0);
  expect(score).toBeLessThanOrEqual(100);
  // R tries again from the start.
  await page.keyboard.press('KeyR');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(app).not.toHaveAttribute('data-run-outcome', /.*/);
  await startHeldRun(page);
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(40);
  expect(errors).toEqual([]);
});

test('drill 4: pull away up the hill, the run ends at the top with a score', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  const item = page.locator('.drill-item[data-drill="drill-4-hill-start"]');
  await item.getByRole('button').click();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await startHeldRun(page);
  // At rest halfway up the 8 % climb, TCS on: hold the accelerator until the car crosses the top
  // of the climb, 50 m ahead (about 10 s with TCS holding the wheels near their peak).
  await page.keyboard.down('ArrowUp');
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 40_000 });
  await page.keyboard.up('ArrowUp');
  await expect(app).toHaveAttribute('data-run-outcome', 'completed', { timeout: 10_000 });
  const score = Number(await app.getAttribute('data-run-score'));
  // A floored pedal makes TCS act the whole climb: the gentle-throttle check loses its marks.
  expect(score).toBeGreaterThan(0);
  expect(score).toBeLessThan(90);
  expect(errors).toEqual([]);
});

test('drill 5: with no steering the car runs wide off the curve, the run fails with a score', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  const item = page.locator('.drill-item[data-drill="drill-5-understeer"]');
  await expect(item.locator('.drill-start')).toHaveCount(1);
  await item.getByRole('button').click();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await startHeldRun(page);
  // At 72 km/h, 60 m before the curve: without steering the car leaves the road at the curve
  // (the drill never steers for the driver), and the run ends failed, with a report.
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(60);
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 30_000 });
  await expect(page.getByText('Not completed: the car left the road.')).toBeVisible();
  await expect(app).toHaveAttribute('data-run-outcome', 'failed', { timeout: 10_000 });
  const score = Number(await app.getAttribute('data-run-score'));
  expect(score).toBeGreaterThanOrEqual(0);
  // Every drill caps a failed run at 60 (owner-review R51). Without a skid the run would score
  // about 95, so the results screen says the cap lowered it.
  expect(score).toBeLessThanOrEqual(60);
  await expect(
    page.getByText(/^A failed run scores at most 60: this run would have scored \d+\.$/),
  ).toBeVisible();
  // After a failed run, Retry is the primary action, focused (owner review R59); the next drill
  // is offered too.
  const postRun = page.locator('[data-menu="postRun"]');
  await expect(postRun.getByRole('button', { name: 'Retry' })).toBeFocused();
  await expect(postRun.getByRole('button', { name: 'Retry' })).toHaveAttribute(
    'data-primary',
    'true',
  );
  await expect(postRun.getByRole('button', { name: /^Next drill: / })).toBeVisible();
  await shoot(page, 'post-run-failed');
  expect(errors).toEqual([]);
});

test('a drill shows its brief at the bottom at the start, then its cue at the marker line', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  // The bar is recorded from the page itself, the first time it shows each kind: the brief lasts
  // about 2 s here, less than a round trip from the test takes while the page renders.
  await page.evaluate(() => {
    type Shown = { part: boolean; goal: string; text: string; top: number; bottom: number };
    const w = window as unknown as { promptSeen: Record<string, Shown> };
    w.promptSeen = {};
    const timer = setInterval(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="drill-prompt"]');
      const kind = el?.dataset['kind'];
      if (!el || el.hidden || !kind || w.promptSeen[kind]) return;
      const box = el.getBoundingClientRect();
      w.promptSeen[kind] = {
        part: !(el.querySelector('.drill-prompt-part') as HTMLElement).hidden,
        goal: (el.querySelector('.drill-prompt-goal') as HTMLElement).hidden
          ? ''
          : (el.querySelector('.drill-prompt-goal')?.textContent ?? ''),
        text: el.querySelector('.drill-prompt-text')?.textContent ?? '',
        top: box.top,
        bottom: box.bottom,
      };
      if (w.promptSeen['cue']) clearInterval(timer);
    }, 10);
  });
  await page.locator('.drill-item[data-drill="drill-2-abs-stop"]').getByRole('button').click();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  const prompt = page.getByTestId('drill-prompt');
  // The ready hold (R59): the brief and the start key show while the car waits at its start.
  await expect(prompt).toBeVisible();
  await expect(prompt.locator('.drill-prompt-start')).toHaveText(
    'Press Space (or A on a gamepad) to start.',
  );
  await startHeldRun(page);
  await expect(prompt.locator('.drill-prompt-start')).toBeHidden();
  // Drill 2: the brief first (goal, then what to do and when; issue #163), then at the braking
  // line (about 2.2 s at 50 km/h) its cue, in place of the brief.
  const seen = (await page
    .waitForFunction(
      () => {
        const s = (window as unknown as { promptSeen: Record<string, unknown> }).promptSeen;
        return s['brief'] && s['cue'] ? s : null;
      },
      undefined,
      { timeout: 20_000 },
    )
    .then((h) => h.jsonValue())) as Record<
    'brief' | 'cue',
    { part: boolean; goal: string; text: string; top: number; bottom: number }
  >;
  expect(seen.brief.part).toBe(false);
  expect(seen.brief.goal).toBe(
    'Stop with ABS before the cones that close your lane, or steer around them.',
  );
  expect(seen.brief.text).toMatch(
    /^Hold about 50 km\/h, no faster\. At the painted line, press the brake hard and hold it down/,
  );
  expect(seen.cue.goal).toBe('');
  expect(seen.cue.text).toBe('Brake now: press hard and hold. Do not pump.');
  // The bar sits in the bottom part of the screen, clear of the road ahead and of the HUD panels
  // at the top, with its whole box on screen (issue #163).
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  for (const shown of [seen.brief, seen.cue]) {
    expect(shown.top).toBeGreaterThan(viewport.height * 0.6);
    expect(shown.bottom).toBeLessThan(viewport.height);
  }
  // Over a menu the prompt hides.
  await page.keyboard.press('Escape');
  await expect(prompt).toBeHidden();
  expect(errors).toEqual([]);
});

test('drill 6: braking to a stop before the curve ends the run failed, with a score', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  const item = page.locator('.drill-item[data-drill="drill-6-lift-off"]');
  await item.getByRole('button').click();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  // The drill's brief shows over the road while it waits at its start.
  await expect(page.getByTestId('drill-prompt')).toContainText('Stability control is off');
  await startHeldRun(page);
  // At 62 km/h, 60 m before the curve: brake straight away and hold it. The car stops on the
  // straight (about 2.5 s with ABS on packed snow), and a car that stops does not complete the
  // drill, which is about driving through the curve.
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(50);
  await page.keyboard.down('ArrowDown');
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 30_000 });
  await page.keyboard.up('ArrowDown');
  await expect(app).toHaveAttribute('data-run-outcome', 'failed', { timeout: 10_000 });
  const score = Number(await app.getAttribute('data-run-score'));
  expect(score).toBeGreaterThan(0);
  // Every drill caps a failed run at 60 (owner-review R51).
  expect(score).toBeLessThanOrEqual(60);
  // The post-run screen says why, and the drill's prompt line is gone from the road.
  const postRun = page.locator('[data-menu="postRun"]');
  await expect(postRun.locator('.post-run-result')).toHaveText(/^Not completed: /);
  await expect(page.getByTestId('drill-prompt')).toBeHidden();
  expect(errors).toEqual([]);
});

test('drill 7: change lanes at 70 km/h, the run ends with a score', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Drills' }).click();
  const item = page.locator('.drill-item[data-drill="drill-7-overcorrection"]');
  await item.getByRole('button').click();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await startHeldRun(page);
  // At 70 km/h in the right lane, 75 m (about 3.9 s) before the cones that close it: a short tap
  // left, then a short tap right to straighten (the keyboard's range at this speed is about half
  // of full lock, so holding a key turns far more than a lane change needs). Whether the car
  // clears the cones, slides or runs wide depends on the frame timing of the taps; the run ends
  // either way (finish line, a hit, or the time limit) with a score.
  await expect.poll(() => speed(page), { timeout: 10_000 }).toBeGreaterThan(60);
  await page.waitForTimeout(800);
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(350);
  await page.keyboard.up('ArrowLeft');
  await page.waitForTimeout(900);
  await page.keyboard.down('ArrowRight');
  await page.waitForTimeout(250);
  await page.keyboard.up('ArrowRight');
  await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 40_000 });
  const postRun = page.locator('[data-menu="postRun"]');
  await expect(postRun).toBeVisible();
  await expect(postRun.locator('.post-run-event').last()).toContainText('End of the run');
  await expect(page.getByTestId('drill-prompt')).toBeHidden();
  await shoot(page, 'post-run-drill-7');
  await expect(app).toHaveAttribute('data-run-outcome', /^(completed|failed)$/, {
    timeout: 10_000,
  });
  const score = Number(await app.getAttribute('data-run-score'));
  process.stdout.write(
    `drill 7 in the app: ${await app.getAttribute('data-run-outcome')}, score ${score}\n`,
  );
  expect(score).toBeGreaterThan(0);
  expect(score).toBeLessThanOrEqual(100);
  expect(errors).toEqual([]);
});

test('settings persist across a reload and apply to the HUD', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'settings');
  // The first control has the focus, not Back at the bottom.
  await expect(page.locator('input[name="quality"]:checked')).toBeFocused();
  await page.getByLabel('mph').check();
  await page.getByLabel('Low').check();
  await page.reload();
  await openHome(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByLabel('mph')).toBeChecked();
  await expect(page.getByLabel('Low')).toBeChecked();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Free drive' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('.hud-unit')).toHaveText('mph');
  expect(errors).toEqual([]);
});

test('a quality change from the pause menu does not freeze the resumed run', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectErrors(page);
  await openHome(page);
  await page.setViewportSize(FRAME_GAP_VIEWPORT);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Low').check();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Free drive' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-screen', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await expect(app).toHaveAttribute('data-screen', 'pause');
  await page.getByRole('button', { name: 'Settings' }).click();
  // Low to high compiles the physically based materials and rebuilds the car.
  await page.locator('input[name="quality"][value="high"]').check();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(app).toHaveAttribute('data-screen', 'driving');
  // The clock restarts only once the new shaders are compiled (src/app/session.ts).
  const view = page.locator('.scene-view');
  await expect(view).toHaveAttribute('data-start-max-gap-ms', /^\d+$/, { timeout: 10_000 });
  await page.waitForTimeout(1600);
  expect(Number(await view.getAttribute('data-start-max-gap-ms'))).toBeLessThan(START_MAX_GAP_MS);
  expect(errors).toEqual([]);
});

test('the HUD gear reads on one line at 1920x1080', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await startFreeDrive(page);
  const gear = page.locator('.hud-gear');
  await expect(gear).toBeVisible();
  const lines = await gear.evaluate((node) => {
    const style = getComputedStyle(node);
    const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
    return node.getBoundingClientRect().height / line;
  });
  expect(lines).toBeLessThan(1.5);
});

test('the app runs under the production Content Security Policy', async ({ page }) => {
  test.setTimeout(90_000);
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
  await startFreeDrive(page);
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(2000);
  await expect.poll(() => speed(page)).toBeGreaterThan(5);
  await page.keyboard.up('ArrowUp');
  expect(errors).toEqual([]);
});

test.describe('screenshots', () => {
  test.use({ deviceScaleFactor: 2 });
  test('of the home screen and the drive (APP_SCREENSHOT_DIR=path)', async ({ page }) => {
    const dir = process.env.APP_SCREENSHOT_DIR;
    test.skip(!dir, 'set APP_SCREENSHOT_DIR to take them');
    test.setTimeout(90_000);
    await openHome(page);
    await page.screenshot({ path: `${dir}/home.png` });
    await page.getByRole('button', { name: 'Drills' }).click();
    await page.screenshot({ path: `${dir}/drills.png` });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.screenshot({ path: `${dir}/settings.png` });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Free drive' }).click();
    await page.screenshot({ path: `${dir}/free-drive.png` });
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.keyboard.down('ArrowUp');
    await page.waitForTimeout(2500);
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${dir}/driving.png` });
    await page.keyboard.up('ArrowLeft');
    await page.keyboard.up('ArrowUp');
    await page.keyboard.press('Escape');
    await page.screenshot({ path: `${dir}/pause.png` });
  });

  test('of the training area (TRAINING_SCREENSHOT=path)', async ({ page }) => {
    const path = process.env.TRAINING_SCREENSHOT;
    test.skip(!path, 'set TRAINING_SCREENSHOT to take it');
    test.setTimeout(90_000);
    await startFreeDrive(page, /^Training area/);
    await page.keyboard.down('ArrowUp');
    await page.waitForTimeout(2500);
    await page.keyboard.up('ArrowUp');
    await page.keyboard.press('c');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path ?? '' });
  });
});
