// SPDX-License-Identifier: AGPL-3.0-only
import { ADMIN, CLUB } from './accounts.js';
import { expect, test } from './fixtures.js';

/** @param {import('@playwright/test').Page} page */
async function logInAsAdmin(page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
}

test('hardware page: connect to a port, see why it fails, use the timer buttons', async ({
  page,
  outsideRequests,
}, testInfo) => {
  await logInAsAdmin(page);
  await page.goto(`/c/${CLUB.shortName}/admin/hardware`);
  await expect(page.getByRole('heading', { name: 'Timing hardware', level: 1 })).toBeVisible();
  await expect(page.getByTestId('hardware-state')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Timing hardware' })).toBeVisible();
  // Until the timer is connected, the steps to get it going are listed.
  await expect(page.getByTestId('hardware-steps')).toContainText('Choose the serial port');
  // The timer is one per install, so only one project changes its settings.
  if (testInfo.project.name === 'phone') {
    // The event-scoped address the Time Keeper badge links to shows the same page.
    await page.goto(`/c/${CLUB.shortName}/events/1/hardware`);
    await expect(page.getByRole('heading', { name: 'Timing hardware', level: 1 })).toBeVisible();
    expect(outsideRequests).toEqual([]);
    return;
  }

  // No timer is plugged in here: the saved port is kept and the page says what is wrong.
  await page.getByLabel('On', { exact: true }).check();
  await page.getByLabel('Interface').selectOption('tlink-direct');
  await page.getByLabel('Scoreboard').selectOption('ra6x80');
  await page.getByLabel('Serial port').evaluate((select) => {
    const option = new Option('/dev/axtime-e2e-none', '/dev/axtime-e2e-none');
    /** @type {HTMLSelectElement} */ (select).add(option);
  });
  await page.getByLabel('Serial port').selectOption('/dev/axtime-e2e-none');
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await expect(page.getByTestId('hardware-state')).toHaveText('Reconnecting…');
  await expect(page.getByRole('alert')).toContainText('/dev/axtime-e2e-none');
  // The header's timer icon, beside Wi-Fi, says the timer isn't working.
  await expect(page.getByTestId('timer-status')).toHaveAttribute('data-state', 'reconnecting');
  await expect(page.getByTestId('timer-status')).toHaveText('Timer reconnecting…');

  await page.getByRole('button', { name: 'Clear all on course' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Clear' }).click();
  await expect(page.getByRole('list', { name: 'Timer log, newest first' })).toContainText(
    'Cars on course cleared',
  );

  // The scoreboard choice is saved with the rest.
  await page.reload();
  await expect(page.getByLabel('Scoreboard')).toHaveValue('ra6x80');

  // Back to off, so the install is as the other tests expect.
  // Off hides the timer's choices (they are kept for next time).
  await page.getByLabel('Scoreboard').selectOption('');
  await page.getByLabel('Off', { exact: true }).check();
  await expect(page.getByLabel('Scoreboard')).toBeHidden();
  await expect(page.getByTestId('hardware-off-note')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('hardware-state')).toHaveText('Off');
  // Off: no timer icon in the header, as for clubs that time by hand.
  await expect(page.getByTestId('timer-status')).toBeHidden();

  // The same settings are on Server settings (this computer's), with the port's speed.
  await page.goto('/server/timer');
  const card = page.getByTestId('server-hardware');
  // Off shows once, on the switch, with no state pill beside it.
  await expect(card.getByTestId('hardware-off-note')).toBeVisible();
  await expect(card.getByTestId('server-hardware-state')).toBeHidden();
  await card.getByLabel('On', { exact: true }).check();
  await expect(card.getByLabel('Speed (baud)')).toHaveValue('9600');
  await card.getByLabel('Speed (baud)').selectOption('19200');
  const saved = page.waitForResponse(
    (res) => res.url().endsWith('/api/v1/hardware') && res.request().method() === 'PUT',
  );
  await card.getByRole('button', { name: 'Save and connect' }).click();
  expect((await saved).status()).toBe(200);
  await page.goto(`/c/${CLUB.shortName}/admin/hardware`);
  await expect(page.getByLabel('Speed (baud)')).toHaveValue('19200');
  // Back to the usual speed, and off, for the other tests.
  await page.getByLabel('Speed (baud)').selectOption('9600');
  await page.getByLabel('Off', { exact: true }).check();
  const reset = page.waitForResponse(
    (res) => res.url().endsWith('/api/v1/hardware') && res.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await reset).status()).toBe(200);
  await page.reload();
  await expect(page.getByTestId('hardware-state')).toHaveText('Off');
  await page.getByLabel('On', { exact: true }).check();
  await expect(page.getByLabel('Speed (baud)')).toHaveValue('9600');
  expect(outsideRequests).toEqual([]);
});
