// SPDX-License-Identifier: AGPL-3.0-only
// Announcements (iOS plan A6): written on the event page, on top of every screen of the event live,
// closed per device, and gone everywhere when removed.
import { ADMIN, CLUB } from './accounts.js';
import { expect, test } from './fixtures.js';

test('an announcement reaches open screens and can be closed and removed', async ({
  page,
  browser,
}, testInfo) => {
  const phone = testInfo.project.name === 'phone';
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  const api = page.request;
  const clubs = await (await api.get('/api/v1/clubs')).json();
  const clubId = clubs.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName).id;
  const { season } = await (
    await api.post(`/api/v1/clubs/${clubId}/seasons`, { data: { year: phone ? 2023 : 2022 } })
  ).json();
  const { event } = await (
    await api.post(`/api/v1/clubs/${clubId}/events`, {
      data: {
        seasonId: season.id,
        name: `Announced ${testInfo.project.name}`,
        date: phone ? '2023-05-02' : '2022-05-02',
        sessions: 1,
        runGroups: [
          { name: 'Red', color: '#cc2222' },
          { name: 'Blue', color: '#2244cc' },
        ],
      },
    })
  ).json();
  const base = `/c/${CLUB.shortName}/events/${event.id}`;

  // A visitor's results page and the paddock TV are open before anything is announced.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`${base}/results`);
  await expect(visitor.getByRole('heading', { name: 'Results' })).toBeVisible();
  const tv = await (await browser.newContext()).newPage();
  await tv.goto(`${base}/timer-display`);
  await expect(tv.getByTestId('timer-last')).toBeVisible();

  await page.goto(base);
  const card = page.getByTestId('announcements-card');
  await card.getByLabel('Message').fill('Head to grid');
  await card.getByLabel('For', { exact: true }).selectOption({ label: 'Blue' });
  await card.getByRole('button', { name: 'Announce' }).click();
  await expect(card.getByRole('listitem')).toContainText('Head to grid');

  for (const screen of [visitor, tv]) {
    await expect(screen.getByTestId('announcements')).toHaveCount(1);
    await expect(screen.getByTestId('announcements')).toContainText(/Blue.*Head to grid/);
  }
  await expect(tv.getByRole('button', { name: 'Close announcement' })).toHaveCount(0);

  // Closed here, it stays closed after a reload; the TV keeps it.
  await visitor.getByRole('button', { name: 'Close announcement' }).click();
  await expect(visitor.getByText('Head to grid')).toHaveCount(0);
  await visitor.goto(base);
  await expect(visitor.getByTestId('announcements-card')).toContainText('Head to grid');
  await expect(visitor.getByTestId('announcements').getByText('Head to grid')).toHaveCount(0);
  await expect(visitor.getByLabel('Message')).toHaveCount(0);

  // Moving on from the event page (the card there goes, the banner stays) keeps it live.
  await visitor.getByRole('link', { name: 'Live results' }).click();
  await expect(visitor.getByRole('heading', { name: 'Results', level: 1 })).toBeVisible();
  await card.getByLabel('Message').fill('Lunch at noon');
  await card.getByRole('button', { name: 'Announce' }).click();
  await expect(visitor.getByTestId('announcements')).toContainText('Lunch at noon');
  await visitor.goBack();

  await card.getByRole('button', { name: 'Remove: Head to grid' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(tv.getByText('Head to grid')).toHaveCount(0);
  await expect(visitor.getByTestId('announcements-card')).not.toContainText('Head to grid');
});
