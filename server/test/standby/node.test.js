// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  isLocalAddress,
  isLocalTarget,
  peerBaseUrl,
  stablePeerAddress,
} from '../../src/services/standby.js';
import { loadNode, NODE_FILE, saveNode, singleNode } from '../../src/standby/node.js';
import { tempDir } from '../helpers/tmp.js';

test('no node.json is a single computer', (t) => {
  assert.deepEqual(loadNode(tempDir(t)), singleNode());
});

test('a pair is saved and read back', (t) => {
  const dir = tempDir(t);
  const state = {
    role: /** @type {const} */ ('primary'),
    peer: {
      installId: '6f1c2a7d-3b8e-4f6a-9c5d-7e9b1a3c5e7f',
      name: 'Laptop-2',
      address: 'http://192.168.8.31:5181',
    },
    keys: { enc: 'e'.repeat(43), mac: 'm'.repeat(43) },
    term: 2,
    pairedAt: 1_700_000_000_000,
    clockOffset: -1_200_000,
    notice: {
      kind: /** @type {const} */ ('rejoined'),
      at: 1_700_000_100_000,
      extra: 2,
      backup: 'b.axtbak',
      atSeq: null,
    },
  };
  saveNode(dir, state);
  assert.deepEqual(loadNode(dir), state);
  // A notice that doesn't read right is dropped; the pair stays.
  saveNode(dir, { ...state, notice: /** @type {any} */ ({ kind: 'nonsense', at: 'soon' }) });
  assert.deepEqual(loadNode(dir), { ...state, notice: null });
});

test('a damaged or half-filled node.json is a single computer', (t) => {
  const dir = tempDir(t);
  writeFileSync(path.join(dir, NODE_FILE), '{not json');
  assert.equal(loadNode(dir).role, 'single');
  writeFileSync(path.join(dir, NODE_FILE), JSON.stringify({ role: 'standby' }));
  assert.equal(loadNode(dir).role, 'single');
  // Parseable but cut short or edited: never a pair with keys like "undefined".
  writeFileSync(path.join(dir, NODE_FILE), JSON.stringify({ role: 'standby', peer: {}, keys: {} }));
  assert.equal(loadNode(dir).role, 'single');
  const peer = {
    installId: '6f1c2a7d-3b8e-4f6a-9c5d-7e9b1a3c5e7f',
    name: 'A',
    address: 'http://a:1',
  };
  writeFileSync(
    path.join(dir, NODE_FILE),
    JSON.stringify({ role: 'primary', peer, keys: { enc: 'short', mac: 'short' } }),
  );
  assert.equal(loadNode(dir).role, 'single');
});

test('peerBaseUrl keeps a typed port, :80 included, and adds the default otherwise', () => {
  assert.equal(peerBaseUrl('192.168.8.20', 5181), 'http://192.168.8.20:5181');
  assert.equal(peerBaseUrl('192.168.8.20:80', 5181), 'http://192.168.8.20:80');
  assert.equal(peerBaseUrl('http://pi-timing.local:80/', 5181), 'http://pi-timing.local:80');
  assert.equal(peerBaseUrl('http://pi-timing.local/', 5181), 'http://pi-timing.local:5181');
  assert.equal(peerBaseUrl('axtime.local:3000', 5181), 'http://axtime.local:3000');
  assert.equal(peerBaseUrl('[fe80::1]:8080', 5181), 'http://[fe80::1]:8080');
  assert.equal(peerBaseUrl('https://x.example', 5181), null);
  assert.equal(peerBaseUrl('', 5181), null);
});

test('isLocalAddress: private, link-local, loopback and CGNAT only', () => {
  for (const ip of [
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.1',
    '192.168.8.20',
    '169.254.1.1',
    '127.0.0.1',
    '100.64.0.1',
    '::1',
    'fe80::1',
    'fd00::5',
    '::ffff:192.168.1.2',
  ]) {
    assert.equal(isLocalAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2001:4860::8888', 'not-an-ip']) {
    assert.equal(isLocalAddress(ip), false, ip);
  }
});

test('isLocalTarget refuses internet addresses and names that resolve outside the network', async () => {
  /** @param {Record<string, string[]>} table */
  const resolver = (table) => async (/** @type {string} */ host) => {
    if (!table[host]) throw new Error('ENOTFOUND');
    return table[host].map((address) => ({ address }));
  };
  const dns = resolver({
    'pi-timing.local': ['192.168.8.20'],
    'evil.example': ['203.0.113.5'],
    'mixed.example': ['192.168.1.2', '203.0.113.5'],
    'lan.example': ['10.0.0.9'],
  });
  assert.equal(await isLocalTarget('http://192.168.8.20:5181', dns), true);
  assert.equal(await isLocalTarget('http://8.8.8.8:5181', dns), false);
  assert.equal(await isLocalTarget('http://[fe80::1]:5181', dns), true);
  assert.equal(await isLocalTarget('http://pi-timing.local:5181', dns), true);
  assert.equal(await isLocalTarget('http://unknown.local:5181', dns), true);
  assert.equal(await isLocalTarget('http://evil.example:5181', dns), false);
  assert.equal(await isLocalTarget('http://mixed.example:5181', dns), false);
  assert.equal(await isLocalTarget('http://lan.example:5181', dns), true);
  assert.equal(await isLocalTarget('http://nobody.example:5181', dns), false);
});

test('stablePeerAddress: a .local address becomes the main computer’s own IP (P12.9)', () => {
  assert.equal(
    stablePeerAddress('http://axtime.local:5181', '192.168.4.20'),
    'http://192.168.4.20:5181',
  );
  assert.equal(
    stablePeerAddress('http://axtime.local:5181', '::ffff:10.0.0.5'),
    'http://10.0.0.5:5181',
  );
  assert.equal(stablePeerAddress('http://axtime.local:5181', 'fe80::1'), 'http://[fe80::1]:5181');
  // Kept: a typed IP, an address it can't confirm, or one off the local network.
  assert.equal(
    stablePeerAddress('http://192.168.4.20:5181', '10.0.0.5'),
    'http://192.168.4.20:5181',
  );
  assert.equal(stablePeerAddress('http://axtime.local:5181', null), 'http://axtime.local:5181');
  assert.equal(
    stablePeerAddress('http://axtime.local:5181', '8.8.8.8'),
    'http://axtime.local:5181',
  );
});
