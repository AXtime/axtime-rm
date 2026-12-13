// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { photoDownloadEntries, photoDownloadName } from '../../../src/domain/photos/download.js';

const CREATED = Date.UTC(2026, 5, 1);
const TAKEN = Date.UTC(2026, 4, 31, 12);

/** @param {Partial<import('../../../src/db/repos/photos.js').Photo>} fields */
const aPhoto = (fields) =>
  /** @type {import('../../../src/db/repos/photos.js').Photo} */ ({
    kind: 'event',
    status: 'approved',
    displayFile: `7/${fields.id}-d.jpg`,
    originalFile: `7/${fields.id}-o.jpg`,
    credit: '',
    takenAt: null,
    createdAt: CREATED,
    ...fields,
  });

test('approved event photos and current car photos, originals falling back to display', () => {
  const eventPhotos = [
    aPhoto({ id: 9, credit: 'Ana Ñúñez / club', takenAt: TAKEN }),
    aPhoto({ id: 3, originalFile: null }),
    aPhoto({ id: 4, status: 'waiting' }),
    aPhoto({ id: 5, status: 'hidden' }),
    aPhoto({ id: 6, displayFile: null, originalFile: null }),
    aPhoto({ id: 8, takenAt: 0 }),
  ];
  const car = aPhoto({ id: 20, kind: 'vehicle' });
  const old = aPhoto({ id: 21, kind: 'vehicle' });
  const entries = [
    { carNumber: '42', className: 'SS', vehiclePhotoId: 20 },
    { carNumber: '7', className: 'STR', vehiclePhotoId: null },
    { carNumber: '9 ', className: 'C/S', vehiclePhotoId: 99 },
    { carNumber: '42', className: 'SS', vehiclePhotoId: 20 },
  ];
  const carPhotos = new Map([
    [20, car],
    [21, old],
  ]);
  assert.deepEqual(
    photoDownloadEntries({ eventPhotos, entries, carPhotos, copy: 'original', withCars: true }),
    [
      { name: 'event-photos/photo-3.jpg', file: '7/3-d.jpg', mtime: CREATED },
      { name: 'event-photos/photo-8.jpg', file: '7/8-o.jpg', mtime: CREATED },
      { name: 'event-photos/photo-9-Ana-Nunez-club.jpg', file: '7/9-o.jpg', mtime: TAKEN },
      { name: 'car-photos/42-SS-20.jpg', file: '7/20-o.jpg', mtime: CREATED },
    ],
  );
  assert.deepEqual(
    photoDownloadEntries({ eventPhotos, entries, carPhotos, copy: 'display', withCars: false }).map(
      (e) => e.file,
    ),
    ['7/3-d.jpg', '7/8-d.jpg', '7/9-d.jpg'],
  );
});

test('the file name', () => {
  assert.equal(
    photoDownloadName({ date: '2026-06-01', name: 'Points #3' }),
    '2026-06-01-Points-3-photos.zip',
  );
  assert.equal(photoDownloadName({ date: '2026-06-01', name: '!!' }), '2026-06-01-photos.zip');
});
