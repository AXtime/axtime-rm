// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createStandbyService } from '../../src/services/standby.js';
import { installTag, proofOf } from '../../src/standby/crypto.js';
import { saveNode, singleNode } from '../../src/standby/node.js';
import { tempDir } from '../helpers/tmp.js';

const MAIN_ID = '00000000-0000-4000-8000-0000000000a1';
const OTHER_ID = '00000000-0000-4000-8000-0000000000a2';

test('findPartner: a partner that moved is found by its Bonjour install tag and checked first (P12.9c)', async (t) => {
  const dataDir = tempDir(t);
  const key = () => randomBytes(32).toString('base64url');
  const mac = key();
  saveNode(dataDir, {
    ...singleNode(),
    role: 'standby',
    peer: { installId: MAIN_ID, name: 'Timing laptop', address: 'http://192.168.1.5:5181' },
    keys: { enc: key(), mac },
    pairedAt: 1,
  });
  let now = 1_000_000;
  let searches = 0;
  /** @type {Record<string, { installId: string, role: string }>} */
  const answers = {
    // Claims the tag but isn't the partner.
    'http://192.168.1.7:5181': { installId: OTHER_ID, role: 'primary' },
    // Claims the tag and the install id (both public), but holds no key.
    'http://192.168.1.6:5181': { installId: MAIN_ID, role: 'primary' },
    'http://192.168.1.9:5181': { installId: MAIN_ID, role: 'primary' },
  };
  const standby = createStandbyService({
    dataDir,
    install: { id: '00000000-0000-4000-8000-0000000000b1', name: 'Spare' },
    version: '3.0.0',
    clock: () => now,
    fetchImpl: /** @type {any} */ (
      async (/** @type {string} */ url, /** @type {any} */ init) => {
        if (url.endsWith('/api/v1/replica/prove')) {
          const { challenge } = JSON.parse(init.body);
          const holder = url.startsWith('http://192.168.1.9:5181');
          const proof = holder ? proofOf(mac, challenge) : proofOf(key(), challenge);
          return { ok: true, headers: new Headers(), json: async () => ({ proof }) };
        }
        const base = url.replace('/api/v1/replica/pair/info', '');
        const answer = answers[base];
        if (!answer) throw new Error('unreachable');
        return { ok: true, json: async () => answer };
      }
    ),
    browse: async () => {
      searches += 1;
      const iid = installTag(MAIN_ID);
      return [
        { instance: 'Stranger', address: '192.168.1.8', port: 5181, txt: { iid: 'other' } },
        { instance: 'Impostor', address: '192.168.1.7', port: 5181, txt: { iid } },
        { instance: 'No key', address: '192.168.1.6', port: 5181, txt: { iid } },
        { instance: 'Internet', address: '8.8.8.8', port: 5181, txt: { iid } },
        { instance: 'Timing laptop', address: '192.168.1.9', port: 5181, txt: { iid } },
      ];
    },
  });

  assert.equal(await standby.findPartner(), true);
  assert.equal(standby.node().peer?.address, 'http://192.168.1.9:5181');
  // Kept in node.json.
  assert.equal(
    createStandbyService({ dataDir, install: { id: OTHER_ID, name: 'x' }, version: '3.0.0' }).node()
      .peer?.address,
    'http://192.168.1.9:5181',
  );
  // Not again within 30 s.
  assert.equal(await standby.findPartner(), false);
  assert.equal(searches, 1);
  // Later, at the same address: nothing to change.
  now += 31_000;
  assert.equal(await standby.findPartner(), false);
  assert.equal(searches, 2);
});

test('findPartner: an unpaired computer never looks', async (t) => {
  let searches = 0;
  const standby = createStandbyService({
    dataDir: tempDir(t),
    install: { id: MAIN_ID, name: 'Single' },
    version: '3.0.0',
    browse: async () => {
      searches += 1;
      return [];
    },
  });
  assert.equal(await standby.findPartner(), false);
  assert.equal(searches, 0);
});

test('findPartner: a search that ends after a takeover or a new pair changes nothing', async (t) => {
  const dataDir = tempDir(t);
  const key = () => randomBytes(32).toString('base64url');
  const mac = key();
  saveNode(dataDir, {
    ...singleNode(),
    role: 'standby',
    peer: { installId: MAIN_ID, name: 'Timing laptop', address: 'http://192.168.1.5:5181' },
    keys: { enc: key(), mac },
    pairedAt: 1,
  });
  /** @type {ReturnType<typeof createStandbyService>} */
  let standby;
  standby = createStandbyService({
    dataDir,
    install: { id: '00000000-0000-4000-8000-0000000000b1', name: 'Spare' },
    version: '3.0.0',
    fetchImpl: /** @type {any} */ (
      async (/** @type {string} */ url, /** @type {any} */ init) => {
        if (url.endsWith('/api/v1/replica/prove')) {
          const { challenge } = JSON.parse(init.body);
          return {
            ok: true,
            headers: new Headers(),
            json: async () => ({ proof: proofOf(mac, challenge) }),
          };
        }
        return { ok: true, json: async () => ({ installId: MAIN_ID, role: 'primary' }) };
      }
    ),
    browse: async () => {
      // This computer takes over while the search runs: a new term, another pair state.
      standby.becomePrimary('took-over', 0);
      return [
        {
          instance: 'Timing laptop',
          address: '192.168.1.9',
          port: 5181,
          txt: { iid: installTag(MAIN_ID) },
        },
      ];
    },
  });
  assert.equal(await standby.findPartner(), false);
  assert.equal(standby.node().peer?.address, 'http://192.168.1.5:5181');
  assert.equal(standby.node().term, 1);
});
