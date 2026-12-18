// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arrival,
  followsByAddress,
  moveUrl,
  peerKey,
  shouldMove,
} from '../../../web/src/follow.js';

test('shouldMove: only to a partner that says it is the main computer, after a takeover or a hand-over', () => {
  const own = (role, term, wasMain = true) => ({ role, term, wasMain });
  assert.equal(shouldMove({ role: 'primary', term: 2 }, own('primary', 1)), true);
  assert.equal(shouldMove({ role: 'primary', term: 1 }, own('primary', 1)), false, 'same term');
  assert.equal(shouldMove({ role: 'standby', term: 3 }, own('primary', 1)), false);
  assert.equal(shouldMove({ role: 'primary', term: 2 }, own(null, null)), false, 'unknown');
  assert.equal(shouldMove({ role: 'primary' }, own('primary', 0)), false);
  assert.equal(shouldMove(null, own('primary', 0)), false);
  // Handed over: this computer is the backup computer now, at the same term.
  assert.equal(shouldMove({ role: 'primary', term: 1 }, own('standby', 1)), true);
  // A page opened on the backup computer (its read-only screen) stays there.
  assert.equal(shouldMove({ role: 'primary', term: 1 }, own('standby', 1, false)), false);
});

test('followsByAddress: only a page opened by the shared name stays on it', () => {
  const name = 'http://axtime.local:5181';
  assert.equal(followsByAddress('192.168.4.20', name), true);
  assert.equal(followsByAddress('axtime.local', name), false);
  assert.equal(followsByAddress('AXTIME.LOCAL', name), false);
  assert.equal(followsByAddress('timing-laptop.local', name), true, 'a computer’s own name');
  assert.equal(followsByAddress('axtime.local', null), true);
});

test('moveUrl and arrival: the same page on the partner, with the pass', () => {
  const here = { pathname: '/c/home/events/3/time-keeper', search: '?x=1', hash: '#q' };
  const peer = { url: 'http://192.168.4.21:5181', name: 'Spare laptop' };
  const url = moveUrl(here, peer, 'abc.def');
  assert.equal(
    url,
    'http://192.168.4.21:5181/c/home/events/3/time-keeper?x=1&handoff=abc.def&switched=Spare+laptop#q',
  );
  assert.ok(!moveUrl(here, peer, null).includes('handoff'));
  // A path starting with `//` stays on the partner, with the pass.
  const crafted = new URL(
    moveUrl({ pathname: '//192.168.4.99:8080/collect', search: '', hash: '' }, peer, 'abc.def'),
  );
  assert.equal(crafted.origin, 'http://192.168.4.21:5181');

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

test('peerKey: the same partners give the same key, in any order', () => {
  const a = { url: 'http://10.0.0.6:5181' };
  const b = { url: 'http://192.168.4.21:5181/' };
  assert.equal(peerKey([a, b]), peerKey([b, a]));
  assert.equal(peerKey([]), '');
  assert.notEqual(peerKey([a]), peerKey([b]));
  assert.equal(peerKey([{ url: 'not a url' }]), '');
});
