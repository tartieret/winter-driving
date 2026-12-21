import { expect, test } from './guard';
import { startHeldRun } from './hold';

// The smoke tests (issue #52, docs/spec.md section 12), tagged @smoke: CI runs them on Chromium on
// every pull request (`npm run test:smoke`), and Firefox and WebKit run them locally
// (`npm run test:smoke:all`, after `npx playwright install firefox webkit`). They run against the production build
// (vite preview), and the guard fails each one on a console error, an uncaught page error or a
// request to another origin. They check that the app works end to end, not timings or feel.

const WEBGL_SKIP = 'WebGL unavailable here (ALLOW_NO_WEBGL=1)';

test(
  'first launch: the disclaimer, then the home screen once the physics is ready',
  { tag: '@smoke' },
  async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const app = page.locator('#app');
    await expect(app).toHaveAttribute('data-screen', /^(about|no-webgl)$/);
    test.skip(
      (await app.getAttribute('data-screen')) === 'no-webgl' && process.env.ALLOW_NO_WEBGL === '1',
      WEBGL_SKIP,
    );
    await expect(page.getByRole('heading', { name: 'About this simulator' })).toBeVisible();
    await expect(page.getByText('It is not driving instruction')).toBeVisible();
    await page.getByRole('button', { name: 'I understand' }).click();
    await expect(app).toHaveAttribute('data-screen', 'home');
    await expect(page.getByRole('heading', { name: 'Winter Driving' })).toBeVisible();
    // The worker and Rapier have started (src/app/app.ts, data-boot).
    await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Drills' })).toBeEnabled();
  },
);

test(
  'a drill starts, the car moves, and the run ends on the post-run screen with a score',
  { tag: '@smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const app = page.locator('#app');
    await expect(app).toHaveAttribute('data-screen', /^(about|no-webgl)$/);
    test.skip(
      (await app.getAttribute('data-screen')) === 'no-webgl' && process.env.ALLOW_NO_WEBGL === '1',
      WEBGL_SKIP,
    );
    await page.getByRole('button', { name: 'I understand' }).click();
    await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 30_000 });

    // Drill 2, the ABS emergency stop: the drill sets the car at 50 km/h; brake and hold.
    await page.getByRole('button', { name: 'Drills' }).click();
    await page.locator('.drill-item[data-drill="drill-2-abs-stop"]').getByRole('button').click();
    await expect(app).toHaveAttribute('data-screen', 'driving');
    // The drill waits at its start until Space (the ready hold, owner review R59).
    await startHeldRun(page);
    // The speed on the HUD comes from the physics worker: the drill sets the car rolling at
    // 50 km/h, so a reading over 40 km/h means the worker is stepping.
    const speed = page.locator('[data-testid="speed"]');
    await expect
      .poll(async () => Number(await speed.textContent()), { timeout: 15_000 })
      .toBeGreaterThan(40);
    await page.waitForTimeout(1500);
    await page.keyboard.down('ArrowDown');
    await expect(app).toHaveAttribute('data-screen', 'postRun', { timeout: 45_000 });
    await page.keyboard.up('ArrowDown');

    await expect(app).toHaveAttribute('data-run-outcome', /^(completed|failed)$/, {
      timeout: 10_000,
    });
    const score = Number(await app.getAttribute('data-run-score'));
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(100);
    const postRun = page.locator('[data-menu="postRun"]');
    await expect(
      postRun.getByRole('heading', { name: 'ABS emergency stop: results' }),
    ).toBeVisible();
    await expect(postRun.locator('[data-testid="post-run-score"]')).toHaveText(
      /^Score: \d+ \/ 100$/,
    );
  },
);

test('the physics worker steps at its fixed rate', { tag: '@smoke' }, async ({ page }) => {
  test.setTimeout(60_000);
  // The dev rate check (src/worker/devRateCheck.ts) over 3 s. The exact 1000 steps per second
  // within 1 % over 10 s is worker.spec.ts; here a loose bound only shows the loop runs in real
  // time, so a slow shared CI runner does not fail it.
  await page.goto('/?worker&seconds=3');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-worker', /^(done|error)$/, { timeout: 30_000 });
  await expect(app).toHaveAttribute('data-worker', 'done');
  const rate = Number(await app.getAttribute('data-worker-rate'));
  expect(rate).toBeGreaterThan(900);
  expect(rate).toBeLessThan(1100);
});
