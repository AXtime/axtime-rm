// SPDX-License-Identifier: AGPL-3.0-only
import { ADMIN, CLUB } from './accounts.js';
import { expect, test } from './fixtures.js';

test('timer test: the Hardware page links to it, and a port that is missing says why', async ({
  page,
  outsideRequests,
}) => {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  await page.goto(`/c/${CLUB.shortName}/admin/hardware`);
  await page
    .getByTestId('hardware-timer-test-link')
    .getByRole('link', { name: 'timer test' })
    .click();
  await expect(page.getByRole('heading', { name: 'Timer test', level: 1 })).toBeVisible();
  await expect(page.getByTestId('timer-test-form')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recordings' })).toBeVisible();

  // The console's interface mode picks how RM reads it.
  await expect(page.getByLabel('What to do')).toHaveValue('guided');
  await page.getByLabel('Timer console').selectOption('farmtek-polaris');
  await page.getByLabel("Interface mode it's set to").selectOption('jac-normal');
  await expect(page.getByLabel('Timer', { exact: true })).toHaveValue('jacircuits-normal');

  // No timer is plugged in here: a port that isn't there is refused with the reason.
  await page.getByLabel('Serial port').evaluate((select) => {
    const option = new Option('/dev/axtime-e2e-none', '/dev/axtime-e2e-none');
    /** @type {HTMLSelectElement} */ (select).add(option);
  });
  await page.getByLabel('Serial port').selectOption('/dev/axtime-e2e-none');
  await page.getByLabel('Timer', { exact: true }).selectOption('');
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.getByRole('alert')).toContainText('/dev/axtime-e2e-none was not found');
  await expect(page.getByTestId('timer-test-form')).toBeVisible();
  expect(outsideRequests).toEqual([]);
});
