// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arrival, followsByAddress, moveUrl, shouldMove } from '../../../web/src/follow.js';

test('shouldMove: only to a partner that says it is the main computer with a higher term', () => {
  assert.equal(shouldMove({ role: 'primary', term: 2 }, 1), true);
  assert.equal(shouldMove({ role: 'primary', term: 1 }, 1), false, 'the same term: no takeover');
  assert.equal(shouldMove({ role: 'standby', term: 3 }, 1), false);
  assert.equal(shouldMove({ role: 'primary', term: 2 }, null), false, 'own term unknown');
  assert.equal(shouldMove({ role: 'primary' }, 0), false);
  assert.equal(shouldMove(null, 0), false);
});

test('followsByAddress: a page opened by the shared name stays on it', () => {
  assert.equal(followsByAddress('192.168.4.20'), true);
  assert.equal(followsByAddress('axtime.local'), false);
  assert.equal(followsByAddress('AXTIME.LOCAL'), false);
});

test('moveUrl and arrival: the same page on the partner, with the pass while it works', () => {
  const here = { pathname: '/c/home/events/3/time-keeper', search: '?x=1', hash: '#q' };
  const peer = { url: 'http://192.168.4.21:5181', name: 'Spare laptop' };
  const now = 1000;
  const url = moveUrl(here, peer, { pass: 'abc.def', expiresAt: 2000 }, now);
  assert.equal(
    url,
    'http://192.168.4.21:5181/c/home/events/3/time-keeper?x=1&handoff=abc.def&switched=Spare+laptop#q',
  );
  assert.ok(!moveUrl(here, peer, { pass: 'abc.def', expiresAt: 900 }, now).includes('handoff'));
  assert.ok(!moveUrl(here, peer, null, now).includes('handoff'));

  const came = arrival(url);
  assert.equal(came.pass, 'abc.def');
  assert.equal(came.switched, 'Spare laptop');
  assert.equal(came.clean, 'http://192.168.4.21:5181/c/home/events/3/time-keeper?x=1#q');
  assert.deepEqual(arrival('http://192.168.4.21:5181/'), {
    pass: null,
    switched: null,
    clean: null,
  });
});
