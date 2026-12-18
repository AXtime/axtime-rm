// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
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
  };
  saveNode(dir, state);
  assert.deepEqual(loadNode(dir), state);
});

test('a damaged or half-filled node.json is a single computer', (t) => {
  const dir = tempDir(t);
  writeFileSync(path.join(dir, NODE_FILE), '{not json');
  assert.equal(loadNode(dir).role, 'single');
  writeFileSync(path.join(dir, NODE_FILE), JSON.stringify({ role: 'standby' }));
  assert.equal(loadNode(dir).role, 'single');
});
