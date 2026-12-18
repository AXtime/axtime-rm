// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkNumber,
  commitment,
  deriveKeys,
  installTag,
  newKeyPair,
  newNonce,
  open,
  seal,
  signatureMatches,
  signRequest,
} from '../../src/standby/crypto.js';

function pairUp() {
  const main = newKeyPair();
  const spare = newKeyPair();
  const t = {
    mainKey: main.publicKey,
    mainNonce: newNonce(),
    spareKey: spare.publicKey,
    spareNonce: newNonce(),
  };
  return { main, spare, t };
}

test('both computers derive the same keys and the same six-digit check number', () => {
  const { main, spare, t } = pairUp();
  const atMain = deriveKeys(main.privateKey, t.spareKey, t);
  const atSpare = deriveKeys(spare.privateKey, t.mainKey, t);
  assert.deepEqual(atMain, atSpare);
  assert.match(checkNumber(t), /^\d{6}$/);
  assert.equal(checkNumber(t), checkNumber({ ...t }));
});

test('a computer in the middle ends up with different keys and check numbers', () => {
  const { main, spare, t } = pairUp();
  const mitm = newKeyPair();
  // The main computer talks to the middle one, the spare to it as well.
  const tMain = { ...t, spareKey: mitm.publicKey };
  const tSpare = { ...t, mainKey: mitm.publicKey };
  assert.notDeepEqual(
    deriveKeys(main.privateKey, mitm.publicKey, tMain),
    deriveKeys(spare.privateKey, mitm.publicKey, tSpare),
  );
  assert.notEqual(checkNumber(tMain), checkNumber(tSpare));
});

test('the commitment binds the key and the nonce', () => {
  const { spare, t } = pairUp();
  const c = commitment(spare.publicKey, t.spareNonce);
  assert.match(c, /^[0-9a-f]{64}$/);
  assert.notEqual(commitment(newKeyPair().publicKey, t.spareNonce), c);
  assert.notEqual(commitment(spare.publicKey, newNonce()), c);
});

test('signatures cover method, path, time, nonce and body', () => {
  const { main, t } = pairUp();
  const { mac } = deriveKeys(main.privateKey, t.spareKey, t);
  const req = {
    method: 'POST',
    path: '/api/v1/replica/unpair',
    time: 1000,
    nonce: 'abcdefghijklmnop',
    body: '{"a":1}',
  };
  const sig = signRequest(mac, req);
  assert.ok(signatureMatches(mac, req, sig));
  for (const changed of [
    { ...req, method: 'GET' },
    { ...req, path: '/api/v1/other' },
    { ...req, time: 1001 },
    { ...req, nonce: 'abcdefghijklmnoq' },
    { ...req, body: '{"a":2}' },
  ]) {
    assert.equal(signatureMatches(mac, changed, sig), false);
  }
  const other = deriveKeys(newKeyPair().privateKey, t.spareKey, t).mac;
  assert.equal(signatureMatches(other, req, sig), false);
  assert.equal(signatureMatches(mac, req, 'short'), false);
});

test('sealed bytes open only with the same key and unchanged', () => {
  const { main, t } = pairUp();
  const { enc } = deriveKeys(main.privateKey, t.spareKey, t);
  const sealed = seal(enc, Buffer.from('club data'));
  assert.equal(open(enc, sealed).toString(), 'club data');
  const tampered = Buffer.from(sealed);
  tampered[20] ^= 1;
  assert.throws(() => open(enc, tampered));
  assert.throws(() => open(deriveKeys(newKeyPair().privateKey, t.spareKey, t).enc, sealed));
  assert.throws(() => open(enc, Buffer.alloc(10)));
});

test('installTag is short, stable and hides the id', () => {
  const id = '6f1c2a7d-3b8e-4f6a-9c5d-7e9b1a3c5e7f';
  assert.equal(installTag(id), installTag(id));
  assert.match(installTag(id), /^[0-9a-f]{12}$/);
  assert.ok(!id.includes(installTag(id)));
});
