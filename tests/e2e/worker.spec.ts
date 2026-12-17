import { expect, test } from '@playwright/test';

// The physics worker in a real browser (issue #20): 1000 steps per second of wall time, within 1 %,
// measured over 10 s after a 1 s warm-up (src/worker/devRateCheck.ts). The scheduler itself is
// proven exactly with a fake clock in src/worker/stepClock.test.ts and loop.test.ts; this checks
// the real worker, timers and Rapier together.
test('the physics worker runs 1000 steps per second over 10 s', async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/?worker&seconds=10');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-worker', /^(done|error)$/, { timeout: 40_000 });
  expect(errors).toEqual([]);
  await expect(app).toHaveAttribute('data-worker', 'done');
  const rate = Number(await app.getAttribute('data-worker-rate'));
  console.log(`Physics worker: ${rate} steps per second over 10 s`);
  expect(Math.abs(rate - 1000) / 1000).toBeLessThan(0.01);
  await expect(app).toHaveAttribute('data-worker-slow', 'false');
});
