// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { replayRecording } from '../../../server/src/replay/replayRecording.js';
import { ADMIN, CLUB } from './accounts.js';
import { expect, test } from './fixtures.js';

/** Today as YYYY-MM-DD in local time: only today's events are recorded. */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Event-day recording (phase-17 P17.6): the day's first change starts it, the event page shows
// it, a note goes in, and the anonymized copy downloads, holds no names and replays the same.
test('event-day recording: a note, and an anonymized copy that replays the same', async ({
  page,
}, testInfo) => {
  const phone = testInfo.project.name === 'phone';
  const year = phone ? 2033 : 2032;
  const last = phone ? 'Recphone' : 'Recdesk';
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();

  const api = page.request;
  const clubs = await (await api.get('/api/v1/clubs')).json();
  const clubId = clubs.items.find((/** @type {any} */ c) => c.shortName === CLUB.shortName).id;
  const season = (
    await (await api.post(`/api/v1/clubs/${clubId}/seasons`, { data: { year } })).json()
  ).season;
  await api.put(`/api/v1/seasons/${season.id}/classes`, {
    data: {
      classes: [{ name: 'SS', paxClass: '', paxIndexE4: 8570, category: '', description: '' }],
    },
  });
  const event = (
    await (
      await api.post(`/api/v1/clubs/${clubId}/events`, {
        data: { seasonId: season.id, name: `Recording ${last}`, date: today() },
      })
    ).json()
  ).event;
  // The day's first change starts the recording: a walk-up with personal details.
  const entry = await api.post(`/api/v1/events/${event.id}/participants`, {
    data: {
      createMember: true,
      firstName: 'Quincy',
      lastName: last,
      carNumber: '7',
      className: 'SS',
      notes: 'pays at the gate',
    },
  });
  expect(entry.status()).toBe(201);

  await page.goto(`/c/${CLUB.shortName}/events/${event.id}`);
  const card = page.getByTestId('event-recording');
  await expect(card.getByTestId('event-recording-now')).toBeVisible();
  await card.getByLabel('Note', { exact: true }).fill('Timer missed car 7');
  await card.getByTestId('event-recording-add-note').click();
  await expect(page.getByText('Note added to the recording')).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    card.getByTestId('event-recording-anonymized').first().click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^event-\d+-\d{4}-\d{2}-\d{2}-anonymized\.axtrec$/);
  const file = await download.path();
  const bytes = new Uint8Array(readFileSync(file));
  const zip = unzipSync(bytes);
  expect(JSON.parse(new TextDecoder().decode(zip['manifest.json'])).anonymized).toBe(true);
  const text = new TextDecoder().decode(zip['inputs.jsonl']);
  for (const secret of ['Quincy', last, 'pays at the gate', 'Timer missed']) {
    expect(text).not.toContain(secret);
  }
  const replay = await replayRecording(bytes);
  expect(replay.result).toBe('same');
});
