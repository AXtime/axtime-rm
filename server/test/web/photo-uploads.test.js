// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  carsMatching,
  readUploadPin,
  sendEventPhoto,
  uploadPageUrl,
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
  assert.equal(ROLE_HOME.photographer, 'photos/upload');
});
