// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanJpeg } from '../../../src/domain/photos/jpeg.js';
import {
  exifWithGps,
  progressiveJpeg,
  segment,
  tinyJpeg,
  withSegments,
  xmp,
} from '../../helpers/jpeg.js';

const LIMITS = { maxDimension: 2048 };
/** @param {Uint8Array} bytes */
const text = (bytes) => Buffer.from(bytes).toString('latin1');

test('a plain JPEG comes back byte for byte, with its size', () => {
  const input = tinyJpeg();
  const result = cleanJpeg(input, LIMITS);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.width, 16);
  assert.equal(result.height, 8);
  assert.deepEqual(Buffer.from(result.bytes), input);
});

test('a progressive JPEG (several scans) comes back byte for byte', () => {
  const input = progressiveJpeg();
  const result = cleanJpeg(input, LIMITS);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual([result.width, result.height], [16, 8]);
  assert.deepEqual(Buffer.from(result.bytes), input);
});

test('personal-data blocks are removed and the image is left as it was', () => {
  /** @type {Array<[string, Buffer]>} */
  const cases = [
    ['Exif with GPS', exifWithGps()],
    ['XMP', xmp()],
    ['Photoshop IPTC', segment(0xed, 'Photoshop 3.0\0By-line Test')],
    ['comment', segment(0xfe, 'Owner Test')],
    ['MPF index', segment(0xe2, 'MPF\0\0\0\0\0')],
    ['maker note APP', segment(0xe9, 'Serial 1234')],
  ];
  for (const [name, block] of cases) {
    for (const base of [tinyJpeg(), progressiveJpeg()]) {
      const result = cleanJpeg(withSegments(base, [block]), LIMITS);
      assert.equal(result.ok, true, name);
      if (!result.ok) continue;
      assert.deepEqual(Buffer.from(result.bytes), base, name);
    }
  }
});

test('colour profile and Adobe blocks are kept', () => {
  const icc = segment(0xe2, 'ICC_PROFILE\0\x01\x01profile');
  const adobe = segment(0xee, 'Adobe\0\x64\0\0\0\0\x01');
  const input = withSegments(tinyJpeg(), [exifWithGps(), icc, adobe]);
  const result = cleanJpeg(input, LIMITS);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(Buffer.from(result.bytes), withSegments(tinyJpeg(), [icc, adobe]));
  assert.doesNotMatch(text(result.bytes), /GPS/);
});

test('images appended after the end marker are dropped', () => {
  const second = withSegments(tinyJpeg(), [exifWithGps()]);
  const result = cleanJpeg(withSegments(tinyJpeg(), [], second), LIMITS);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(Buffer.from(result.bytes), tinyJpeg());
});

test('fill bytes before a marker are allowed', () => {
  const base = tinyJpeg();
  const input = Buffer.concat([base.subarray(0, 2), Buffer.from([0xff, 0xff]), base.subarray(2)]);
  assert.equal(cleanJpeg(input, LIMITS).ok, true);
});

test('the input is not changed', () => {
  const input = withSegments(tinyJpeg(), [exifWithGps()]);
  const copy = Buffer.from(input);
  cleanJpeg(input, LIMITS);
  assert.deepEqual(input, copy);
});

test('bad files are refused with a reason', () => {
  const base = tinyJpeg();
  const sos = base.indexOf(Buffer.from([0xff, 0xda]));
  /** @type {Array<[string, Buffer, string]>} */
  const cases = [
    ['empty', Buffer.alloc(0), 'not-jpeg'],
    ['PNG', Buffer.from('\x89PNG\r\n\x1a\n0000', 'latin1'), 'not-jpeg'],
    ['cut in the scan', base.subarray(0, base.length - 2), 'truncated'],
    ['cut in a header', base.subarray(0, 30), 'truncated'],
    ['no frame header', Buffer.concat([base.subarray(0, 20), base.subarray(sos)]), 'no-frame'],
    ['garbage after SOI', Buffer.from([0xff, 0xd8, 0x12, 0x34]), 'corrupt'],
    ['zero length', Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x01]), 'corrupt'],
  ];
  for (const [name, input, problem] of cases) {
    const result = cleanJpeg(input, LIMITS);
    assert.equal(result.ok, false, name);
    if (result.ok) continue;
    assert.equal(result.problem, problem, name);
  }
});

test('a photo larger than the limit is refused', () => {
  const result = cleanJpeg(tinyJpeg(), { maxDimension: 10 });
  assert.deepEqual(result, { ok: false, problem: 'too-large' });
});

test('cleanJpeg refuses anything that is not bytes', () => {
  for (const input of ['\xff\xd8\xff\xd9', ['ff', 'd8'], null]) {
    assert.deepEqual(cleanJpeg(/** @type {any} */ (input), { maxDimension: 100 }), {
      ok: false,
      problem: 'not-jpeg',
    });
  }
});
