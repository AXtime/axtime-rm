// SPDX-License-Identifier: AGPL-3.0-only
import { tinyJpeg } from '../../../server/test/helpers/jpeg.js';
import { ADMIN } from './accounts.js';
import { expect, test } from './fixtures.js';

/** @param {import('@playwright/test').Page} page */
async function logInAsAdmin(page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
}

test('tech takes a car photo; it shows on the car and in the entry list', async ({
  page,
  outsideRequests,
}) => {
  const year = 2060;
  await logInAsAdmin(page);
  const api = page.request;
  // A club of its own with photos on (the project runs after the specs that expect one club).
  const shortName = 'photo-club';
  const club = (
    await (
      await api.post('/api/v1/clubs', { data: { name: `Photos ${shortName}`, shortName } })
    ).json()
  ).club;
  const clubId = club.id;
  await api.patch(`/api/v1/clubs/${clubId}`, { data: { photos: { enabled: true } } });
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
        data: { seasonId: season.id, name: `Photos ${year}`, date: `${year}-06-01` },
      })
    ).json()
  ).event;
  // A member, so the photo can be kept for their car next time (P13.3).
  const member = (
    await (
      await api.post(`/api/v1/clubs/${clubId}/members`, {
        data: {
          firstName: 'Casey',
          lastName: 'Photo',
          cars: [{ year: 2019, make: 'Mazda', model: 'MX-5', color: 'Red', description: '' }],
        },
      })
    ).json()
  ).member;
  await api.post(`/api/v1/events/${event.id}/participants`, {
    data: { memberId: member.id, carNumber: '42', className: 'SS' },
  });

  await page.goto(`/c/${shortName}/events/${event.id}`);
  await page.getByRole('link', { name: 'Tech Inspector' }).click();
  const car = page.locator('li[data-car="42"]');
  await expect(car.getByRole('button', { name: 'Take a photo of car 42' })).toBeVisible();

  // The camera gives the browser a picture; the page makes the copies and sends them.
  await car.getByTestId('car-photo-input').setInputFiles({
    name: 'car.jpg',
    mimeType: 'image/jpeg',
    buffer: tinyJpeg(),
  });
  await expect(page.getByTestId('toasts')).toContainText('Saved the photo of car 42');
  const thumb = car.getByRole('button', { name: 'Photo of car 42, show larger' });
  await expect(thumb).toBeVisible();
  await expect(thumb.locator('img')).toHaveJSProperty('complete', true);
  expect(
    await thumb
      .locator('img')
      .evaluate((img) => /** @type {HTMLImageElement} */ (img).naturalWidth),
  ).toBeGreaterThan(0);

  await thumb.click();
  const view = page.getByRole('dialog', { name: 'Car 42' });
  await expect(view.getByRole('img', { name: 'Photo of car 42' })).toBeVisible();
  await expect(view.getByRole('button', { name: 'Retake' })).toBeVisible();
  await view.getByRole('button', { name: 'Use for this car next time' }).click();
  await expect(page.getByTestId('toasts')).toContainText('Saved for car 42 next time');
  await view.getByRole('button', { name: 'Close' }).click();
  await expect(view).toBeHidden();
  const saved = await (await api.get(`/api/v1/members/${member.id}`)).json();
  expect(saved.member.cars[0].photoId).not.toBeNull();

  // The Cone Counter tile of a queued car shows its photo, to help spot it on course.
  const entryId = (await (await api.get(`/api/v1/events/${event.id}/participants`)).json()).items[0]
    .id;
  expect(
    (await api.post(`/api/v1/events/${event.id}/queue`, { data: { participantId: entryId } })).ok(),
  ).toBe(true);
  await page.goto(`/c/${shortName}/events/${event.id}/cones`);
  await expect(
    page.getByTestId('cone-boxes').locator('li[data-car="42"]').getByTestId('photo-thumb'),
  ).toBeVisible();
  // ...unless the club keeps photos off the event screens.
  await api.patch(`/api/v1/clubs/${clubId}`, { data: { photos: { showOnScreens: false } } });
  await page.reload();
  await expect(page.getByTestId('cone-boxes').locator('li[data-car="42"]')).toBeVisible();
  await expect(page.getByTestId('photo-thumb')).toHaveCount(0);
  await api.patch(`/api/v1/clubs/${clubId}`, { data: { photos: { showOnScreens: true } } });

  // Anyone's entry list carries the photo while the driver hasn't opted out.
  const publicList = await (
    await page.context().request.get(`/api/v1/events/${event.id}/participants`)
  ).json();
  expect(publicList.items[0].vehiclePhotoId).not.toBeNull();

  // The member page removes the saved photo, after asking.
  await page.goto(`/c/${shortName}/admin/members/${member.id}`);
  await page.getByRole('button', { name: 'Photo of car 1, show larger' }).click();
  await page
    .getByRole('dialog', { name: 'Photo of car 1' })
    .getByRole('button', { name: 'Remove' })
    .click();
  await page
    .getByRole('dialog', { name: /Remove the photo/ })
    .getByRole('button', { name: 'Remove photo' })
    .click();
  await expect(page.getByTestId('toasts')).toContainText('Photo removed');
  const cleared = await (await api.get(`/api/v1/members/${member.id}`)).json();
  expect(cleared.member.cars[0].photoId).toBeNull();
  await expect(page.getByText('Unsaved changes')).toBeHidden();

  // ...and takes a new one straight onto the car, for their next entry (Chris, 2026-12-16).
  await page.getByTestId('member-car-photo-input').setInputFiles({
    name: 'car.jpg',
    mimeType: 'image/jpeg',
    buffer: tinyJpeg(),
  });
  await expect(page.getByTestId('toasts')).toContainText('Saved the photo of car 1');
  await expect(page.getByRole('button', { name: 'Photo of car 1, show larger' })).toBeVisible();
  await expect(page.getByText('Unsaved changes')).toBeHidden();
  const retaken = await (await api.get(`/api/v1/members/${member.id}`)).json();
  expect(retaken.member.cars[0].photoId).not.toBeNull();
  // A car added in the form gets a photo once the member is saved.
  await page.getByRole('button', { name: 'Add car' }).click();
  await expect(page.getByRole('button', { name: /Add a photo of car 2/ })).toBeDisabled();
  expect(outsideRequests).toEqual([]);
});

test('someone at the event sends a photo from the upload page; it waits for approval', async ({
  page,
  outsideRequests,
}) => {
  await logInAsAdmin(page);
  const api = page.request;
  const shortName = 'photo-upload-club';
  const club = (
    await (await api.post('/api/v1/clubs', { data: { name: 'Photo uploads', shortName } })).json()
  ).club;
  await api.patch(`/api/v1/clubs/${club.id}`, { data: { photos: { enabled: true } } });
  const year = new Date().getFullYear();
  const season = (
    await (await api.post(`/api/v1/clubs/${club.id}/seasons`, { data: { year } })).json()
  ).season;
  await api.put(`/api/v1/seasons/${season.id}/classes`, {
    data: {
      classes: [{ name: 'SS', paxClass: '', paxIndexE4: 8570, category: '', description: '' }],
    },
  });
  // Visitors without a role send photos on the event's day only.
  const now = new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const event = (
    await (
      await api.post(`/api/v1/clubs/${club.id}/events`, {
        data: { seasonId: season.id, name: 'Photo day', date: today },
      })
    ).json()
  ).event;
  await api.post(`/api/v1/events/${event.id}/participants`, {
    data: { firstName: 'Robin', lastName: 'Lens', carNumber: '42', className: 'SS' },
  });
  // From here on, a visitor's phone.
  await page.context().clearCookies();

  await page.goto(`/c/${shortName}/events/${event.id}`);
  await page.getByRole('link', { name: 'Send photos' }).click();
  await expect(page.getByRole('heading', { name: 'Send photos' })).toBeVisible();
  await page.getByLabel('Cars in the photo').fill('42');
  await page.getByRole('button', { name: '42 · SS' }).click();
  await expect(page.getByTestId('photo-cars')).toContainText('42 · SS');

  await page.getByRole('button', { name: 'Choose photos' }).click();
  await expect(page.getByText('Tick the box first')).toBeVisible();
  await page.getByTestId('photo-consent').check();
  await page.getByTestId('photo-upload-input').setInputFiles({
    name: 'turn-3.jpg',
    mimeType: 'image/jpeg',
    buffer: tinyJpeg(),
  });
  await expect(page.getByTestId('photo-queue')).toContainText('Sent');
  const mine = page.getByTestId('my-photos');
  await expect(mine).toContainText('Waiting for approval');
  await expect(mine.locator('img')).toHaveJSProperty('complete', true);

  // Nobody else sees it until an approver does.
  const gallery = await (
    await page.request.fetch(`/api/v1/events/${event.id}/photos`, {
      headers: { cookie: '' },
    })
  ).json();
  expect(gallery.items).toEqual([]);

  // An admin approves it (P13.5); it shows on the event's Photos page, also by car.
  await page.context().clearCookies();
  await logInAsAdmin(page);
  await page.goto(`/c/${shortName}/events/${event.id}`);
  await page.getByRole('link', { name: 'Check photos' }).click();
  const grid = page.getByTestId('review-grid');
  await expect(grid.locator('li')).toHaveCount(1);
  await grid.getByRole('checkbox').check();
  await page.getByTestId('approve-picked').click();
  await expect(page.getByTestId('toasts')).toContainText('Photo approved');
  await expect(page.getByText('Nothing waiting')).toBeVisible();

  // The photo download (P13.6) is a zip named for the event.
  const downloading = page.waitForEvent('download');
  await page.getByTestId('download-photos').click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/-photos\.zip$/);

  await page.goto(`/c/${shortName}/events/${event.id}/photos`);
  const tiles = page.getByTestId('gallery').locator('li');
  await expect(tiles).toHaveCount(1);
  await tiles.first().getByRole('button').click();
  const viewer = page.getByRole('dialog', { name: 'Photo of car 42' });
  await expect(viewer.getByTestId('photo-viewer-img')).toBeVisible();
  await expect(viewer).toContainText('#42 SS');
  // The viewer closes with its Close button, Back (the photo is in the address) and a tap
  // outside, so a phone needs no Escape key.
  await expect(page).toHaveURL(/[?&]photo=\d+/);
  await viewer.getByRole('button', { name: 'Close' }).click();
  await expect(viewer).toBeHidden();
  await expect(page).not.toHaveURL(/photo=/);
  await tiles.first().getByRole('button').click();
  await expect(viewer).toBeVisible();
  await page.goBack();
  await expect(viewer).toBeHidden();
  await expect(page).toHaveURL(/\/photos$/);
  await tiles.first().getByRole('button').click();
  await expect(viewer).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(viewer).toBeHidden();
  await page.getByLabel('Car number').fill('42');
  await page.getByRole('button', { name: '42 · SS' }).click();
  await expect(page.getByTestId('photo-filter')).toContainText('#42 SS');
  await expect(page.getByTestId('gallery').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('gallery-count')).toHaveText('1 photo of #42');
  // A number with no car says so; Enter picks the one car that matches.
  await page.getByRole('button', { name: 'Show every photo' }).click();
  await expect(page.getByTestId('gallery-count')).toHaveText('1 photo');
  await page.getByLabel('Car number').fill('999');
  await expect(page.getByText('No car #999 at this event.')).toBeVisible();
  await page.getByLabel('Car number').fill('42');
  await page.getByLabel('Car number').press('Enter');
  await expect(page.getByTestId('photo-filter')).toContainText('#42 SS');
  expect(outsideRequests).toEqual([]);
});
