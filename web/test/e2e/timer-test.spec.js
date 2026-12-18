// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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

test('timer test: review a recording, download its zip, and send needs the box ticked', async ({
  page,
}) => {
  // A recording as the guided test leaves it.
  const dir = path.join(/** @type {string} */ (process.env.AXTIME_E2E_DATA_DIR), 'captures');
  mkdirSync(dir, { recursive: true });
  const name = 'cap-20261216-010203-jacircuits-chrono.axtcap';
  writeFileSync(
    path.join(dir, name),
    `${JSON.stringify({ format: 2, device: 'jacircuits-chrono', baud: 9600, splits: 0, capturedAt: '2026-12-16T01:02:03.000Z' })}\n{"t":5,"b":"QTEwMDAwMA0K"}\n`,
  );
  writeFileSync(
    path.join(dir, name.replace('.axtcap', '.report.json')),
    JSON.stringify({
      durationMs: 5,
      line: { bytes: 9, unreadable: 0, portClosed: 0, endings: { crlf: 1, cr: 0, lf: 0 } },
      steps: { matched: 2, mismatch: 1, recorded: 0, skipped: 0 },
      display: { readings: 1, agree: 1, maxDiffMs: 0 },
    }),
  );

  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
  await page.goto('/timer-test');
  await page.getByTestId(`timer-test-review-${name}`).click();
  const review = page.getByTestId('timer-test-review');
  // In a dialog, on screen: below the form it was out of sight and the button seemed dead.
  await expect(review).toBeInViewport();
  await expect(review.getByTestId('timer-test-review-report')).toContainText(
    '2 as expected, 1 not',
  );
  const zip = await page.request.get(
    `/api/v1/timer-test/recordings/${encodeURIComponent(name)}/zip`,
  );
  expect(zip.headers()['content-type']).toBe('application/zip');
  // Not connected to the club on live.axti.me: Download and email, with the mail filled in.
  const byEmail = review.getByTestId('send-by-email');
  await expect(byEmail).toContainText('Only an RM connected to your club');
  await expect(byEmail.getByRole('link', { name: 'captures@axti.me' })).toHaveAttribute(
    'href',
    /^mailto:captures@axti\.me\?subject=.*cap-20261216-010203-jacircuits-chrono\.zip/,
  );
  await expect(review.getByTestId('download-and-email')).toHaveAttribute('download', '');
  await expect(review.getByTestId('timer-test-send')).toHaveCount(0);

  // With the club's key saved, Send to AXti.me needs the box ticked.
  const clubs = await (await page.request.get('/api/v1/clubs')).json();
  const clubId = clubs.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName).id;
  const setKey = (/** @type {string | null} */ key) =>
    page.request.put(`/api/v1/clubs/${clubId}/sync`, { data: { key } });
  expect((await setKey('e2e-club-key-0000000001')).status()).toBe(200);
  try {
    await page.getByRole('button', { name: 'Close' }).click();
    await page.reload();
    await page.getByTestId(`timer-test-review-${name}`).click();
    await expect(review.getByTestId('timer-test-send')).toBeDisabled();
    await review.getByTestId('timer-test-consent').check();
    // e2e's live.axti.me is a closed port: the page says so and offers the zip.
    await review.getByTestId('timer-test-send').click();
    await expect(review.getByRole('alert')).toContainText('can’t be reached');
    await expect(review.getByTestId('timer-test-zip')).toBeVisible();
  } finally {
    await setKey(null);
  }
});
