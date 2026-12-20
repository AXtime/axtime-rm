// SPDX-License-Identifier: AGPL-3.0-only
import { ADMIN } from './accounts.js';
import { expect, test } from './fixtures.js';

// A real restore would swap the database under the other specs running at the same time, so
// this spec stops at a refused file; the full round trip is in server/test/api/backups.test.js.
test('backups page: make one, download it, and a restore asks for RESTORE and checks the file', async ({
  page,
  outsideRequests,
}) => {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  await page.goto('/backups');
  await expect(page.getByRole('heading', { name: 'Backups', level: 1 })).toBeVisible();
  // The Daily backup switch saves straight away (off, then back on for the other specs).
  const daily = page.getByRole('checkbox', { name: /Daily backup/ });
  await expect(daily).toBeEnabled();
  for (const on of [false, true]) {
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/v1/backups/daily') && r.ok()),
      daily.setChecked(on),
    ]);
    await expect(daily).toBeChecked({ checked: on });
  }
  // The phone and desktop runs share one server, so find this run's backup by the name the server
  // gave it rather than taking the first row.
  const [made] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/v1/backups') && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: 'Make a backup now' }).click(),
  ]);
  const { item } = await made.json();
  const name = item.name;
  const link = page
    .getByTestId('backups')
    .getByRole('link', { name: new RegExp(`Download ${name.replaceAll('.', '\\.')}`) });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('download', name);
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toBe(name);

  await page.getByLabel('Restore from a file…').setInputFiles({
    name: 'not-a-backup.axtbak',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('hello'),
  });
  await expect(page.getByRole('heading', { name: 'Restore not-a-backup.axtbak?' })).toBeVisible();
  const restore = page.getByRole('button', { name: 'Restore', exact: true });
  await expect(restore).toBeDisabled();
  await page.getByLabel('Type RESTORE to confirm').fill('restore');
  await restore.click();
  await expect(page.getByRole('alert')).toContainText('not an AXti.me backup');
  await page.getByRole('button', { name: 'Cancel' }).click();

  // Cloud backups (P10.6): without a club key the club's card says where to save one.
  await expect(page.getByRole('heading', { name: 'Cloud backups on live.axti.me' })).toBeVisible();
  await expect(page.getByTestId('cloud-backups').first()).toContainText(
    'Save the club key in club settings',
  );
  expect(outsideRequests).toEqual([]);
});

// Pairing itself needs a second server (server/test/api/standby.test.js pairs two); here the main
// computer's card opens and closes the pairing window. The phone and desktop runs share one
// server, so only the desktop run opens it.
test('backup computer card: pair opens a 10-minute wait with the steps, and stops', async ({
  page,
  outsideRequests,
}, testInfo) => {
  test.skip(testInfo.project.name === 'phone', 'one pairing window per server');
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  await page.goto('/server/backups');
  const card = page.getByTestId('backup-computer');
  await expect(card.getByRole('heading', { name: 'Backup computer' })).toBeVisible();
  await card.getByTestId('backup-computer-pair').click();
  await expect(card.getByTestId('backup-computer-state')).toContainText(
    'Waiting for a backup computer',
  );
  await expect(card).toContainText('Be the backup computer');
  await card.getByRole('button', { name: 'Stop waiting' }).click();
  await expect(card.getByTestId('backup-computer-pair')).toBeVisible();
  expect(outsideRequests).toEqual([]);
});

// A computer with data of its own (P12.9c): the owner can make it the backup computer, after
// typing REPLACE; pairing itself is in server/test/api/standby.test.js.
test('backup computer card: make this the backup computer asks for REPLACE first', async ({
  page,
  outsideRequests,
}) => {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  await page.goto('/server/backups');
  const card = page.getByTestId('backup-computer');
  await card.getByTestId('backup-computer-replace').click();
  await expect(card.getByRole('heading', { name: 'Make this the backup computer' })).toBeVisible();
  await expect(card.getByRole('alert')).toContainText('will be replaced');
  await card.getByLabel("Or type the main computer's address").fill('192.0.2.1');
  const pair = card.getByRole('button', { name: 'Pair', exact: true });
  await expect(pair).toBeDisabled();
  await card.getByLabel('Type REPLACE to go on').fill('REPLACE');
  await expect(pair).toBeEnabled();
  if (process.env.AXTIME_SHOTS) await card.screenshot({ path: process.env.AXTIME_SHOTS });
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card.getByTestId('backup-computer-replace')).toBeVisible();
  expect(outsideRequests).toEqual([]);
});
