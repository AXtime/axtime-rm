// SPDX-License-Identifier: AGPL-3.0-only
import { ADMIN } from './accounts.js';
import { expect, test } from './fixtures.js';

// The activity log (phase-17 P17.1): sign-ins show with the app and version the page sends, and
// "Problems only" narrows the list to what went wrong.
test('activity: who did what, from which app, and the problems', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  await page.goto('/server');
  await page
    .getByRole('navigation', { name: 'Server settings' })
    .getByRole('link', { name: 'Activity' })
    .click();
  await expect(page.getByRole('heading', { name: 'Activity', level: 1 })).toBeVisible();
  const log = page.getByTestId('activity-log');
  const signIn = log.getByRole('row').filter({ hasText: 'POST /auth/login' });
  await expect(signIn.first()).toBeVisible();
  await expect(signIn.filter({ hasText: /Web \d+\.\d+/ }).first()).toBeVisible();

  // Wait for the filtered list: the checks below read it.
  const filtered = page.waitForResponse(/\/api\/v1\/activity\?.*errorsOnly=1/);
  await page.getByTestId('activity-errors').check();
  await filtered;
  // The wide log scrolls inside its card: the page itself never scrolls sideways on a phone.
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(pageWidth).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  await expect(log.getByRole('row').filter({ hasText: '401' }).first()).toBeVisible();
  await expect(log.getByRole('row').filter({ hasText: /^.*\b200\b/ })).toHaveCount(0);
  // The download goes through fetch, naming the app, with the page's filters.
  const [csv, download] = await Promise.all([
    page.waitForRequest(/\/api\/v1\/activity\.csv\?.*errorsOnly=1/),
    page.waitForEvent('download'),
    page.getByTestId('activity-csv').click(),
  ]);
  expect(csv.headers()['x-axtime-client']).toMatch(/^web\//);
  expect(download.suggestedFilename()).toBe('axtime-activity.csv');
});
