// SPDX-License-Identifier: AGPL-3.0-only
import { ADMIN, CLUB } from './accounts.js';
import { expect, test } from './fixtures.js';

/** Notes every highlight a page plays, as "tag.class text". @param {import('@playwright/test').BrowserContext} context */
async function recordHighlights(context) {
  await context.addInitScript(() => {
    const seen = /** @type {string[]} */ ([]);
    /** @type {any} */ (window).highlights = seen;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (typeof options === 'object' && options.id === 'highlight') {
        const row = this.closest('li, tr') ?? this;
        const text = (row.textContent ?? '').replace(/\s+/g, ' ').trim();
        seen.push(`${this.matches('.place') ? 'place' : 'row'} ${text}`);
      }
      return animate.call(this, frames, options);
    };
  });
}
/** @param {import('@playwright/test').Page} page @returns {Promise<string[]>} */
const highlights = (page) => page.evaluate(() => /** @type {any} */ (window).highlights);
/** @param {import('@playwright/test').Page} page */
const forget = (page) =>
  page.evaluate(() => {
    /** @type {any} */ (window).highlights.length = 0;
  });

/** Tomorrow as YYYY-MM-DD in local time. */
function tomorrow() {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('what just changed is highlighted on every live screen, and nothing else is', async ({
  page,
  context,
}, testInfo) => {
  const year = testInfo.project.name === 'phone' ? 2018 : 2017;
  await recordHighlights(context);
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
      classes: [{ name: 'SS', paxClass: '', paxIndexE4: 8000, category: '', description: '' }],
    },
  });
  const { event } = await (
    await api.post(`/api/v1/clubs/${clubId}/events`, {
      data: { seasonId: season.id, name: `Highlight ${year}`, date: tomorrow(), sessions: 1 },
    })
  ).json();
  /** @type {Map<string, number>} */
  const ids = new Map();
  for (const [firstName, carNumber] of [
    ['Avery', '11'],
    ['Blake', '22'],
    ['Casey', '33'],
  ]) {
    const { participant } = await (
      await api.post(`/api/v1/events/${event.id}/participants`, {
        data: { firstName, lastName: 'Glow', carNumber, className: 'SS' },
      })
    ).json();
    ids.set(carNumber, participant.id);
  }
  /** @param {string} carNumber */
  const queue = (carNumber) =>
    api.post(`/api/v1/events/${event.id}/queue`, { data: { carNumber } });
  /** @param {number} rawMs */
  const finish = (rawMs) => api.post(`/api/v1/events/${event.id}/finish`, { data: { rawMs } });
  await queue('11');
  await finish(50000);
  await queue('33');
  await finish(52000);
  await queue('22');

  const base = `/c/${CLUB.shortName}/events/${event.id}`;
  /** Opens a screen in its own tab once it shows `ready`. @param {string} path @param {string | RegExp} ready */
  async function open(path, ready) {
    const tab = await context.newPage();
    await tab.goto(`${base}/${path}`);
    await expect(tab.locator('main')).toContainText(ready);
    return tab;
  }
  const screens = {
    results: await open('results?tab=overall', '52.000'),
    live: await open('results?view=live', 'Just finished'),
    runs: await open('runs', '52.000'),
    announcer: await open('announcer', '52.000'),
    onCourse: await open('on-course', '52.000'),
    chrono: await open('chrono', '52.000'),
    timerDisplay: await open('timer-display', '52.000'),
    points: await open('points', '52.000'),
    timeKeeper: await open('time-keeper', '52.000'),
    coneCounter: await open('cones', 'Blake'),
    rawTimes: await open('raw-times', '52.000'),
  };
  const desks = {
    queuer: await open('queue', 'Blake'),
    registration: await open('registration', 'Blake'),
    checkin: await open('check-in', 'Blake'),
    tech: await open('tech', 'Blake'),
  };
  // Opening a screen highlights nothing, nor does switching what it shows.
  await screens.results.getByRole('tab', { name: 'PAX' }).click();
  await screens.results.getByRole('tab', { name: 'Overall' }).click();
  await screens.results.waitForTimeout(500);
  for (const [name, tab] of Object.entries({ ...screens, ...desks })) {
    expect(await highlights(tab), name).toEqual([]);
  }

  // Blake takes the lead: every screen that shows runs or times points it out.
  await finish(49000);
  for (const [name, tab] of Object.entries(screens)) {
    await expect
      .poll(async () => (await highlights(tab)).join('\n'), { message: name })
      .toMatch(/49\.000|22/);
  }
  // On the results the driver's whole row, and only the place of those behind.
  const seen = await highlights(screens.results);
  expect(
    seen.filter((s) => s.startsWith('row') && /Glow/.test(s) && s.includes('Blake')),
  ).not.toEqual([]);
  expect(seen.some((s) => s.startsWith('place') && s.includes('Avery'))).toBe(true);
  expect(seen.some((s) => s.startsWith('row') && s.includes('Casey'))).toBe(false);
  // The tint goes away by itself.
  await expect
    .poll(() =>
      screens.results.evaluate(
        () => document.getAnimations().filter((a) => a.id === 'highlight').length,
      ),
    )
    .toBe(0);

  // A finish taken back within the two seconds: the earlier run it shows again isn't tinted.
  const last = screens.timerDisplay.getByTestId('timer-last');
  const tints = () =>
    last.evaluate((el) => el.getAnimations().filter((a) => a.id === 'highlight').length);
  await queue('22');
  await finish(48000);
  await expect.poll(tints, { intervals: [50] }).toBe(1);
  await api.post(`/api/v1/events/${event.id}/reset-finish`, { data: {} });
  await expect(last).toContainText('49.000');
  expect(await tints()).toBe(0);
  const { items: waiting } = await (
    await api.get(`/api/v1/events/${event.id}/runs?status=Q`)
  ).json();
  for (const q of waiting) await api.delete(`/api/v1/runs/${q.id}/queue`, { data: {} });
  await expect(desks.queuer.getByTestId('queue-line').locator('.row')).toHaveCount(0);
  await desks.queuer.waitForTimeout(300);
  await forget(desks.queuer);

  // A car joins the line; the car ahead of it isn't news.
  await queue('11');
  await expect.poll(async () => (await highlights(desks.queuer)).length).toBe(1);
  await forget(desks.queuer);
  await queue('33');
  await expect.poll(async () => (await highlights(desks.queuer)).join()).toMatch(/Casey/);
  expect((await highlights(desks.queuer)).join()).not.toMatch(/Avery/);

  // A tech pass shows at the desks that show it.
  await forget(desks.registration);
  await forget(desks.tech);
  await api.post(`/api/v1/participants/${ids.get('33')}/tech`, { data: { value: true } });
  for (const tab of [desks.registration, desks.tech]) {
    await expect.poll(async () => (await highlights(tab)).join()).toMatch(/Casey/);
    expect((await highlights(tab)).join()).not.toMatch(/Blake/);
  }
  expect(await highlights(desks.checkin)).toEqual([]);
});

test('with reduced motion the highlight shows without fading', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/dev/ui');
  await page.getByRole('button', { name: 'A faster run' }).click();
  const row = page.getByTestId('kit-changes').locator('[data-car="22"]');
  const frames = () =>
    row.evaluate((el) =>
      el
        .getAnimations()
        .flatMap((a) => /** @type {KeyframeEffect} */ (a.effect).getKeyframes())
        .map((f) => f.boxShadow),
    );
  await expect.poll(async () => (await frames()).length).toBe(2);
  const [first, last] = await frames();
  expect(first).toBe(last);
});
