import type { Page } from '@playwright/test';

/** Where the app keeps its settings (src/ui/storage.ts, SETTINGS_KEY). */
export const SETTINGS_KEY = 'winter-driving:v1:settings';

/**
 * Marks the first-launch disclaimer as acknowledged before the page loads, for tests about
 * something else: the app then opens on the home screen. Settings the test stores are kept (the
 * script writes only when no settings exist), so a reload still reads them back.
 */
export async function skipDisclaimer(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    if (window.localStorage.getItem(key) === null)
      window.localStorage.setItem(key, JSON.stringify({ disclaimerAcknowledged: true }));
  }, SETTINGS_KEY);
}
