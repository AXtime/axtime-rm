// SPDX-License-Identifier: AGPL-3.0-only
import { COPY_SIZES, fitWithin, jpegOrientation } from './photoCopies.js';

// The browser half of making photo copies (phase-13): decoding and drawing need a canvas, so it
// lives apart from photoCopies.js, which the unit tests load in Node.

/**
 * Make the copies of a picture the camera or photo library gave (browser only).
 * @param {File} file
 * @param {{ car?: boolean, now?: () => number }} [options]
 * @returns {Promise<import('./photoCopies.js').PhotoCopies>}
 */
export async function makeCopies(file, { car = false, now = Date.now } = {}) {
  // Browsers turn the picture upright from its Exif orientation while decoding.
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const big = car ? COPY_SIZES.carDisplay : COPY_SIZES.display;
    const display = await drawJpeg(bitmap, big.maxSide, big.quality);
    const thumb = await drawJpeg(bitmap, COPY_SIZES.thumb.maxSide, COPY_SIZES.thumb.quality);
    const original = await originalOf(file, bitmap);
    return { display, thumb, original, takenAt: now() };
  } finally {
    bitmap.close();
  }
}

/**
 * The original as it was when it is an upright JPEG (the server strips its metadata without
 * touching the picture); otherwise (HEIC, PNG, a sideways JPEG) redrawn full size as a JPEG.
 * @param {File} file
 * @param {ImageBitmap} bitmap
 */
async function originalOf(file, bitmap) {
  const { maxSide, quality, maxBytes } = COPY_SIZES.original;
  if (Math.max(bitmap.width, bitmap.height) > maxSide) return null;
  if (file.type === 'image/jpeg' && file.size <= maxBytes) {
    const head = new Uint8Array(await file.slice(0, 128 * 1024).arrayBuffer());
    if (jpegOrientation(head) === 1) return file;
  }
  const redrawn = await drawJpeg(bitmap, maxSide, quality);
  return redrawn.size <= maxBytes ? redrawn : null;
}

/**
 * @param {ImageBitmap} bitmap
 * @param {number} maxSide
 * @param {number} quality
 * @returns {Promise<Blob>}
 */
async function drawJpeg(bitmap, maxSide, quality) {
  const { width, height } = fitWithin(bitmap.width, bitmap.height, maxSide);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser can’t prepare photos');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('This browser can’t prepare photos');
  return blob;
}
