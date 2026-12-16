// SPDX-License-Identifier: AGPL-3.0-only
// Car colors: a club admin adds a color to the club's list on Club settings, member car and entry
// pickers offer it, and screens show its swatch beside the car (registration, Car Queuer).
import { ADMIN, CLUB } from './accounts.js';
import { expect, test } from './fixtures.js';

/** Tomorrow as YYYY-MM-DD in local time. */
function tomorrow() {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('car colors: manage the list, pick a color, see its swatch', async ({ page }, testInfo) => {
  const phone = testInfo.project.name === 'phone';
  const year = phone ? 2037 : 2036;
  const last = phone ? 'Colphone' : 'Coldesk';

  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  // Club settings: the standard list, plus Teal. Both device projects add the same color to the
  // same club, so neither changes what the other sees.
  await page.goto(`/c/${CLUB.shortName}/admin/settings`);
  const card = page.getByTestId('car-colors');
  await expect(card.getByLabel('Color 1 name')).toHaveValue('White');
  const rows = card.locator('li');
  const count = await rows.count();
  const before = await (await page.request.get('/api/v1/clubs')).json();
  const listed = before.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName);
  if (!listed.carColors.some((/** @type {any} */ c) => c.name === 'Teal')) {
    await card.getByRole('button', { name: 'Add color' }).click();
    await expect(rows).toHaveCount(count + 1);
    await card.getByLabel(`Color ${count + 1} name`).fill('Teal');
    await card.getByLabel('Teal swatch').fill('#008080');
    await card.getByRole('button', { name: 'Save car colors' }).click();
    await expect(page.getByText('Car colors saved')).toBeVisible();
  }

  // A member's car: the picker offers the club's list, Teal included.
  await page.goto(`/c/${CLUB.shortName}/admin/members`);
  await page.getByRole('button', { name: 'New member' }).click();
  const dialog = page.getByRole('dialog', { name: 'New member' });
  await dialog.getByRole('button', { name: 'Add car' }).click();
  const picker = dialog.getByLabel('Car 1 color');
  await expect(picker.locator('option')).toContainText(['No color', 'White', 'Teal']);
  await picker.selectOption('Teal');
  await expect(picker).toHaveValue('Teal');
  await page.keyboard.press('Escape');

  const api = page.request;
  const clubs = await (await api.get('/api/v1/clubs')).json();
  const club = clubs.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName);
  expect(club.carColors).toContainEqual({ name: 'Teal', hex: '#008080' });

  const season = (
    await (await api.post(`/api/v1/clubs/${club.id}/seasons`, { data: { year } })).json()
  ).season;
  await api.put(`/api/v1/seasons/${season.id}/classes`, {
    data: {
      classes: [{ name: 'SS', paxClass: '', paxIndexE4: 8570, category: '', description: '' }],
    },
  });
  const event = (
    await (
      await api.post(`/api/v1/clubs/${club.id}/events`, {
        data: { seasonId: season.id, name: `Colors ${last}`, date: tomorrow(), sessions: 1 },
      })
    ).json()
  ).event;
  // Typed before the list existed, in another case: still matched to Teal.
  const typed = await api.post(`/api/v1/events/${event.id}/participants`, {
    data: {
      firstName: 'Avery',
      lastName: last,
      carNumber: '61',
      className: 'SS',
      carColor: 'teal',
    },
  });
  const avery = (await typed.json()).participant;
  const base = `/c/${CLUB.shortName}/events/${event.id}`;

  // Registration: the entry shows the swatch, and its edit form opens on Teal.
  await page.goto(`${base}/registration`);
  const row = page.locator('[data-car="61"]').first();
  const swatch = row.getByTestId('car-color').locator('.swatch');
  await expect(swatch).toHaveCSS('background-color', 'rgb(0, 128, 128)');
  // The edit form shows Teal but keeps the entry's own spelling until someone picks a color.
  await page.getByRole('button', { name: 'Edit car 61' }).click();
  const color = page.getByRole('dialog').getByLabel('Color', { exact: true });
  await expect(color).toHaveValue('teal');
  await expect(color.locator('option:checked')).toHaveText('Teal');
  await page.keyboard.press('Escape');

  // Car Queuer: the queued car says its color, with the swatch.
  await api.post(`/api/v1/events/${event.id}/queue`, { data: { participantId: avery.id } });
  await page.goto(`${base}/queue`);
  const queued = page.getByTestId('queue').locator('[data-car="61"]');
  await expect(queued.getByTestId('car-color')).toHaveText('Teal');
  await expect(queued.getByTestId('car-color').locator('.swatch')).toHaveCSS(
    'background-color',
    'rgb(0, 128, 128)',
  );
});
