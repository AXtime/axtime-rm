// SPDX-License-Identifier: AGPL-3.0-only
// Event stats (phase-18 P18.2): an admin opens Stats from the event bar, sees the entries, and the
// numbers follow the runs as they finish.
import { ADMIN, CLUB } from './accounts.js';
import { expect, test } from './fixtures.js';

/** Tomorrow as YYYY-MM-DD in local time, so the event isn't over (the page says "Live"). */
function tomorrow() {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('event stats: entries, then runs as they finish', async ({
  page,
  outsideRequests,
}, testInfo) => {
  const phone = testInfo.project.name === 'phone';
  const year = phone ? 2031 : 2030;
  const last = phone ? 'Statphone' : 'Statdesk';
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  const api = page.request;
  const clubs = await (await api.get('/api/v1/clubs')).json();
  const clubId = clubs.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName).id;
  const { season } = await (
    await api.post(`/api/v1/clubs/${clubId}/seasons`, { data: { year } })
  ).json();
  await api.put(`/api/v1/seasons/${season.id}/classes`, {
    data: {
      classes: [
        { name: 'SS', paxClass: '', paxIndexE4: 8570, category: '', description: '' },
        { name: 'STR', paxClass: '', paxIndexE4: 8300, category: '', description: '' },
      ],
    },
  });
  const { event } = await (
    await api.post(`/api/v1/clubs/${clubId}/events`, {
      data: { seasonId: season.id, name: `Numbers ${last}`, date: tomorrow(), sessions: 1 },
    })
  ).json();
  for (const [first, number, className] of [
    ['Avery', '11', 'SS'],
    ['Blake', '22', 'STR'],
    ['Casey', '33', 'STR'],
  ]) {
    await api.post(`/api/v1/events/${event.id}/participants`, {
      data: { firstName: first, lastName: last, carNumber: number, className },
    });
  }

  const base = `/c/${CLUB.shortName}/events/${event.id}`;
  await page.goto(base);
  await page.getByRole('link', { name: /^Stats/ }).click();
  await expect(page.getByRole('heading', { name: 'Stats', level: 1 })).toBeVisible();
  await expect(page.getByTestId('stats-status')).toContainText('Live');

  const people = page.getByTestId('stats-people');
  await expect(people.getByTestId('stat-tile').filter({ hasText: 'Entries' })).toContainText('3');
  await expect(people.getByTestId('stat-tile').filter({ hasText: 'No runs yet' })).toContainText(
    '3',
  );
  await expect(people.getByRole('list', { name: 'Entries per class' })).toContainText('STR');
  await expect(page.getByTestId('stats-runs')).toContainText('No runs yet.');

  // Two runs finish: the page follows within its refresh window.
  for (const [carNumber, rawMs] of [
    ['11', 45_123],
    ['22', 47_000],
  ]) {
    const queued = await api.post(`/api/v1/events/${event.id}/queue`, { data: { carNumber } });
    expect(queued.status(), await queued.text()).toBe(201);
    const finished = await api.post(`/api/v1/events/${event.id}/finish`, { data: { rawMs } });
    expect(finished.status(), await finished.text()).toBe(200);
  }
  const runs = page.getByTestId('stats-runs');
  await expect(runs.getByTestId('stat-tile').filter({ hasText: 'Runs' }).first()).toContainText(
    '2',
    { timeout: 15_000 },
  );
  await expect(people.getByTestId('stat-tile').filter({ hasText: 'No runs yet' })).toContainText(
    '1',
  );
  await expect(page.getByTestId('stats-times')).toContainText('45.123');
  await expect(page.getByTestId('stats-heat-1').getByTestId('timeline')).toBeVisible();
  // The CSV download and the printable report, which leaves names off until asked.
  const csv = await page.request.get(
    (await page.getByRole('link', { name: 'CSV' }).getAttribute('href')) ?? '',
  );
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain('people,entries,3');
  await page.getByRole('link', { name: 'Print report' }).click();
  await expect(page.getByRole('heading', { name: `Numbers ${last}: event report` })).toBeVisible();
  await expect(page.getByTestId('print-times')).toContainText('45.123');
  await expect(page.getByTestId('print-times')).not.toContainText('Avery');
  await expect(page.getByTestId('print-names')).toHaveCount(0);
  await page.getByTestId('include-names').check();
  await expect(page.getByTestId('print-times')).toContainText('Avery');
  await expect(page.getByTestId('print-names')).toContainText(`Casey ${last}`);

  // The race-day screens' event bar has a Stats tab for admins.
  await page.goto(`${base}/time-keeper`);
  await expect(page.getByTestId('event-bar').getByRole('link', { name: 'Stats' })).toHaveCount(1);
  expect(outsideRequests).toEqual([]);
});
