// SPDX-License-Identifier: AGPL-3.0-only

// What RM decodes from a whole capture, read by read, with the time of each (P5.9): the same
// framing, parsers and timer as timing and the live view, so the draft truth and the report a
// capture session writes say what RM really made of the bytes. Pure.

import { emptyFramer } from './framing.js';
import { decodeChunk } from './parsers/index.js';
import { applyMessage, createTimer } from './timer.js';

/** @typedef {import('../domain/captureKit/judge.js').TimelineEntry} TimelineEntry */

/**
 * @param {{ header: { device: import('./framing.js').Device | null, splits: number }, chunks: { t: number, bytes: Uint8Array }[], markers: { t: number, marker: import('./capture.js').CaptureMarker }[] }} capture
 * @returns {TimelineEntry[]} empty when the capture has no timer type
 */
export function decodeTimeline(capture) {
  const { device, splits } = capture.header;
  if (!device) return [];
  // A port that closed (unplugged) starts with an empty framer and timer when it opens again, as
  // in the capture session and the hardware manager: a frame cut short doesn't run into the next
  // one, and a finish after the replug never pairs with a car that started before it.
  const closes = capture.markers
    .filter((m) => m.marker.kind === 'port' && m.marker.state === 'closed')
    .map((m) => m.t);
  let framer = emptyFramer();
  let timer = createTimer({ device, splitCount: splits });
  let nextClose = 0;
  /** @type {TimelineEntry[]} */
  const out = [];
  for (const chunk of capture.chunks) {
    while (nextClose < closes.length && closes[nextClose] < chunk.t) {
      framer = emptyFramer();
      timer = createTimer({ device, splitCount: splits });
      nextClose += 1;
    }
    const decoded = decodeChunk(device, framer, chunk.bytes);
    framer = decoded.state;
    for (const message of decoded.messages) {
      const result = applyMessage(timer, message);
      timer = result.state;
      out.push({ t: chunk.t, message, events: result.events });
    }
  }
  return out;
}
