// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendPhotos,
  carsMatching,
  countByStatus,
  neighbour,
  readUploadPin,
  removePhotoFrom,
  sendEventPhoto,
  swipeStep,
  uploadPageUrl,
  upsertPhoto,
} from '../../../web/src/photoUploads.js';
import { pinLoginUrl, ROLE_HOME } from '../../../web/src/workers.js';

test('sendEventPhoto: small copies first, then the original; a failed original keeps the photo', async () => {
  /** @type {string[]} */
  const calls = [];
  let failOriginal = false;
  let original = /** @type {Blob | null} */ (new Blob(['o']));
  const api = /** @type {any} */ ({
    startEventPhoto: async (/** @type {number} */ eventId, /** @type {any} */ fields) => {
      calls.push(`start ${eventId} ${JSON.stringify(fields)}`);
      return { photo: { id: 9 } };
    },
    putPhotoCopy: async (/** @type {number} */ id, /** @type {string} */ copy) => {
      calls.push(`${copy} ${id}`);
      if (copy === 'original' && failOriginal) throw new Error('too big');
      return { photo: { id, copy } };
    },
  });
  const make = async () => ({
    display: new Blob(['d']),
    thumb: new Blob(['t']),
    original,
    takenAt: 5,
  });
  /** @type {string[]} */
  const steps = [];
  const sent = await sendEventPhoto({
    eventId: 3,
    file: new Blob(['x']),
    fields: { participantIds: [1], caption: 'c', credit: '' },
    make,
    api,
    onStep: (s) => steps.push(s),
  });
  assert.deepEqual(calls, [
    'start 3 {"participantIds":[1],"caption":"c","credit":"","takenAt":5}',
    'display 9',
    'thumb 9',
    'original 9',
  ]);
  assert.deepEqual(steps, ['preparing', 'sending', 'original']);
  assert.equal(sent.originalKept, true);

  failOriginal = true;
  const kept = await sendEventPhoto({ eventId: 3, file: new Blob([]), fields: {}, make, api });
  assert.equal(kept.originalKept, false);
  assert.deepEqual(kept.photo, { id: 9, copy: 'thumb' });

  original = null;
  calls.length = 0;
  await sendEventPhoto({ eventId: 3, file: new Blob([]), fields: {}, make, api });
  assert.equal(calls.includes('original 9'), false);
});

test('carsMatching: the typed number in every class, already-tagged ones left to the caller', () => {
  const entries = [
    { id: 1, carNumber: '42', className: 'STR' },
    { id: 2, carNumber: '42', className: 'CS' },
    { id: 3, carNumber: '142', className: 'SS' },
    { id: 4, carNumber: '7a', className: 'SS' },
  ];
  assert.deepEqual(
    carsMatching(entries, ' 42 ').map((e) => e.id),
    [2, 1],
  );
  assert.deepEqual(
    carsMatching(entries, '7A').map((e) => e.id),
    [4],
  );
  assert.deepEqual(carsMatching(entries, '  '), []);
});

test('the upload sign’s link, with and without the Photo PIN; role cards point there too', () => {
  const base = { origin: 'http://localhost:5181', lanUrls: ['http://192.168.1.5:5181'] };
  assert.equal(
    uploadPageUrl({ ...base, clubShort: 'my club', eventId: 4 }),
    'http://192.168.1.5:5181/c/my%20club/events/4/photos/upload',
  );
  const withPin = uploadPageUrl({
    origin: 'http://rm.local:5181',
    lanUrls: [],
    clubShort: 'sc',
    eventId: 4,
    pin: '012345',
  });
  assert.equal(withPin, 'http://rm.local:5181/c/sc/events/4/photos/upload#pin=012345');
  assert.equal(readUploadPin(new URL(withPin).hash), '012345');
  assert.equal(readUploadPin(''), '');
  assert.equal(
    pinLoginUrl({ ...base, clubShort: 'sc', eventId: 4, role: 'photo_uploader', pin: '1' }),
    'http://192.168.1.5:5181/c/sc/events/4/photos/upload#pin=1',
  );
  assert.equal(ROLE_HOME.photographer, 'photos/review');
  assert.equal(ROLE_HOME.photo_uploader, 'photos/upload');
});

test('gallery helpers: newest first, no doubles, counts, neighbours, swipes', () => {
  const list = [{ id: 5 }, { id: 3 }];
  assert.deepEqual(
    upsertPhoto(list, { id: 4 }).map((p) => p.id),
    [5, 4, 3],
  );
  assert.deepEqual(
    appendPhotos(list, [{ id: 3 }, { id: 1 }]).map((p) => p.id),
    [5, 3, 1],
  );
  assert.deepEqual(removePhotoFrom(list, 5), [{ id: 3 }]);
  assert.deepEqual(
    countByStatus([{ status: 'waiting' }, { status: 'waiting' }, { status: 'hidden' }]),
    {
      waiting: 2,
      approved: 0,
      hidden: 1,
      rejected: 0,
    },
  );
  assert.deepEqual(neighbour(list, 5, 1), { id: 3 });
  assert.equal(neighbour(list, 5, -1), null);
  assert.equal(neighbour(list, 9, 1), null);
  assert.equal(swipeStep(-80, 10), 1);
  assert.equal(swipeStep(80, 10), -1);
  assert.equal(swipeStep(30, 0), 0);
  assert.equal(swipeStep(60, 80), 0);
});
