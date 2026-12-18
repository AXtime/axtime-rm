// SPDX-License-Identifier: AGPL-3.0-only

// The cryptography behind pairing a backup computer (phase 12, P12.6). The event Wi-Fi is plain
// HTTP and the copy holds members' contact details and password hashes, so nothing secret ever
// crosses it in the clear: the two computers agree a key with X25519, a person compares a
// six-digit check number on both screens (Bluetooth's numeric comparison), and every request
// after that is signed with HMAC and every copied byte sealed with AES-256-GCM. All from
// node:crypto; no dependency.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** How long a signed request stays good, either side of this computer's clock. */
export const SIGNATURE_WINDOW_MS = 2 * 60_000;

/**
 * @typedef {object} KeyPair
 * @property {string} publicKey Raw X25519 public key, base64url.
 * @property {import('node:crypto').KeyObject} privateKey
 */

/** @returns {KeyPair} */
export function newKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const jwk = publicKey.export({ format: 'jwk' });
  return { publicKey: String(jwk.x), privateKey };
}

/** A random nonce, base64url (16 bytes). */
export function newNonce() {
  return randomBytes(16).toString('base64url');
}

/**
 * The hash the spare sends before it shows its key, so a computer in the middle can't choose a
 * key that makes the check numbers match.
 * @param {string} publicKey
 * @param {string} nonce
 */
export function commitment(publicKey, nonce) {
  return createHash('sha256').update(`axtime-pair-commit\n${publicKey}\n${nonce}`).digest('hex');
}

/**
 * What both sides saw, in a fixed order: the check number and the keys come from it.
 * @typedef {object} Transcript
 * @property {string} mainKey
 * @property {string} mainNonce
 * @property {string} spareKey
 * @property {string} spareNonce
 */

/** @param {Transcript} t */
function transcriptHash(t) {
  return createHash('sha256')
    .update(`axtime-pair\n${t.mainKey}\n${t.mainNonce}\n${t.spareKey}\n${t.spareNonce}`)
    .digest();
}

/**
 * The six digits both screens show. A computer in the middle has to guess them: one try in a
 * million, and a wrong one closes the pairing window.
 * @param {Transcript} t
 * @returns {string}
 */
export function checkNumber(t) {
  const digest = createHash('sha256')
    .update('axtime-pair-check')
    .update(transcriptHash(t))
    .digest();
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0');
}

/**
 * The two keys both computers keep: one to seal what is copied, one to sign requests.
 * @typedef {object} PeerKeys
 * @property {string} enc base64url, 32 bytes.
 * @property {string} mac base64url, 32 bytes.
 */

/**
 * @param {import('node:crypto').KeyObject} privateKey This side's private key.
 * @param {string} peerPublicKey The other side's raw public key, base64url.
 * @param {Transcript} t
 * @returns {PeerKeys}
 */
export function deriveKeys(privateKey, peerPublicKey, t) {
  const peer = createPublicKey({
    key: { kty: 'OKP', crv: 'X25519', x: peerPublicKey },
    format: 'jwk',
  });
  const shared = diffieHellman({ privateKey, publicKey: peer });
  const okm = Buffer.from(hkdfSync('sha256', shared, transcriptHash(t), 'axtime-peer-keys', 64));
  return {
    enc: okm.subarray(0, 32).toString('base64url'),
    mac: okm.subarray(32).toString('base64url'),
  };
}

/**
 * The signature on one request: method, path, time, a one-time nonce and the body's hash.
 * @param {string} macKey base64url
 * @param {{ method: string, path: string, time: number, nonce: string, body: string }} req
 */
export function signRequest(macKey, { method, path, time, nonce, body }) {
  const bodyHash = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', Buffer.from(macKey, 'base64url'))
    .update(`${method.toUpperCase()}\n${path}\n${time}\n${nonce}\n${bodyHash}`)
    .digest('base64url');
}

/**
 * @param {string} macKey
 * @param {{ method: string, path: string, time: number, nonce: string, body: string }} req
 * @param {string} signature
 */
export function signatureMatches(macKey, req, signature) {
  const want = Buffer.from(signRequest(macKey, req));
  const got = Buffer.from(String(signature));
  return want.length === got.length && timingSafeEqual(want, got);
}

/**
 * Seals bytes for the peer: a random 12-byte IV, the ciphertext and the 16-byte tag.
 * @param {string} encKey base64url
 * @param {Buffer} plain
 */
export function seal(encKey, plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(encKey, 'base64url'), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

/**
 * Opens what `seal` made; throws when it was changed or sealed with another key.
 * @param {string} encKey
 * @param {Buffer} sealed
 */
export function open(encKey, sealed) {
  if (sealed.length < 28) throw new Error('Sealed data is too short');
  const iv = sealed.subarray(0, 12);
  const tag = sealed.subarray(sealed.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(encKey, 'base64url'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(sealed.subarray(12, sealed.length - 16)),
    decipher.final(),
  ]);
}

/**
 * A short public tag for an install id, for the mDNS record: lets a backup computer find its
 * partner again after an address change without telling the network the id itself.
 * @param {string} installId
 */
export function installTag(installId) {
  return createHash('sha256').update(`axtime-iid\n${installId}`).digest('hex').slice(0, 12);
}

/**
 * The answer to a challenge that only a holder of the pair's signing key can give (P12.9c: a
 * partner found at a new address proves it is the partner).
 * @param {string} macKey
 * @param {string} challenge
 */
export function proofOf(macKey, challenge) {
  return createHmac('sha256', Buffer.from(macKey, 'base64url'))
    .update(`axtime-prove\n${challenge}`)
    .digest('base64url');
}
