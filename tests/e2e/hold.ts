import { expect, type Page } from '@playwright/test';

/**
 * A drill waits at its start, the clock stopped, until the start key (the ready hold, issue #165,
 * owner review R59; src/app/session.ts): waits for the hold, then presses Space and waits for the
 * run to start. Keys held before (a brake held from the start) stay held into the run.
 */
export async function startHeldRun(page: Page): Promise<void> {
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-hold', 'ready', { timeout: 15_000 });
  await page.keyboard.press('Space');
  await expect(app).not.toHaveAttribute('data-hold', /.*/);
}
