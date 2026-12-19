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

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { SECRET_KEY_FILE } from '../integrations/secretBox.js';
import {
  checkNumber,
  commitment,
  deriveKeys,
  installTag,
  newKeyPair,
  newNonce,
  open,
  proofOf,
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
/** A clock offset that moved less than this isn't saved again. */
const CLOCK_SAVE_MS = 2000;
/** A copy-stream request waits up to 2 s for a change; a snapshot can be large. */
const CHANGES_TIMEOUT_MS = 10_000;
const SNAPSHOT_TIMEOUT_MS = 120_000;
/** Looking for a partner that moved to another address (P12.9c) happens at most this often. */
const FIND_PARTNER_EVERY_MS = 30_000;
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
    /** @type {number | null} The other computer's clock, when its answer gave it. */
    this.peerTime = null;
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
  // URL drops a typed :80 (http's default), so look at the text for a port of its own.
  const typedPort = /^(?:https?:\/\/)?(?:\[[^\]]*\]|[^/:]*):(\d+)/i.exec(text)?.[1];
  const port = url.port ? Number(url.port) : typedPort ? Number(typedPort) : defaultPort;
  const host =
    url.hostname.includes(':') && !url.hostname.startsWith('[')
      ? `[${url.hostname}]`
      : url.hostname;
  return `http://${host}:${port}`;
}

/**
 * Whether an IP address is on a local network: private, link-local, loopback or carrier-grade
 * NAT (some event routers), never one on the internet.
 * @param {string} ip
 */
export function isLocalAddress(ip) {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    return lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
  }
  return false;
}

/**
 * The address a spare saves for its main computer (P12.9). An mDNS name may be the shared one
 * (`axtime.local`), which moves to the backup computer when it takes over, so a `.local` address
 * is swapped for the main computer's own IP address as it answered (`seenAt`), when that is a
 * local one. Any other address is kept as typed.
 * @param {string} baseUrl
 * @param {unknown} seenAt
 */
export function stablePeerAddress(baseUrl, seenAt) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return baseUrl;
  }
  if (!/\.local$/i.test(url.hostname) || typeof seenAt !== 'string') return baseUrl;
  const ip = seenAt.startsWith('::ffff:') ? seenAt.slice(7) : seenAt;
  if (!isIP(ip) || !isLocalAddress(ip)) return baseUrl;
  url.hostname = isIP(ip) === 6 ? `[${ip}]` : ip;
  return url.origin;
}

/**
 * Whether `http://host:port` points at a computer on the local network, so a typed address can't
 * make this server call out to the internet (the app is offline, and the setup routes need no
 * sign-in). `.local` names are mDNS names on this network; other names must resolve only to
 * local addresses.
 * @param {string} baseUrl
 * @param {(host: string) => Promise<{ address: string }[]>} [resolve]
 */
export async function isLocalTarget(
  baseUrl,
  resolve = (host) => lookup(host, { all: true, verbatim: true }),
) {
  let host;
  try {
    host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (isIP(host)) return isLocalAddress(host);
  if (/\.local$/i.test(host) || !host.includes('.')) {
    // An mDNS name, or a bare computer name the router's DNS knows: check what it resolves to
    // when it does, and let a name nobody answers for fail at the request instead.
    const found = await resolve(host).catch(() => []);
    return found.every((a) => isLocalAddress(a.address));
  }
  const found = await resolve(host).catch(() => []);
  return found.length > 0 && found.every((a) => isLocalAddress(a.address));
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
 * @param {() => boolean} [deps.canStandby] Whether this computer may still become a backup
 *   computer (it has no accounts of its own); checked again when the pair is saved.
 * @param {(baseUrl: string) => Promise<boolean>} [deps.allowTarget] Whether a typed address
 *   may be contacted (local network only).
 * @param {(role: 'single' | 'primary' | 'standby', previous: 'single' | 'primary' | 'standby') => void} [deps.onRoleChange]
 *   Called after this computer's role changed and was saved (P12.7 starts or stops copying).
 * @param {() => Promise<import('../mdns.js').FoundService[]>} [deps.browse] The AXti.me computers
 *   on the network (mDNS), to find a partner that moved to another address (P12.9c).
 * @param {() => string | void} [deps.beforeReplace] Keeps a backup of this computer's own data
 *   before it becomes a backup computer anyway (P12.9c), returning the backup's name without
 *   its extension; throws when it can't.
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
  canStandby = () => true,
  allowTarget = (baseUrl) => isLocalTarget(baseUrl),
  onRoleChange = () => {},
  browse = async () => [],
  beforeReplace = () => {},
}) {
  let node = loadNode(dataDir);
  /** When the partner was last looked for on the network (P12.9c). */
  let searchedAt = -Infinity;
  /** @type {Promise<boolean> | null} */
  let searching = null;

  /**
   * Saves a new role and tells the server (after saving, so a crash in between leaves the file
   * right).
   * @param {import('../standby/node.js').NodeState} next
   */
  function setNode(next) {
    const previous = node.role;
    node = next;
    saveNode(dataDir, node);
    if (previous !== node.role) {
      try {
        onRoleChange(node.role, previous);
      } catch (err) {
        log?.warn(`Couldn't switch to the new role: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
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
   * @property {number} clockOffset The main computer's clock minus this one's.
   * @property {'comparing' | 'waiting' | 'paired' | 'refused' | 'failed'} state
   * @property {string | null} problem
   * @property {boolean} replace This computer has data of its own, replaced by the copy (typed
   *   REPLACE, P12.9c).
   */
  /** @type {Outgoing | null} */
  let outgoing = null;

  const windowOpen = () => windowUntil !== null && clock() < windowUntil;

  function dropStaleIncoming() {
    // A request nobody has confirmed yet ends after a few minutes, so another computer can try;
    // one that either person confirmed waits for the window.
    if (
      incoming &&
      incoming.state === 'waiting' &&
      !incoming.mainConfirmed &&
      !incoming.spareConfirmed &&
      clock() - incoming.at > REQUEST_TTL_MS
    ) {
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
    // The same spare starting again replaces its own request (new keys, new number); the main
    // computer's "They match" names the number it saw, so a swapped-in request isn't confirmed.
    if (
      incoming &&
      incoming.state === 'waiting' &&
      (incoming.installId !== body.installId || incoming.mainConfirmed)
    ) {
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
      time: clock(),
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
    setNode({
      role: 'primary',
      peer: { installId: incoming.installId, name: incoming.name, address: incoming.address },
      keys: /** @type {import('../standby/crypto.js').PeerKeys} */ (incoming.keys),
      // Terms count takeovers within one pair: both computers start a new pair at 0 (P12.8).
      term: 0,
      pairedAt: clock(),
      clockOffset: 0,
    });
    incoming.state = 'paired';
    windowUntil = null;
    log?.info(`Paired with ${incoming.name} as this computer's backup`);
  }

  /**
   * The person at the main computer compares the numbers.
   * @param {boolean} match
   * @param {string} check The number on their screen when they pressed.
   */
  function confirmHere(match, check) {
    dropStaleIncoming();
    if (incoming?.state !== 'waiting' || !incoming.check) {
      throw new StandbyError('not_found', 'No computer is asking to pair right now');
    }
    if (incoming.check !== check) {
      throw new StandbyError(
        'conflict',
        'The number changed: the other computer started again. Compare the new number.',
        'changed',
      );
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
   * @param {{ id: string, match: boolean, cancel?: boolean }} body
   */
  function spareConfirmed(body) {
    const req = incomingById(body.id);
    if (req.state !== 'waiting') return { state: req.state };
    if (body.cancel) {
      incoming = null;
      return { state: 'refused' };
    }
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
    // Signed times are in the main computer's clock.
    const now = clock() + node.clockOffset;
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
    const here = clock();
    for (const [n, until] of seenNonces) if (until < here) seenNonces.delete(n);
    seenNonces.set(nonce, here + 2 * SIGNATURE_WINDOW_MS);
    return true;
  }

  /**
   * One request to the other computer, signed when keys are given.
   * @param {string} baseUrl
   * @param {string} route Under /api/v1.
   * @param {object} body
   * @param {import('../standby/crypto.js').PeerKeys | null} [keys]
   * @param {number} [clockOffset] Added to this clock for the signed time (the main computer's).
   * @param {number} [timeoutMs]
   */
  async function peerPost(
    baseUrl,
    route,
    body,
    keys = null,
    clockOffset = node.clockOffset,
    timeoutMs = PEER_TIMEOUT_MS,
    signal = undefined,
  ) {
    const pathname = `/api/v1${route}`;
    const text = JSON.stringify(body);
    /** @type {Record<string, string>} */
    const headers = {
      'Content-Type': 'application/json',
      'X-AXTime-Client': `axtime-rm/${version}`,
    };
    if (keys) {
      const time = clock() + clockOffset;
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
        signal: signal
          ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])
          : AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new StandbyError(
        'not_found',
        `Couldn’t reach ${baseUrl.replace(/^http:\/\//, '')}. Check it’s on and on this Wi-Fi.`,
        'unreachable',
      );
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = json?.error?.message ?? `The other computer answered ${res.status}`;
      const err = new StandbyError(
        res.status === 404 ? 'not_found' : res.status === 403 ? 'forbidden' : 'conflict',
        message,
        json?.error?.reason,
      );
      const peerTime = Number(res.headers.get('x-axtime-time'));
      if (Number.isSafeInteger(peerTime)) err.peerTime = peerTime;
      throw err;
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
   * @param {{ replace?: boolean }} [options] `replace`: this computer has data of its own, which
   *   the copy replaces (kept in a `before-replace` backup first).
   */
  async function join(baseUrl, { replace = false } = {}) {
    if (node.role !== 'single') {
      throw new StandbyError('conflict', 'This computer is already paired. Unpair it first.');
    }
    if (outgoing && (outgoing.state === 'comparing' || outgoing.state === 'waiting')) {
      throw new StandbyError('conflict', `This computer is already pairing with ${outgoing.name}`);
    }
    if (!(await allowTarget(baseUrl))) {
      throw new StandbyError(
        'validation',
        'That address isn’t on this network. Type the main computer’s address on the event Wi-Fi.',
        'not_local',
      );
    }
    const pair = newKeyPair();
    const nonce = newNonce();
    const hi = await peerPost(baseUrl, '/replica/pair/hello', {
      commit: commitment(pair.publicKey, nonce),
      name: install.name,
      installId: install.id,
      version,
      port: ownPort(),
      time: clock(),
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
      baseUrl: stablePeerAddress(baseUrl, hi.seenAt),
      id: String(hi.id),
      name: String(hi.name),
      installId: String(hi.installId),
      keys: deriveKeys(pair.privateKey, t.mainKey, t),
      check: checkNumber(t),
      clockOffset: Number.isSafeInteger(hi.time) ? hi.time - clock() : 0,
      state: 'comparing',
      problem: null,
      replace,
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
      await peerPost(
        out.baseUrl,
        '/replica/pair/confirm',
        { id: out.id, match },
        out.keys,
        out.clockOffset,
      );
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
          out.clockOffset,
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
        void abandon(out);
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
    // Someone may have finished this computer's setup while it paired (another tab): a computer
    // with accounts of its own never becomes a backup, since the copy would replace its data.
    /** The `before-replace` backup's name, which the old key and photos are kept under. */
    let keptAs = 'before-replace';
    /** This computer's own key, put back if the pair can't be saved. @type {Buffer | null} */
    let previousKey = null;
    if (out.replace) {
      // Its own data goes when the copy arrives: kept first, or it doesn't pair.
      try {
        keptAs = beforeReplace() || keptAs;
      } catch (err) {
        log?.warn(`Couldn't keep a backup before becoming a backup computer: ${err}`);
        return undoJoin(
          out,
          'Couldn’t keep a backup of this computer’s data first, so it didn’t pair. Check there is room on the disk.',
        );
      }
    } else if (!canStandby()) {
      return undoJoin(out, 'This computer has its own accounts now, so it can’t be a backup.');
    }
    if (sealedKey) {
      try {
        const key = open(out.keys.enc, Buffer.from(sealedKey, 'base64url'));
        // The spare's own data is replaced by the copy (P12.7), so its key goes too: the main
        // computer's saved passwords (MotorsportReg) must still open after a takeover.
        // A computer that had data of its own keeps its old key under the `before-replace`
        // backup's name: restoring that backup needs it to open its saved passwords (put back by
        // hand, as the guide says; backups never hold the key).
        const own = path.join(dataDir, SECRET_KEY_FILE);
        previousKey = existsSync(own) ? readFileSync(own) : null;
        if (out.replace && previousKey) copyFileSync(own, `${own}.${keptAs}`);
        writeFileSync(path.join(dataDir, SECRET_KEY_FILE), `${key.toString('base64')}\n`, {
          mode: 0o600,
        });
      } catch (err) {
        log?.warn(
          `Couldn't keep the main computer's secret.key: ${err instanceof Error ? err.message : err}`,
        );
        return undoJoin(
          out,
          `Couldn’t save ${out.name}’s key on this computer. Check the data folder can be written, then start again.`,
        );
      }
    }
    try {
      setNode({
        role: 'standby',
        peer: { installId: out.installId, name: out.name, address: out.baseUrl },
        keys: out.keys,
        term: 0,
        pairedAt: clock(),
        clockOffset: out.clockOffset,
      });
    } catch (err) {
      // Still this computer's own install: its key goes back as it was.
      log?.warn(`Couldn't save the pair: ${err instanceof Error ? err.message : err}`);
      if (sealedKey) restoreKey(previousKey);
      return undoJoin(
        out,
        'Couldn’t save the pair on this computer. Check the data folder can be written, then start again.',
      );
    }
    out.state = 'paired';
    log?.info(`Paired as the backup computer for ${out.name}`);
  }

  /**
   * Puts this computer's own key back (or removes the main computer's, when it had none).
   * @param {Buffer | null} previous
   */
  function restoreKey(previous) {
    const own = path.join(dataDir, SECRET_KEY_FILE);
    try {
      if (previous) writeFileSync(own, previous, { mode: 0o600 });
      else rmSync(own, { force: true });
    } catch (err) {
      log?.warn(`Couldn't put this computer's secret.key back: ${err}`);
    }
  }

  /**
   * The main computer saved the pair but this spare can't keep it: say why here and unpair the
   * main computer (signed with the pair's keys), so neither side is paired alone.
   * @param {Outgoing} out
   * @param {string} problem
   */
  function undoJoin(out, problem) {
    out.state = 'failed';
    out.problem = problem;
    void peerPost(
      out.baseUrl,
      '/replica/unpair',
      { installId: install.id },
      out.keys,
      out.clockOffset,
    ).catch(() => {});
  }

  /**
   * Tells the main computer this spare gave up on a request it may have confirmed, so the main
   * computer doesn't pair with a computer that no longer waits (best effort).
   * @param {Outgoing} out
   */
  async function abandon(out) {
    try {
      await peerPost(
        out.baseUrl,
        '/replica/pair/confirm',
        { id: out.id, match: false, cancel: true },
        out.keys,
        out.clockOffset,
      );
    } catch {
      // The main computer's request ends with its window anyway.
    }
  }

  async function cancelJoin() {
    const out = outgoing;
    outgoing = null;
    if (out && (out.state === 'comparing' || out.state === 'waiting')) await abandon(out);
    return status();
  }

  /** Unpairs here, and tells the partner when it can be reached. */
  async function unpair() {
    const { peer, keys, clockOffset } = node;
    setNode({ ...singleNode(), term: node.term });
    outgoing = null;
    incoming = null;
    windowUntil = null;
    if (peer && keys) {
      try {
        await peerPost(
          peer.address,
          '/replica/unpair',
          { installId: install.id },
          keys,
          clockOffset,
        );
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
    setNode({ ...singleNode(), term: node.term });
    return { ok: true };
  }

  // --- Take over, rejoin (P12.8) ----------------------------------------------------------

  /**
   * This backup computer becomes the main computer: the term goes up, so the old main computer,
   * when it next hears from this one, knows it was replaced. The clock offset stays: both
   * computers keep signing in the clock they agreed on.
   * @param {'took-over' | 'handed-over'} kind
   * @param {number | null} atSeq The last change the copy had.
   * @returns {number} The new term.
   */
  function becomePrimary(kind = 'took-over', atSeq = null) {
    if (node.role !== 'standby') {
      throw new StandbyError('conflict', 'This computer is not the backup computer.');
    }
    const term = node.term + 1;
    setNode({
      ...node,
      role: 'primary',
      term,
      notice: { kind, at: clock(), extra: 0, backup: null, atSeq },
    });
    return term;
  }

  /**
   * The partner took over (its term is higher): this computer stops being the main computer and
   * becomes its backup.
   * @param {number} term The partner's term.
   * @param {{ extra?: number, backup?: string | null }} [kept] Changes made here the partner never
   *   received, and the backup that keeps them.
   */
  function rejoinAsBackup(term, { extra = 0, backup = null } = {}) {
    if (node.role !== 'primary' || !(term > node.term)) return false;
    setNode({
      ...node,
      role: 'standby',
      term,
      notice: { kind: 'rejoined', at: clock(), extra, backup, atSeq: null },
    });
    return true;
  }

  /**
   * Asks the partner who is in charge (signed): its role and term.
   * @returns {Promise<{ role: string, term: number, atSeq: number | null }>}
   */
  async function askTerm() {
    const { peer, keys, clockOffset } = node;
    if (!peer || !keys) throw new StandbyError('conflict', 'Not paired');
    const answer = await peerPost(
      peer.address,
      '/replica/term',
      // A main computer that took over says where its copy ended, so the old one can keep the
      // changes made after that (take over anyway, while it was still running).
      {
        role: node.role,
        term: node.term,
        atSeq: node.role === 'primary' ? (node.notice?.atSeq ?? null) : null,
      },
      keys,
      clockOffset,
    );
    return {
      role: String(answer.role),
      term: Number(answer.term),
      atSeq: Number.isSafeInteger(answer.atSeq) ? Number(answer.atSeq) : null,
    };
  }

  /**
   * The partner stopped answering at its saved address: it may have a new one (the router gave
   * it another, or it moved from cable to Wi-Fi). Looks on the network for its Bonjour record
   * (`iid`, from its install id), checks the computer there says it is the partner, and saves the
   * new address. At most every 30 s; a partner that is really off costs one short search. The
   * signed copy stream stays the authority: a computer that only claims the install id can't
   * answer it.
   * @returns {Promise<boolean>} Whether a new address was saved.
   */
  /**
   * Whether the computer at `url` holds this pair's signing key.
   * @param {string} url
   */
  async function proves(url) {
    const keys = node.keys;
    if (!keys) return false;
    const challenge = newNonce();
    try {
      const answer = await peerPost(url, '/replica/prove', { challenge }, keys);
      const expected = Buffer.from(proofOf(keys.mac, challenge));
      const got = Buffer.from(String(answer?.proof ?? ''));
      return got.length === expected.length && timingSafeEqual(got, expected);
    } catch {
      return false;
    }
  }

  function findPartner() {
    const peer = node.peer;
    if (!peer || node.role === 'single') return Promise.resolve(false);
    if (searching) return searching;
    if (clock() - searchedAt < FIND_PARTNER_EVERY_MS) return Promise.resolve(false);
    searchedAt = clock();
    const other = node.role === 'primary' ? 'standby' : 'primary';
    // The pair this search is for: unpaired, paired again (new keys, even with the same partner)
    // or a new term meanwhile, and what it found is not for the pair there is now.
    const pairedWith = node.keys;
    const term = node.term;
    searching = (async () => {
      const tag = installTag(peer.installId);
      const found = await browse().catch(() => []);
      for (const service of found) {
        if (service.txt?.iid !== tag || !isLocalAddress(service.address)) continue;
        const url = `http://${service.address}:${service.port}`;
        if (url === peer.address) continue;
        const there = await probe(url);
        if (there?.installId !== peer.installId || there.role !== other) continue;
        // The install id and its tag are public: only the pair's key proves it is the partner.
        if (!(await proves(url))) continue;
        // Unpaired or paired again meanwhile: leave the new pair alone.
        if (
          node.peer?.installId !== peer.installId ||
          node.keys !== pairedWith ||
          node.term !== term
        ) {
          return false;
        }
        setNode({ ...node, peer: { ...node.peer, address: url } });
        log?.info(`Found ${peer.name} at a new address: ${service.address}:${service.port}`);
        return true;
      }
      return false;
    })().finally(() => {
      searching = null;
    });
    return searching;
  }

  return {
    findPartner,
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
    becomePrimary,
    rejoinAsBackup,
    askTerm,
    /** The pair as saved (role, partner, keys). */
    node: () => node,
    /** This computer's idea of the main computer's clock (its own, on the main computer). */
    mainClock: () => clock() + node.clockOffset,
    /**
     * The main computer's clock as the backup computer last heard it (the copy stream, P12.7):
     * a Pi with no clock battery that starts offline, or a clock set right once the internet
     * is back, would otherwise sign every request outside the window. Saved only when it moved.
     * @param {number} mainTime The main computer's clock, epoch ms.
     */
    heardMainClock(mainTime) {
      if (node.role !== 'standby' || !Number.isSafeInteger(mainTime)) return;
      const offset = mainTime - clock();
      if (Math.abs(offset - node.clockOffset) < CLOCK_SAVE_MS) return;
      setNode({ ...node, clockOffset: offset });
    },
    /**
     * A signed request to the paired computer (the copy stream, P12.7).
     * @param {string} route Under /api/v1.
     * @param {object} body
     */
    /**
     * @param {string} route
     * @param {object} body
     * @param {{ signal?: AbortSignal }} [options] `signal` ends the request early.
     */
    signedPost(route, body, { signal } = {}) {
      const { peer, keys, clockOffset } = node;
      if (!peer || !keys) return Promise.reject(new StandbyError('conflict', 'Not paired'));
      // A snapshot, or a photo original (several MB), can take a while on weak Wi-Fi.
      const timeout =
        route === '/replica/snapshot' || route === '/replica/photo'
          ? SNAPSHOT_TIMEOUT_MS
          : CHANGES_TIMEOUT_MS;
      return peerPost(peer.address, route, body, keys, clockOffset, timeout, signal);
    },
  };
}
