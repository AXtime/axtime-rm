// SPDX-License-Identifier: AGPL-3.0-only

// Pairing a backup computer with the main computer (phase 12, P12.6). The main computer opens a
// 10-minute window; the spare finds it (mDNS or a typed address) and asks to pair; both screens
// show the same check number and a person presses "They match" on each. The result is a pair
// kept in each data folder's node.json: the main computer becomes the primary, the spare the
// standby. Copying (P12.7) and taking over (P12.8) build on it.
//
// Protocol (all under /api/v1/replica/pair, plain HTTP on the event Wi-Fi):
//   hello   spare → main  { commit, name, installId, version, port }   → { id, mainKey, mainNonce, … }
//   reveal  spare → main  { id, spareKey, spareNonce }                  → { ok }  (main checks commit)
//   confirm spare → main  { id, match }            signed with the new keys
//   status  spare → main  { id }                   signed → { state, secretKey? (sealed) }
// The spare's commitment comes before it sees the main computer's key, so a computer in the
// middle can't choose keys that make the two check numbers agree.

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { SECRET_KEY_FILE } from '../integrations/secretBox.js';
import {
  checkNumber,
  commitment,
  deriveKeys,
  newKeyPair,
  newNonce,
  open,
  SIGNATURE_WINDOW_MS,
  seal,
  signatureMatches,
  signRequest,
} from '../standby/crypto.js';
import { loadNode, saveNode, singleNode } from '../standby/node.js';

/** How long "Add a backup computer" waits. */
export const PAIRING_WINDOW_MS = 10 * 60_000;
/** A request that nobody confirms is dropped after this, so another computer can try. */
const REQUEST_TTL_MS = 3 * 60_000;
/** Each request to the other computer gives up after this. */
const PEER_TIMEOUT_MS = 5_000;
/** The spare asks the main computer whether the person there confirmed, this often. */
const POLL_MS = 1_000;

/** A refusal the API turns into an error answer. */
export class StandbyError extends Error {
  name = 'StandbyError';
  /**
   * @param {'validation' | 'forbidden' | 'not_found' | 'conflict'} code
   * @param {string} message Safe to show.
   * @param {string} [reason] A fixed word for the other computer: `closed`, `busy`, `version`.
   */
  constructor(code, message, reason) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}

/**
 * `http://host:port` from what someone typed: `192.168.8.20`, `pi-timing.local:5181`,
 * `http://192.168.8.20:5181/`. Null when it isn't an address.
 * @param {string} typed
 * @param {number} defaultPort
 * @returns {string | null}
 */
export function peerBaseUrl(typed, defaultPort) {
  const text = String(typed ?? '').trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || !url.hostname || url.username || url.password) return null;
  const port = url.port ? Number(url.port) : defaultPort;
  const host =
    url.hostname.includes(':') && !url.hostname.startsWith('[')
      ? `[${url.hostname}]`
      : url.hostname;
  return `http://${host}:${port}`;
}

/**
 * @typedef {object} PairInfo What a spare learns about a computer before choosing it.
 * @property {string} name
 * @property {string} installId
 * @property {string} version
 * @property {'single' | 'primary' | 'standby'} role
 * @property {boolean} accepting A pairing window is open.
 * @property {string[]} clubs
 * @property {string | null} liveEvent
 */

/**
 * @param {object} deps
 * @param {string} deps.dataDir
 * @param {{ id: string, name: string }} deps.install
 * @param {string} deps.version
 * @param {() => number} [deps.clock]
 * @param {import('../log.js').Logger} [deps.log]
 * @param {() => Buffer} [deps.secretKey] This data folder's secret.key, handed to the spare.
 * @param {() => { clubs: string[], liveEvent: string | null }} [deps.describe]
 * @param {() => number} [deps.ownPort] The port this server listens on (sent to the main).
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {(fn: () => void, ms: number) => unknown} [deps.setTimer]
 */
export function createStandbyService({
  dataDir,
  install,
  version,
  clock = Date.now,
  log,
  secretKey,
  describe = () => ({ clubs: [], liveEvent: null }),
  ownPort = () => 5181,
  fetchImpl = fetch,
  setTimer = (fn, ms) => setTimeout(fn, ms).unref(),
}) {
  let node = loadNode(dataDir);
  /** @type {Map<string, number>} nonce → expires at, for signed requests. */
  const seenNonces = new Map();

  // --- Main computer side ---------------------------------------------------------------
  /** @type {number | null} */
  let windowUntil = null;
  /**
   * @typedef {object} Incoming
   * @property {string} id
   * @property {string} name
   * @property {string} installId
   * @property {string} address
   * @property {string} commit
   * @property {import('../standby/crypto.js').KeyPair} mainPair
   * @property {string} mainNonce
   * @property {import('../standby/crypto.js').PeerKeys | null} keys
   * @property {string | null} check
   * @property {boolean} mainConfirmed
   * @property {boolean} spareConfirmed
   * @property {'waiting' | 'paired' | 'refused'} state
   * @property {number} at
   */
  /** @type {Incoming | null} */
  let incoming = null;

  // --- Spare side -----------------------------------------------------------------------
  /**
   * @typedef {object} Outgoing
   * @property {string} baseUrl
   * @property {string} id
   * @property {string} name The main computer's name.
   * @property {string} installId
   * @property {import('../standby/crypto.js').PeerKeys} keys
   * @property {string} check
   * @property {'comparing' | 'waiting' | 'paired' | 'refused' | 'failed'} state
   * @property {string | null} problem
   */
  /** @type {Outgoing | null} */
  let outgoing = null;

  const windowOpen = () => windowUntil !== null && clock() < windowUntil;

  function dropStaleIncoming() {
    if (incoming && incoming.state === 'waiting' && clock() - incoming.at > REQUEST_TTL_MS) {
      incoming = null;
    }
    if (!windowOpen() && incoming?.state === 'waiting') incoming = null;
  }

  /** @returns {PairInfo} */
  function info() {
    dropStaleIncoming();
    const { clubs, liveEvent } = describe();
    return {
      name: install.name,
      installId: install.id,
      version,
      role: node.role,
      accepting: windowOpen() && node.role === 'single',
      clubs,
      liveEvent,
    };
  }

  function status() {
    dropStaleIncoming();
    return {
      role: node.role,
      peer: node.peer
        ? { name: node.peer.name, address: node.peer.address, installId: node.peer.installId }
        : null,
      pairedAt: node.pairedAt,
      window: windowOpen()
        ? {
            until: /** @type {number} */ (windowUntil),
            request:
              incoming && incoming.state === 'waiting'
                ? {
                    name: incoming.name,
                    address: incoming.address,
                    check: incoming.check,
                    confirmed: incoming.mainConfirmed,
                  }
                : null,
          }
        : null,
      joining: outgoing
        ? {
            name: outgoing.name,
            address: outgoing.baseUrl,
            check: outgoing.check,
            state: outgoing.state,
            problem: outgoing.problem,
          }
        : null,
    };
  }

  function openWindow() {
    if (node.role === 'standby') {
      throw new StandbyError('conflict', 'This computer is a backup computer. Unpair it first.');
    }
    if (node.peer) {
      throw new StandbyError(
        'conflict',
        `${node.peer.name} is already the backup computer. Unpair it first.`,
      );
    }
    windowUntil = clock() + PAIRING_WINDOW_MS;
    incoming = null;
    return status();
  }

  function closeWindow() {
    windowUntil = null;
    if (incoming?.state === 'waiting') incoming.state = 'refused';
    return status();
  }

  /**
   * A spare asks to pair (no sign-in: the open window and the check number are the guard).
   * @param {{ commit: string, name: string, installId: string, version: string, port: number }} body
   * @param {string} remoteAddress
   */
  function hello(body, remoteAddress) {
    dropStaleIncoming();
    if (!windowOpen() || node.role !== 'single') {
      throw new StandbyError(
        'forbidden',
        `${install.name} is not waiting for a backup computer`,
        'closed',
      );
    }
    if (body.version !== version) {
      throw new StandbyError(
        'conflict',
        `Both computers need the same AXti.me version: ${install.name} has ${version}, this one has ${body.version}`,
        'version',
      );
    }
    if (body.installId === install.id) {
      throw new StandbyError('validation', 'A computer can’t be its own backup');
    }
    if (incoming && incoming.state === 'waiting' && incoming.installId !== body.installId) {
      throw new StandbyError(
        'conflict',
        `Another computer is pairing with ${install.name}. Try again in a minute.`,
        'busy',
      );
    }
    const host = remoteAddress.replace(/^::ffff:/, '');
    incoming = {
      id: randomBytes(16).toString('base64url'),
      name: body.name,
      installId: body.installId,
      address: `http://${host.includes(':') ? `[${host}]` : host}:${body.port}`,
      commit: body.commit,
      mainPair: newKeyPair(),
      mainNonce: newNonce(),
      keys: null,
      check: null,
      mainConfirmed: false,
      spareConfirmed: false,
      state: 'waiting',
      at: clock(),
    };
    return {
      id: incoming.id,
      mainKey: incoming.mainPair.publicKey,
      mainNonce: incoming.mainNonce,
      name: install.name,
      installId: install.id,
      version,
    };
  }

  /** @param {string} id */
  function incomingById(id) {
    dropStaleIncoming();
    if (!incoming || incoming.id !== id) {
      throw new StandbyError('not_found', 'That pairing request has ended. Start again.');
    }
    return incoming;
  }

  /** @param {{ id: string, spareKey: string, spareNonce: string }} body */
  function reveal(body) {
    const req = incomingById(body.id);
    if (req.keys) throw new StandbyError('conflict', 'This pairing request already has its keys');
    if (commitment(body.spareKey, body.spareNonce) !== req.commit) {
      incoming = null;
      throw new StandbyError(
        'validation',
        'The other computer’s key doesn’t match what it promised. Start again.',
      );
    }
    const t = {
      mainKey: req.mainPair.publicKey,
      mainNonce: req.mainNonce,
      spareKey: body.spareKey,
      spareNonce: body.spareNonce,
    };
    try {
      req.keys = deriveKeys(req.mainPair.privateKey, body.spareKey, t);
    } catch {
      incoming = null;
      throw new StandbyError('validation', 'That is not a key. Start again.');
    }
    req.check = checkNumber(t);
    return { ok: true };
  }

  function completeIfBoth() {
    if (incoming?.state !== 'waiting' || !incoming.mainConfirmed || !incoming.spareConfirmed)
      return;
    node = {
      role: 'primary',
      peer: { installId: incoming.installId, name: incoming.name, address: incoming.address },
      keys: /** @type {import('../standby/crypto.js').PeerKeys} */ (incoming.keys),
      term: node.term,
      pairedAt: clock(),
    };
    saveNode(dataDir, node);
    incoming.state = 'paired';
    windowUntil = null;
    log?.info(`Paired with ${incoming.name} as this computer's backup`);
  }

  /** The person at the main computer compares the numbers. @param {boolean} match */
  function confirmHere(match) {
    dropStaleIncoming();
    if (incoming?.state !== 'waiting' || !incoming.check) {
      throw new StandbyError('not_found', 'No computer is asking to pair right now');
    }
    if (!match) {
      // A wrong number may be a stranger guessing: close the window, the person opens it again.
      incoming.state = 'refused';
      windowUntil = null;
      return status();
    }
    incoming.mainConfirmed = true;
    completeIfBoth();
    return status();
  }

  /**
   * The spare's person compared the numbers (signed with the pairing's keys).
   * @param {{ id: string, match: boolean }} body
   */
  function spareConfirmed(body) {
    const req = incomingById(body.id);
    if (req.state !== 'waiting') return { state: req.state };
    if (!body.match) {
      req.state = 'refused';
      windowUntil = null;
      return { state: req.state };
    }
    req.spareConfirmed = true;
    completeIfBoth();
    return { state: req.state };
  }

  /** @param {{ id: string }} body */
  function pairStatus(body) {
    if (!incoming || incoming.id !== body.id) return { state: 'refused' };
    if (incoming.state !== 'paired') return { state: incoming.state };
    /** @type {string | null} */
    let sealedKey = null;
    try {
      const key = secretKey?.();
      if (key) sealedKey = seal(/** @type {any} */ (incoming.keys).enc, key).toString('base64url');
    } catch (err) {
      log?.warn(
        `Couldn't hand secret.key to the backup computer: ${err instanceof Error ? err.message : err}`,
      );
    }
    return { state: 'paired', secretKey: sealedKey };
  }

  /** Keys that sign a request about pairing `id` (before node.json has them). @param {string} id */
  function pairingKeys(id) {
    return incoming && incoming.id === id ? incoming.keys : null;
  }

  // --- Signatures -------------------------------------------------------------------------
  /**
   * Checks a signed request: right keys, fresh time, nonce not seen before.
   * @param {import('../standby/crypto.js').PeerKeys | null} keys
   * @param {{ method: string, path: string, body: string, headers: Record<string, string | string[] | undefined> }} req
   */
  function verify(keys, req) {
    if (!keys) return false;
    const time = Number(req.headers['x-axtime-time']);
    const nonce = String(req.headers['x-axtime-nonce'] ?? '');
    const signature = String(req.headers['x-axtime-signature'] ?? '');
    const now = clock();
    if (!Number.isFinite(time) || Math.abs(now - time) > SIGNATURE_WINDOW_MS) return false;
    if (!/^[\w-]{16,64}$/.test(nonce) || seenNonces.has(nonce)) return false;
    if (
      !signatureMatches(
        keys.mac,
        { method: req.method, path: req.path, time, nonce, body: req.body },
        signature,
      )
    ) {
      return false;
    }
    for (const [n, until] of seenNonces) if (until < now) seenNonces.delete(n);
    seenNonces.set(nonce, now + 2 * SIGNATURE_WINDOW_MS);
    return true;
  }

  /**
   * One request to the other computer, signed when keys are given.
   * @param {string} baseUrl
   * @param {string} route Under /api/v1.
   * @param {object} body
   * @param {import('../standby/crypto.js').PeerKeys | null} [keys]
   */
  async function peerPost(baseUrl, route, body, keys = null) {
    const pathname = `/api/v1${route}`;
    const text = JSON.stringify(body);
    /** @type {Record<string, string>} */
    const headers = {
      'Content-Type': 'application/json',
      'X-AXTime-Client': `axtime-rm/${version}`,
    };
    if (keys) {
      const time = clock();
      const nonce = newNonce();
      headers['X-AXTime-Time'] = String(time);
      headers['X-AXTime-Nonce'] = nonce;
      headers['X-AXTime-Signature'] = signRequest(keys.mac, {
        method: 'POST',
        path: pathname,
        time,
        nonce,
        body: text,
      });
    }
    let res;
    try {
      res = await fetchImpl(`${baseUrl}${pathname}`, {
        method: 'POST',
        headers,
        body: text,
        signal: AbortSignal.timeout(PEER_TIMEOUT_MS),
      });
    } catch {
      throw new StandbyError(
        'not_found',
        `Couldn’t reach ${baseUrl.replace(/^http:\/\//, '')}. Check it’s on and on this Wi-Fi.`,
      );
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = json?.error?.message ?? `The other computer answered ${res.status}`;
      throw new StandbyError(
        res.status === 404 ? 'not_found' : res.status === 403 ? 'forbidden' : 'conflict',
        message,
        json?.error?.reason,
      );
    }
    return json;
  }

  /**
   * What a computer at this address is (for the spare's list and before pairing).
   * @param {string} baseUrl
   * @returns {Promise<PairInfo | null>}
   */
  async function probe(baseUrl) {
    try {
      const res = await fetchImpl(`${baseUrl}/api/v1/replica/pair/info`, {
        headers: { 'X-AXTime-Client': `axtime-rm/${version}` },
        signal: AbortSignal.timeout(PEER_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      return /** @type {PairInfo} */ (await res.json());
    } catch {
      return null;
    }
  }

  /**
   * The spare starts pairing with the computer at `baseUrl`.
   * @param {string} baseUrl
   */
  async function join(baseUrl) {
    if (node.role !== 'single') {
      throw new StandbyError('conflict', 'This computer is already paired. Unpair it first.');
    }
    if (outgoing && (outgoing.state === 'comparing' || outgoing.state === 'waiting')) {
      throw new StandbyError('conflict', `This computer is already pairing with ${outgoing.name}`);
    }
    const pair = newKeyPair();
    const nonce = newNonce();
    const hi = await peerPost(baseUrl, '/replica/pair/hello', {
      commit: commitment(pair.publicKey, nonce),
      name: install.name,
      installId: install.id,
      version,
      port: ownPort(),
    });
    await peerPost(baseUrl, '/replica/pair/reveal', {
      id: hi.id,
      spareKey: pair.publicKey,
      spareNonce: nonce,
    });
    const t = {
      mainKey: String(hi.mainKey),
      mainNonce: String(hi.mainNonce),
      spareKey: pair.publicKey,
      spareNonce: nonce,
    };
    outgoing = {
      baseUrl,
      id: String(hi.id),
      name: String(hi.name),
      installId: String(hi.installId),
      keys: deriveKeys(pair.privateKey, t.mainKey, t),
      check: checkNumber(t),
      state: 'comparing',
      problem: null,
    };
    return status();
  }

  /** The person at the spare compared the numbers. @param {boolean} match */
  async function confirmJoin(match) {
    const out = outgoing;
    if (out?.state !== 'comparing') {
      throw new StandbyError('not_found', 'This computer isn’t comparing a check number right now');
    }
    try {
      await peerPost(out.baseUrl, '/replica/pair/confirm', { id: out.id, match }, out.keys);
    } catch (err) {
      out.state = 'failed';
      out.problem = err instanceof Error ? err.message : String(err);
      return status();
    }
    if (!match) {
      out.state = 'refused';
      return status();
    }
    out.state = 'waiting';
    const startedAt = clock();
    const poll = async () => {
      if (outgoing !== out || out.state !== 'waiting') return;
      try {
        const answer = await peerPost(
          out.baseUrl,
          '/replica/pair/status',
          { id: out.id },
          out.keys,
        );
        if (answer.state === 'paired') return finishJoin(out, answer.secretKey ?? null);
        if (answer.state === 'refused') {
          out.state = 'refused';
          return;
        }
      } catch (err) {
        log?.debug(`Pairing status: ${err instanceof Error ? err.message : err}`);
      }
      if (clock() - startedAt > PAIRING_WINDOW_MS) {
        out.state = 'failed';
        out.problem = `${out.name} didn’t confirm in time. Start again.`;
        return;
      }
      setTimer(() => void poll(), POLL_MS);
    };
    await poll();
    return status();
  }

  /**
   * @param {Outgoing} out
   * @param {string | null} sealedKey
   */
  function finishJoin(out, sealedKey) {
    if (sealedKey) {
      try {
        const key = open(out.keys.enc, Buffer.from(sealedKey, 'base64url'));
        // The spare's own data is replaced by the copy (P12.7), so its key goes too: the main
        // computer's saved passwords (MotorsportReg) must still open after a takeover.
        writeFileSync(path.join(dataDir, SECRET_KEY_FILE), `${key.toString('base64')}\n`, {
          mode: 0o600,
        });
      } catch (err) {
        log?.warn(
          `Couldn't keep the main computer's secret.key: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    node = {
      role: 'standby',
      peer: { installId: out.installId, name: out.name, address: out.baseUrl },
      keys: out.keys,
      term: 0,
      pairedAt: clock(),
    };
    saveNode(dataDir, node);
    out.state = 'paired';
    log?.info(`Paired as the backup computer for ${out.name}`);
  }

  function cancelJoin() {
    outgoing = null;
    return status();
  }

  /** Unpairs here, and tells the partner when it can be reached. */
  async function unpair() {
    const { peer, keys } = node;
    node = { ...singleNode(), term: node.term };
    saveNode(dataDir, node);
    outgoing = null;
    incoming = null;
    windowUntil = null;
    if (peer && keys) {
      try {
        await peerPost(peer.address, '/replica/unpair', { installId: install.id }, keys);
      } catch (err) {
        log?.info(
          `Unpaired here; ${peer.name} couldn't be told (${err instanceof Error ? err.message : err})`,
        );
      }
    }
    return status();
  }

  /** The partner unpaired (signed with the pair's keys). @param {{ installId: string }} body */
  function peerUnpaired(body) {
    if (!node.peer || node.peer.installId !== body.installId) return { ok: false };
    log?.info(`${node.peer.name} unpaired from this computer`);
    node = { ...singleNode(), term: node.term };
    saveNode(dataDir, node);
    return { ok: true };
  }

  return {
    info,
    status,
    openWindow,
    closeWindow,
    hello,
    reveal,
    confirmHere,
    spareConfirmed,
    pairStatus,
    pairingKeys,
    verify,
    probe,
    join,
    confirmJoin,
    cancelJoin,
    unpair,
    peerUnpaired,
    /** The pair as saved (role, partner, keys). */
    node: () => node,
  };
}
