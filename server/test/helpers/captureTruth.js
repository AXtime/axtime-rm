// SPDX-License-Identifier: AGPL-3.0-only

// Checks a real capture fixture against its truth (P5.9, part 4): what RM decodes from the
// recorded bytes must be the events a developer confirmed, however the serial reads are split.
import { truthEvent } from '../../src/domain/captureKit/judge.js';
import { parseCapture } from '../../src/hardware/capture.js';
import { decodeTimeline } from '../../src/hardware/timeline.js';

/** Small seeded generator so a failure can be repeated. @param {number} seed */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The same capture with its reads split another way. Bytes never cross a port close (where the
 * timeline starts over, as RM does), and each new read takes the time of its last byte.
 * @param {import('../../src/hardware/capture.js').Capture} capture
 * @param {() => number} next
 * @param {number} max largest read
 */
export function resplit(capture, next, max) {
  const closes = capture.markers
    .filter((m) => m.marker.kind === 'port' && m.marker.state === 'closed')
    .map((m) => m.t);
  /** @type {{ t: number, byte: number }[][]} */
  const segments = [];
  for (const chunk of capture.chunks) {
    const segment = closes.filter((t) => t < chunk.t).length;
    segments[segment] ??= [];
    for (const byte of chunk.bytes) segments[segment].push({ t: chunk.t, byte });
  }
  const chunks = [];
  for (const bytes of segments) {
    if (!bytes) continue;
    for (let i = 0; i < bytes.length; ) {
      const size = 1 + Math.floor(next() * max);
      const part = bytes.slice(i, i + size);
      chunks.push({ t: part[part.length - 1].t, bytes: Uint8Array.from(part.map((p) => p.byte)) });
      i += size;
    }
  }
  return { ...capture, chunks };
}

/**
 * What's wrong with a captured fixture, as sentences; empty when it holds.
 * @param {string} axtcap the fixture's text
 * @param {any} truth its `.truth.json`
 * @returns {string[]}
 */
export function captureProblems(axtcap, truth) {
  const problems = [];
  const capture = parseCapture(axtcap);
  if (truth.draft !== false) {
    problems.push(
      'the truth is still a draft: check its steps and events, then set "draft" to false',
    );
  }
  if (truth.derived !== false || capture.header.derived) {
    problems.push('a captured fixture says "derived": false in both files');
  }
  if (capture.header.usb?.path !== undefined) {
    problems.push('the header names the port (usb.path): import-capture.js leaves it out');
  }
  if (truth.device !== capture.header.device) problems.push('the truth names another timer type');
  const decode = (/** @type {typeof capture} */ c) =>
    decodeTimeline(c)
      .flatMap((entry) => entry.events)
      .map(truthEvent);
  const events = decode(capture);
  if (JSON.stringify(events) !== JSON.stringify(truth.events)) {
    const at = events.findIndex((e, i) => JSON.stringify(e) !== JSON.stringify(truth.events[i]));
    const i = at === -1 ? Math.min(events.length, truth.events.length) : at;
    problems.push(
      `RM decodes other events than the truth, from event ${i + 1}: got ${JSON.stringify(events[i] ?? null)}, truth says ${JSON.stringify(truth.events?.[i] ?? null)}`,
    );
  }
  for (const [label, next, max] of /** @type {const} */ ([
    ['byte by byte', () => 0, 1],
    ['random reads, seed 1', random(1), 8],
    ['random reads, seed 2', random(2), 64],
  ])) {
    if (JSON.stringify(decode(resplit(capture, next, max))) !== JSON.stringify(events)) {
      problems.push(`the events change when the reads are split another way (${label})`);
    }
  }
  return problems;
}
