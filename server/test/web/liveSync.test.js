// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agoText,
  embedCode,
  embedUrl,
  linkActive,
  linkStatusText,
  syncStatusText,
  timeLeftText,
} from '../../../web/src/liveSync.js';

const base = {
  published: true,
  enabled: true,
  pending: 0,
  needsFull: false,
  liveUrl: null,
  lastSentAt: null,
  error: null,
};

test('the live sync status line says what is happening', () => {
  const now = 1_000_000;
  const cases = [
    [{ status: 'off', published: false }, /^Not on live\.axti\.me/],
    [{ status: 'paused' }, /^Paused/],
    [{ status: 'no_key' }, /connects it in the club settings/],
    [{ status: 'up_to_date', lastSentAt: now - 5000 }, /^Up to date, last sent 5 s ago\.$/],
    [{ status: 'waiting', pending: 1 }, /^1 change waiting/],
    [{ status: 'waiting', pending: 12 }, /^12 changes waiting/],
    [{ status: 'waiting', needsFull: true }, /whole event/],
    [{ status: 'offline', pending: 3 }, /^Offline: 3 changes waiting/],
    [{ status: 'error', error: 'Bad key.' }, /^Bad key\.$/],
  ];
  for (const [over, match] of cases) {
    const sync = /** @type {any} */ ({ ...base, ...over });
    assert.match(syncStatusText(sync, now), /** @type {RegExp} */ (match), JSON.stringify(over));
  }
});

test('ago text rounds to seconds, minutes and hours', () => {
  assert.equal(agoText(-5), '0 s ago');
  assert.equal(agoText(59_000), '59 s ago');
  assert.equal(agoText(90_000), '2 min ago');
  assert.equal(agoText(3 * 3600_000), '3 h ago');
});

test('time left on a code reads in minutes, hours or days', () => {
  const now = 1_000_000;
  assert.equal(timeLeftText(null, now), '');
  assert.equal(timeLeftText(now - 1, now), 'The code has run out.');
  assert.equal(timeLeftText(now + 1, now), '1 minute left');
  assert.equal(timeLeftText(now + 29 * 60_000 + 1, now), '30 minutes left');
  assert.equal(timeLeftText(now + 3 * 3_600_000, now), '3 hours left');
  assert.equal(timeLeftText(now + 7 * 86_400_000, now), '7 days left');
});

test('a link under way says what it is waiting for', () => {
  const now = 1_000_000;
  /** @type {import('../../../web/src/api/sync.js').LiveLink} */
  const pairing = {
    kind: 'pairing',
    code: 'KQ7M-3XPA',
    url: 'https://live.axti.me/link/KQ7M-3XPA',
    status: 'waiting',
    message: null,
    offline: false,
    expiresAt: now + 30 * 60_000,
    startedAt: now,
  };
  assert.match(linkStatusText(pairing, now), /approve it on live\.axti\.me\. 30 minutes left/);
  assert.match(
    linkStatusText(
      { ...pairing, offline: true, message: 'RM can’t reach live.axti.me right now.' },
      now,
    ),
    /can’t reach/,
  );
  // Live refusing the poll shows too, not only being offline.
  assert.match(
    linkStatusText({ ...pairing, message: 'The live server had a problem (HTTP 415).' }, now),
    /30 minutes left\. The live server had a problem \(HTTP 415\)\.$/,
  );
  // Past the code's 30 minutes RM still collects a key approved in time; never "run out..".
  const late = linkStatusText(pairing, now + 31 * 60_000);
  assert.match(late, /If you approved it .* in time, RM picks up the key by itself/);
  assert.doesNotMatch(late, /\.\./);
  assert.match(linkStatusText({ ...pairing, status: 'review' }, now), /review/);
  assert.match(linkStatusText({ ...pairing, status: 'expired', message: null }, now), /ran out/);
  assert.match(
    linkStatusText({ ...pairing, status: 'cancelled', message: null }, now),
    /turned down/,
  );
  const code = { ...pairing, kind: /** @type {const} */ ('code'), url: null, expiresAt: null };
  assert.match(linkStatusText(code, now), /as soon as it can reach/);
  assert.equal(
    linkStatusText({ ...code, status: 'refused', message: 'No such code.' }, now),
    'No such code.',
  );
  assert.equal(linkActive(pairing), true);
  assert.equal(linkActive({ ...pairing, status: 'review' }), true);
  assert.equal(linkActive({ ...pairing, status: 'expired' }), false);
  assert.equal(linkActive(null), false);
});

test('an event’s live page gives its embed address and code; anything else gives none', () => {
  assert.equal(
    embedUrl('https://nwr.axti.me/e/2027-04-11-points-3'),
    'https://nwr.axti.me/embed/e/2027-04-11-points-3',
  );
  assert.equal(embedUrl('http://nwr.localhost:5180/e/x/'), 'http://nwr.localhost:5180/embed/e/x');
  for (const bad of [
    null,
    '',
    'not a url',
    'https://nwr.axti.me/',
    'https://nwr.axti.me/results/abc',
    'javascript:alert(1)//e/x',
  ]) {
    assert.equal(embedUrl(bad), null, String(bad));
    assert.equal(embedCode(bad, 'x'), '');
  }
  const code = embedCode('https://nwr.axti.me/e/p3', 'R&D "Club" <results>');
  assert.match(code, /^<iframe src="https:\/\/nwr\.axti\.me\/embed\/e\/p3" /);
  assert.match(code, /title="R&#38;D &#34;Club&#34; &#60;results&#62;"/);
  assert.match(code, /loading="lazy"><\/iframe>$/);
});
