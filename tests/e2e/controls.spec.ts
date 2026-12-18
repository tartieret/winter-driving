import { expect, test, type Page } from '@playwright/test';
import { SETTINGS_KEY, skipDisclaimer } from './disclaimer';

// The controls screen (issue #27, owner review R37): key bindings that survive a reload and reset
// to the defaults, and the optional mouse steering with its centre mark.

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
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
  await expect(app).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });
}

async function openControls(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Controls' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'controls');
}

const accelerateKey2 = '[data-action="throttle"][data-slot="1"]';

test('a remapped key survives a reload, and reset brings the defaults back', async ({ page }) => {
  const errors = collectErrors(page);
  await openHome(page);
  await openControls(page);
  const slot = page.locator(accelerateKey2);
  await expect(slot).toHaveText('W');

  // Esc while waiting for a key cancels, and stays on the controls screen.
  await slot.click();
  await expect(slot).toHaveText(/Press a key/);
  await page.keyboard.press('Escape');
  await expect(slot).toHaveText('W');
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'controls');

  // An app key is refused.
  await slot.click();
  await page.keyboard.press('KeyR');
  await expect(page.getByText(/R cannot drive/)).toBeVisible();
  await expect(slot).toHaveText('W');
  // So are the keys that work the menus (Space and Enter press the focused button).
  await slot.click();
  await page.keyboard.press('Space');
  await expect(page.getByText(/Space cannot drive/)).toBeVisible();
  await expect(slot).toHaveText('W');

  // A key of another action swaps with this one.
  await slot.click();
  await page.keyboard.press('KeyS');
  await expect(slot).toHaveText('S');
  await expect(page.locator('[data-action="brake"][data-slot="1"]')).toHaveText('W');
  await expect(page.getByText('S moved here from Brake, which now uses W.')).toBeVisible();

  // Stored, and read back after a reload.
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), SETTINGS_KEY);
  expect(JSON.parse(stored ?? '{}').bindings.keyboard.throttle).toEqual(['ArrowUp', 'KeyS']);
  await page.reload();
  await expect(page.locator('#app')).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Free drive' }).click();
  await expect(page.getByText('Up arrow or S', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await openControls(page);
  await expect(page.locator(accelerateKey2)).toHaveText('S');

  // Reset to defaults.
  await page.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(page.locator(accelerateKey2)).toHaveText('W');
  await expect(page.locator('[data-action="brake"][data-slot="1"]')).toHaveText('S');
  await page.reload();
  await expect(page.locator('#app')).toHaveAttribute('data-boot', 'ready', { timeout: 20_000 });
  await openControls(page);
  await expect(page.locator(accelerateKey2)).toHaveText('W');

  // Esc (not capturing) goes back to settings.
  await page.keyboard.press('Escape');
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'settings');
  expect(errors).toEqual([]);
});

test('the remapped key drives the car', async ({ page }) => {
  test.setTimeout(60_000);
  const errors = collectErrors(page);
  await openHome(page);
  await openControls(page);
  await page.locator('[data-action="throttle"][data-slot="0"]').click();
  await page.keyboard.press('KeyI');
  await expect(page.locator('[data-action="throttle"][data-slot="0"]')).toHaveText('I');
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Free drive' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'driving');
  const speed = page.locator('[data-testid="speed"]');
  await expect(speed).toHaveText('0', { timeout: 10_000 });
  // The old key no longer accelerates; the new one does.
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(1000);
  await page.keyboard.up('ArrowUp');
  expect(Number(await speed.textContent())).toBe(0);
  await page.keyboard.down('KeyI');
  await expect.poll(async () => Number(await speed.textContent())).toBeGreaterThan(3);
  await page.keyboard.up('KeyI');
  expect(errors).toEqual([]);
});

test('mouse steering shows the centre mark and steers with the pointer', async ({ page }) => {
  test.setTimeout(60_000);
  const errors = collectErrors(page);
  await openHome(page);
  await openControls(page);
  const toggle = page.getByRole('checkbox', { name: 'Steer with the mouse' });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Free drive' }).click();
  await expect(page.getByText('Mouse, left and right of the mark')).toBeVisible();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-screen', 'driving');
  await expect(page.locator('[data-testid="speed"]')).toHaveText('0', { timeout: 10_000 });

  const mark = page.locator('[data-testid="mouse-centre"]');
  await expect(mark).toBeVisible();
  const centre = await mark.locator('.mouse-mark-centre').boundingBox();
  expect(centre).not.toBeNull();
  expect(Math.abs((centre?.x ?? 0) + (centre?.width ?? 0) / 2 - 640)).toBeLessThan(2);

  const wheel = page.locator('.hud-wheel-text');
  await page.mouse.move(640, 400);
  await page.mouse.move(1000, 400, { steps: 5 });
  await expect(wheel).toHaveText(/right/);
  await page.mouse.move(300, 400, { steps: 5 });
  await expect(wheel).toHaveText(/left/);
  await page.mouse.move(640, 400, { steps: 5 });
  await expect(wheel).toHaveText('Wheel centred');

  // In the pause menu the mark is hidden.
  await page.keyboard.press('Escape');
  await expect(mark).toBeHidden();
  expect(errors).toEqual([]);
});
