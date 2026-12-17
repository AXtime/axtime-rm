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

test('multi-day: add the next day, see the days, link and unlink in setup', async ({
  page,
  outsideRequests,
}, testInfo) => {
  const phone = testInfo.project.name === 'phone';
  const year = phone ? 2091 : 2090;
  const tag = phone ? 'Mdphone' : 'Mddesk';
  await logInAsAdmin(page);
  await page.goto(`/c/${CLUB.shortName}`);
  const api = page.request;
  const clubs = await (await api.get('/api/v1/clubs')).json();
  const clubId = clubs.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName).id;
  const season = (
    await (await api.post(`/api/v1/clubs/${clubId}/seasons`, { data: { year } })).json()
  ).season;
  const sat = (
    await (
      await api.post(`/api/v1/clubs/${clubId}/events`, {
        data: { seasonId: season.id, name: `Weekend ${tag}`, date: `${year}-05-02` },
      })
    ).json()
  ).event;

  await api.put(`/api/v1/seasons/${season.id}/classes`, {
    data: {
      classes: [
        { name: 'SS', paxClass: '', paxIndexE4: 8000, category: '', description: '' },
        { name: 'STR', paxClass: '', paxIndexE4: 8200, category: '', description: '' },
      ],
    },
  });
  for (const [firstName, carNumber] of [
    ['Avery', '11'],
    ['Blake', '22'],
  ]) {
    await api.post(`/api/v1/events/${sat.id}/participants`, {
      data: { firstName, lastName: tag, carNumber, className: 'SS', paid: true },
    });
  }

  await page.goto(`/c/${CLUB.shortName}/events/${sat.id}`);
  await page.getByRole('button', { name: 'Add next day' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add next day' });
  await expect(dialog.getByLabel('Name of the whole event')).toHaveValue(`Weekend ${tag}`);
  await expect(dialog.getByLabel('Next day’s name')).toHaveValue(`Weekend ${tag} Day 2`);
  await expect(dialog.getByLabel('Date')).toHaveValue(`${year}-05-03`);
  await expect(dialog.getByLabel(/Carry over this day’s 2 entries/)).toBeChecked();
  await dialog.getByRole('button', { name: 'Add day' }).click();

  await expect(page.getByRole('heading', { name: `Weekend ${tag} Day 2` })).toBeVisible();
  const sunId = Number(new URL(page.url()).pathname.split('/').at(-1));

  // Day 2's registration shows each entry's day 1 entry; a class change is flagged.
  await page.goto(`/c/${CLUB.shortName}/events/${sunId}/registration`);
  const avery = page.locator('tr[data-car="11"]');
  await expect(avery.getByTestId('previous-day')).toContainText('Day 1: #11 · SS');
  await avery.getByLabel('Class for car 11').selectOption('STR');
  await expect(avery.getByTestId('previous-day')).toContainText('Class changed');
  // A new driver here wasn't at day 1.
  await api.post(`/api/v1/events/${sunId}/participants`, {
    data: { firstName: 'Casey', lastName: tag, carNumber: '33', className: 'SS' },
  });
  await expect(page.locator('tr[data-car="33"]').getByTestId('previous-day')).toContainText(
    'Not at day 1',
  );
  // Link Casey to Blake's day 1 entry by hand: Blake's own day 2 entry is let go first.
  await page.locator('tr[data-car="22"]').getByRole('button', { name: 'Edit car 22' }).click();
  await page
    .getByLabel(`Same driver at Weekend ${tag}`)
    .selectOption({ label: 'Not at Weekend ' + tag });
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('tr[data-car="22"]').getByTestId('previous-day')).toContainText(
    'Not at day 1',
  );
  await page.locator('tr[data-car="33"]').getByRole('button', { name: 'Edit car 33' }).click();
  await page
    .getByLabel(`Same driver at Weekend ${tag}`)
    .selectOption({ label: `#22 Blake ${tag} (SS)` });
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('tr[data-car="33"]').getByTestId('previous-day')).toContainText(
    'Day 1: #22 · SS',
  );

  // Time runs on both days. Day 2 now: Avery (changed class), Blake (not linked), Casey (Blake's
  // day 1 entry). Combined: Avery 50 + 45 = 95, Casey 49 + 47 = 96, Blake only day 2.
  /** @param {number} eventId @param {string} carNumber @param {number} rawMs */
  const timeRun = async (eventId, carNumber, rawMs) => {
    expect((await api.post(`/api/v1/events/${eventId}/queue`, { data: { carNumber } })).ok()).toBe(
      true,
    );
    expect((await api.post(`/api/v1/events/${eventId}/finish`, { data: { rawMs } })).ok()).toBe(
      true,
    );
  };
  await timeRun(sat.id, '11', 50_000);
  await timeRun(sat.id, '22', 49_000);
  await timeRun(sunId, '11', 45_000);
  await timeRun(sunId, '33', 47_000);
  await timeRun(sunId, '22', 44_000);
  await page.goto(`/c/${CLUB.shortName}/events/${sunId}/results`);
  await expect(page.getByTestId('multi-day-banner')).toContainText(`Day 2 of Weekend ${tag}`);
  // Day 2 opens on the combined board.
  await expect(page.getByRole('tab', { name: 'Combined', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const rows = page.getByTestId('combined-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('#11');
  await expect(rows.nth(0)).toContainText('1:35.000');
  await expect(rows.nth(0)).toContainText('Changed class');
  await expect(rows.nth(1)).toContainText('#33');
  await expect(rows.nth(1)).toContainText('+1.000');
  await expect(rows.nth(2)).toContainText('#22');
  // A correction on day 1 (3 cones on Avery's run, 2 s each) reaches day 2's board by itself.
  const satRuns = (await (await api.get(`/api/v1/events/${sat.id}/runs?status=F`)).json()).items;
  const averyRun = satRuns.find((/** @type {any} */ r) => r.rawMs === 50_000);
  expect(
    (await api.put(`/api/v1/runs/${averyRun.id}/cones`, { data: { station: 0, cones: 3 } })).ok(),
  ).toBe(true);
  await expect(rows.nth(0)).toContainText('#33');
  await expect(rows.nth(1)).toContainText('#11');
  await expect(rows.nth(1)).toContainText('1:41.000');
  // Day 1 links to the combined board.
  await page.goto(`/c/${CLUB.shortName}/events/${sat.id}/results`);
  await page
    .getByTestId('multi-day-banner')
    .getByRole('link', { name: /Combined results/ })
    .click();
  await expect(page.getByTestId('combined-table')).toBeVisible();

  await page.goto(`/c/${CLUB.shortName}/events/${sunId}`);
  const days = page.getByTestId('multi-day');
  await expect(days).toContainText(`Day 2 of Weekend ${tag}`);
  await days.getByRole('link', { name: /Day 1/ }).click();
  await expect(page.getByRole('heading', { name: `Weekend ${tag}`, exact: true })).toBeVisible();
  await expect(page.getByTestId('multi-day')).toContainText(`Day 1 of Weekend ${tag}`);
  // Only the last day adds another.
  await expect(page.getByRole('button', { name: 'Add next day' })).toHaveCount(0);

  // Season points: once from the combined results by default, or each day on its own.
  await page.goto(`/c/${CLUB.shortName}/events/${sunId}/setup`);
  const rules = page.getByTestId('multi-day-rules');
  await expect(rules).toContainText('one points event');
  await rules.getByLabel('Season points').selectOption('each_day');
  await expect(rules).toContainText('Every day is its own points event');
  await rules.getByLabel('Season points').selectOption('combined');
  await expect(rules).toContainText('one points event');

  // A day made on its own is linked in setup, then unlinked.
  const mon = (
    await (
      await api.post(`/api/v1/clubs/${clubId}/events`, {
        data: { seasonId: season.id, name: `Monday ${tag}`, date: `${year}-05-04` },
      })
    ).json()
  ).event;
  await page.goto(`/c/${CLUB.shortName}/events/${mon.id}/setup`);
  const card = page.getByTestId('multi-day-card');
  await expect(card.getByLabel('Next day after')).toBeVisible();
  await card.getByRole('button', { name: 'Link as next day' }).click();
  await expect(card).toContainText('Day 3 of 3');
  await expect(card.getByTestId('multi-day-not-yet')).toBeVisible();
  await card.getByRole('button', { name: 'Unlink this day' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Unlink day' }).click();
  await expect(card.getByRole('button', { name: 'Link as next day' })).toBeVisible();

  // An open results page follows a link or unlink: the combined tabs come and go.
  await page.goto(`/c/${CLUB.shortName}/events/${mon.id}/results`);
  const combinedTab = page.getByRole('tab', { name: 'Combined', exact: true });
  await expect(page.getByTestId('updated')).toContainText('Updated');
  await expect(combinedTab).toHaveCount(0);
  expect(
    (
      await api.post(`/api/v1/events/${mon.id}/multi-day`, { data: { previousEventId: sunId } })
    ).ok(),
  ).toBe(true);
  await expect(combinedTab).toBeVisible();
  expect((await api.delete(`/api/v1/events/${mon.id}/multi-day`, { data: {} })).ok()).toBe(true);
  await expect(combinedTab).toHaveCount(0);

  expect(outsideRequests).toEqual([]);
});

test('multi-day: the rest of the screens (announcer, lists, day 1 rows, printout, points)', async ({
  page,
  outsideRequests,
}, testInfo) => {
  const phone = testInfo.project.name === 'phone';
  const year = phone ? 2035 : 2034;
  const tag = phone ? 'Mdbphone' : 'Mdbdesk';
  await logInAsAdmin(page);
  await page.goto(`/c/${CLUB.shortName}`);
  const api = page.request;
  const clubs = await (await api.get('/api/v1/clubs')).json();
  const clubId = clubs.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName).id;
  const season = (
    await (await api.post(`/api/v1/clubs/${clubId}/seasons`, { data: { year } })).json()
  ).season;
  await api.put(`/api/v1/seasons/${season.id}/classes`, {
    data: {
      classes: [{ name: 'SS', paxClass: '', paxIndexE4: 8000, category: '', description: '' }],
    },
  });
  await api.put(`/api/v1/seasons/${season.id}/points-tables`, {
    data: { class: [100, 90, 80], pax: [100, 90, 80] },
  });
  const sat = (
    await (
      await api.post(`/api/v1/clubs/${clubId}/events`, {
        data: { seasonId: season.id, name: `Double ${tag}`, date: `${year}-06-06` },
      })
    ).json()
  ).event;
  for (const [firstName, carNumber] of [
    ['Avery', '11'],
    ['Blake', '22'],
  ]) {
    await api.post(`/api/v1/events/${sat.id}/participants`, {
      data: { firstName, lastName: tag, carNumber, className: 'SS', paid: true },
    });
  }
  const sun = (
    await (
      await api.post(`/api/v1/events/${sat.id}/next-day`, {
        data: { name: `Double ${tag} Sunday`, carryEntries: true },
      })
    ).json()
  ).event;
  /** @param {number} eventId @param {string} carNumber @param {number} rawMs */
  const timeRun = async (eventId, carNumber, rawMs) => {
    expect((await api.post(`/api/v1/events/${eventId}/queue`, { data: { carNumber } })).ok()).toBe(
      true,
    );
    expect((await api.post(`/api/v1/events/${eventId}/finish`, { data: { rawMs } })).ok()).toBe(
      true,
    );
  };
  // Saturday: Avery 50, Blake 49. Sunday: Blake 47 (96 in all), then Avery 45 (95): Avery leads.
  await timeRun(sat.id, '11', 50_000);
  await timeRun(sat.id, '22', 49_000);
  await timeRun(sun.id, '22', 47_000);
  await timeRun(sun.id, '11', 47_500);
  await timeRun(sun.id, '11', 45_000);

  // The announcer says what the last finish did for the combined results.
  await page.goto(`/c/${CLUB.shortName}/events/${sun.id}/announcer`);
  const last = page.getByTestId('announcer-last');
  await expect(last.getByTestId('combined-fact')).toContainText('Combined P1 in SS');
  await expect(last.getByTestId('combined-fact').getByLabel('up 1')).toBeVisible();
  await expect(page.getByTestId('announcer-ttod')).toContainText('Combined top time');
  // Its class dialog switches to the combined standings.
  await page.getByTestId('announcer-classes').getByRole('button', { name: /SS/ }).click();
  const dialog = page.getByRole('dialog', { name: 'SS standings' });
  await dialog.getByRole('button', { name: 'Combined' }).click();
  await expect(dialog.getByTestId('combined-row')).toHaveCount(2);
  await expect(dialog.getByTestId('combined-row').first()).toContainText('#11');
  await dialog.getByRole('button', { name: 'Close' }).click();

  // The club's event list shows the two days on one row.
  await page.goto(`/c/${CLUB.shortName}`);
  const group = page.getByTestId('day-group').filter({ hasText: `Double ${tag}` });
  await expect(group).toHaveCount(1);
  await expect(group.getByRole('link', { name: 'Day 1' })).toBeVisible();
  await expect(group.getByRole('link', { name: 'Day 2' })).toBeVisible();

  // Day 1's rows say where each driver stands after Sunday.
  await page.goto(`/c/${CLUB.shortName}/events/${sat.id}/results?tab=overall`);
  await page.locator('li[data-car="11"] button.who').click();
  await expect(page.getByTestId('combined-rank')).toContainText(
    `Combined after Double ${tag} Sunday: P1 overall`,
  );

  // Day 2's results page shows combined top times on the combined tabs.
  await page.goto(`/c/${CLUB.shortName}/events/${sun.id}/results`);
  await expect(page.getByTestId('combined-ttod')).toContainText('Combined top time');

  // The printout leads with the combined results.
  await page.goto(`/c/${CLUB.shortName}/events/${sun.id}/results/print`);
  await expect(page.getByTestId('print-combined')).toContainText(`Combined results: Double ${tag}`);
  await expect(
    page.getByTestId('print-combined-overall').locator('tbody tr').first(),
  ).toContainText('#11');
  await expect(page.getByTestId('print-combined-ttod')).toContainText('Combined top time');

  // Points: Sunday scores the weekend once from the combined places; Saturday says so.
  await page.goto(`/c/${CLUB.shortName}/events/${sun.id}/points`);
  await expect(page.getByTestId('points-combined')).toBeVisible();
  const firstRow = page.locator('table.board[data-class="SS"] tbody tr').first();
  await expect(firstRow).toContainText('#11');
  await expect(firstRow).toContainText('100');
  await page.goto(`/c/${CLUB.shortName}/events/${sat.id}/points`);
  await expect(page.getByTestId('points-part-of')).toContainText(`Counts as part of Double ${tag}`);
  // Saturday's setup locks its points switch.
  await page.goto(`/c/${CLUB.shortName}/events/${sat.id}/setup`);
  await expect(page.getByTestId('points-note')).toContainText(`Counts as part of Double ${tag}`);
  await expect(page.getByLabel('Counts for season points')).toBeDisabled();

  expect(outsideRequests).toEqual([]);
});
