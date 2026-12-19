// SPDX-License-Identifier: AGPL-3.0-only
// Club stats (phase-18 P18.4): an admin opens Stats from the club navigation, switches to a season
// and to two seasons side by side, and opens an event's stats from the table. A Time Keeper is
// refused.
import { ADMIN, CLUB } from './accounts.js';
import { expect, test } from './fixtures.js';

/** @param {import('@playwright/test').Page} page @param {string} username @param {string} password */
async function logIn(page, username, password) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
}

test('club stats: a season, two seasons side by side, then an event', async ({
  page,
  browser,
  outsideRequests,
}, testInfo) => {
  // Each device project runs against the same install, so each uses its own seasons and names.
  const phone = testInfo.project.name === 'phone';
  const [older, newer] = phone ? [2012, 2013] : [2010, 2011];
  const last = phone ? 'Clubphone' : 'Clubdesk';
  await logIn(page, ADMIN.username, ADMIN.password);

  const api = page.request;
  const clubs = await (await api.get('/api/v1/clubs')).json();
  const clubId = clubs.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName).id;

  /** An event in a season with entries, of which the first `drove` each finish one run. */
  async function anEvent(/** @type {number} */ year, /** @type {string} */ name, drove = 2) {
    let season = (await (await api.get(`/api/v1/clubs/${clubId}/seasons`)).json()).items.find(
      (/** @type {any} */ s) => s.year === year,
    );
    if (!season) {
      season = (
        await (await api.post(`/api/v1/clubs/${clubId}/seasons`, { data: { year } })).json()
      ).season;
      await api.put(`/api/v1/seasons/${season.id}/classes`, {
        data: {
          classes: [{ name: 'SS', paxClass: '', paxIndexE4: 8570, category: '', description: '' }],
        },
      });
    }
    const { event } = await (
      await api.post(`/api/v1/clubs/${clubId}/events`, {
        data: { seasonId: season.id, name, date: `${year}-05-0${drove + 1}`, sessions: 1 },
      })
    ).json();
    const people = ['Avery', 'Blake', 'Casey'];
    for (const [i, first] of people.entries()) {
      const added = await api.post(`/api/v1/events/${event.id}/participants`, {
        data: { firstName: first, lastName: last, carNumber: String(11 + i), className: 'SS' },
      });
      expect(added.status(), await added.text()).toBe(201);
    }
    for (let i = 0; i < drove; i++) {
      await api.post(`/api/v1/events/${event.id}/queue`, { data: { carNumber: String(11 + i) } });
      const done = await api.post(`/api/v1/events/${event.id}/finish`, {
        data: { rawMs: 45_000 + i * 1000 },
      });
      expect(done.status(), await done.text()).toBe(200);
    }
    return event;
  }
  await anEvent(older, `Spring ${last}`, 1);
  const event = await anEvent(newer, `Opener ${last}`, 2);

  await page.goto(`/c/${CLUB.shortName}/admin/members`);
  await page.getByRole('link', { name: 'Stats', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Club stats', level: 1 })).toBeVisible();
  await expect(page.getByTestId('stats-range')).toContainText('Last 12 months');

  // One season.
  await page.getByRole('button', { name: 'Season', exact: true }).click();
  await page.getByLabel('Season').selectOption(String(newer));
  await expect(page.getByTestId('stats-range')).toHaveText(`${newer} season`);
  const attendance = page.getByTestId('stats-attendance');
  await expect(
    attendance.getByTestId('stat-tile').filter({ hasText: 'Entries' }).first(),
  ).toContainText('3');
  await expect(attendance.getByTestId('stat-tile').filter({ hasText: 'No-shows' })).toContainText(
    '1',
  );
  await expect(attendance.getByTestId('line-chart')).toBeVisible();

  // Two seasons side by side.
  await page.goto(`/c/${CLUB.shortName}/stats?season=${newer}&compare=${older}`);
  await expect(page.getByTestId('stats-range')).toHaveText(`${newer} season against ${older}`);
  const compare = page.getByTestId('stats-compare');
  await expect(compare.getByRole('columnheader', { name: String(newer) })).toBeVisible();
  await expect(compare.getByRole('columnheader', { name: String(older) })).toBeVisible();
  await expect(compare.getByRole('row', { name: /^Entries 3 3/ })).toBeVisible();
  // The entries chart has a line per season, named in its legend.
  await expect(
    page
      .getByTestId('line-chart')
      .getByRole('listitem')
      .filter({ hasText: String(older) }),
  ).toBeVisible();

  // The event table as CSV, for the same seasons.
  const csvHref = await page.getByTestId('club-stats-csv').getAttribute('href');
  expect(csvHref).toContain(`season=${newer}&compare=${older}`);
  const csv = await page.request.get(csvHref ?? '');
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain(`Opener ${last}`);

  // The event table opens that event's stats.
  await page
    .getByTestId('stats-events')
    .getByRole('link', { name: `Opener ${last}` })
    .click();
  await expect(page).toHaveURL(`/c/${CLUB.shortName}/events/${event.id}/stats`);
  await expect(page.getByRole('heading', { name: 'Stats', level: 1 })).toBeVisible();

  // A Time Keeper has no Stats link and is refused the page.
  const username = `stats-keeper-${testInfo.project.name}`;
  const made = await api.post(`/api/v1/clubs/${clubId}/users`, {
    data: {
      username,
      role: 'time_keeper',
      password: 'keeper-password-e2e',
      mustChangePassword: false,
    },
  });
  expect([201, 409]).toContain(made.status());
  const other = await browser.newContext();
  const keeper = await other.newPage();
  await logIn(keeper, username, 'keeper-password-e2e');
  await keeper.goto(`/c/${CLUB.shortName}/stats`);
  await expect(keeper.getByRole('heading', { name: 'Not allowed' })).toBeVisible();
  await other.close();

  expect(outsideRequests).toEqual([]);
});
