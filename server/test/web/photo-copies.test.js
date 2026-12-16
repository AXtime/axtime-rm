// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fitWithin,
  jpegOrientation,
  sendCarPhoto,
  sendMemberCarPhoto,
} from '../../../web/src/photoCopies.js';
import { segment, tinyJpeg, withSegments } from '../helpers/jpeg.js';

/**
 * An Exif segment with only an orientation tag.
 * @param {number} value
 * @param {boolean} little Intel (II) or Motorola (MM) byte order.
 */
function exifOrientation(value, little) {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write(little ? 'II' : 'MM', 0, 'latin1');
  const u16 = (/** @type {number} */ v, /** @type {number} */ at) =>
    little ? tiff.writeUInt16LE(v, at) : tiff.writeUInt16BE(v, at);
  const u32 = (/** @type {number} */ v, /** @type {number} */ at) =>
    little ? tiff.writeUInt32LE(v, at) : tiff.writeUInt32BE(v, at);
  u16(42, 2);
  u32(8, 4);
  u16(1, 8);
  u16(0x0112, 10);
  u16(3, 12);
  u32(1, 14);
  u16(value, 18);
  return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
}

test('fitWithin shrinks the longer side and never enlarges', () => {
  assert.deepEqual(fitWithin(4032, 3024, 2048), { width: 2048, height: 1536 });
  assert.deepEqual(fitWithin(3024, 4032, 480), { width: 360, height: 480 });
  assert.deepEqual(fitWithin(300, 200, 480), { width: 300, height: 200 });
});

test('jpegOrientation reads the Exif orientation in either byte order', () => {
  assert.equal(jpegOrientation(tinyJpeg()), 1);
  assert.equal(jpegOrientation(withSegments(tinyJpeg(), [exifOrientation(6, true)])), 6);
  assert.equal(jpegOrientation(withSegments(tinyJpeg(), [exifOrientation(8, false)])), 8);
  assert.equal(jpegOrientation(withSegments(tinyJpeg(), [exifOrientation(42, true)])), 1);
  assert.equal(jpegOrientation(new Uint8Array([1, 2, 3, 4])), 1);
  // Cut short inside the Exif segment.
  const cut = withSegments(tinyJpeg(), [exifOrientation(6, true)]).subarray(0, 20);
  assert.equal(jpegOrientation(cut), 1);
});

test('sendCarPhoto: copies in order, original failure is not fatal', async () => {
  /** @type {string[]} */
  const calls = [];
  let failOriginal = false;
  const blob = (/** @type {string} */ name) => new Blob([name]);
  const api = {
    startCarPhoto: async (/** @type {number} */ eventId, /** @type {number} */ pid) => {
      calls.push(`start ${eventId} ${pid}`);
      return { photo: { id: 7 } };
    },
    putPhotoCopy: async (/** @type {number} */ id, /** @type {string} */ copy) => {
      calls.push(`${copy} ${id}`);
      if (copy === 'original' && failOriginal) throw new Error('too big');
      return { photo: { id, copy }, seq: 1 };
    },
  };
  const copies = { display: blob('d'), thumb: blob('t'), original: blob('o'), takenAt: 5 };
  const make = async () => copies;
  const first = await sendCarPhoto({
    eventId: 1,
    participantId: 2,
    file: /** @type {any} */ ({}),
    api: /** @type {any} */ (api),
    make,
  });
  assert.deepEqual(calls, ['start 1 2', 'display 7', 'thumb 7', 'original 7']);
  assert.equal(first.originalKept, true);
  failOriginal = true;
  const second = await sendCarPhoto({
    eventId: 1,
    participantId: 2,
    file: /** @type {any} */ ({}),
    api: /** @type {any} */ (api),
    make,
  });
  assert.equal(second.originalKept, false);
  assert.deepEqual(second.photo, { id: 7, copy: 'thumb' });
});

test('sendMemberCarPhoto: small copies only, then the car', async () => {
  /** @type {string[]} */
  const calls = [];
  const car = { year: 2019, make: 'Mazda', model: 'MX-5', color: 'Red' };
  const api = {
    startMemberCarPhoto: async (/** @type {number} */ memberId, /** @type {number} */ at) => {
      calls.push(`start ${memberId} ${at}`);
      return { photo: { id: 9 } };
    },
    putPhotoCopy: async (/** @type {number} */ id, /** @type {string} */ copy) => {
      calls.push(`${copy} ${id}`);
      return { photo: { id }, seq: null };
    },
    setMemberCarPhoto: async (
      /** @type {number} */ memberId,
      /** @type {number} */ id,
      /** @type {typeof car} */ which,
    ) => {
      calls.push(`car ${memberId} ${id} ${which.make}`);
      return { photo: { id, status: 'approved' } };
    },
  };
  /** @type {string[]} */
  const steps = [];
  const copies = { display: new Blob(['d']), thumb: new Blob(['t']), original: new Blob(['o']) };
  const photo = await sendMemberCarPhoto({
    memberId: 3,
    car,
    file: /** @type {any} */ ({}),
    api: /** @type {any} */ (api),
    make: async () => ({ ...copies, takenAt: 5 }),
    onStep: (s) => steps.push(s),
  });
  assert.deepEqual(calls, ['start 3 5', 'display 9', 'thumb 9', 'car 3 9 Mazda']);
  assert.deepEqual(photo, { id: 9, status: 'approved' });
  assert.deepEqual(steps, ['Preparing photo…', 'Sending photo…']);
});
