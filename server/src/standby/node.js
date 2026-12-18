// SPDX-License-Identifier: AGPL-3.0-only

// This computer's part in a pair (phase 12, P12.6): single, primary (the main computer) or
// standby (the backup computer), with its partner and the keys agreed at pairing. Kept in the
// data folder as `node.json`, not in the database, because the database is what gets copied:
// each computer must keep its own role.

import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const NODE_FILE = 'node.json';

const KEY = /^[\w-]{43}$/;
const INSTALL_ID = /^[0-9a-f-]{36}$/;
/** @param {unknown} v */
const text = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200;

/**
 * @typedef {object} Peer
 * @property {string} installId
 * @property {string} name The partner's computer name.
 * @property {string} address `http://host:port` where it was last reached.
 */

/**
 * @typedef {object} NodeState
 * @property {'single' | 'primary' | 'standby'} role
 * @property {Peer | null} peer
 * @property {import('./crypto.js').PeerKeys | null} keys
 * @property {number} term Goes up at each takeover (P12.8).
 * @property {number | null} pairedAt Epoch ms.
 * @property {number} clockOffset Milliseconds to add to this computer's clock to get the main
 *   computer's: signed times are in the main computer's clock (0 on the main computer).
 * @property {RoleNotice | null} [notice] What the last change of role did, for the screens
 *   (P12.8): a takeover here, or rejoining as the backup after the partner took over.
 */

/**
 * @typedef {object} RoleNotice
 * @property {'took-over' | 'rejoined' | 'handed-over'} kind
 * @property {number} at Epoch ms.
 * @property {number} extra Changes made here that the other computer never received (rejoined).
 * @property {string | null} backup The backup that keeps them, if any.
 * @property {number | null} [atSeq] Took over: the last change the copy had, so the old main
 *   computer can tell which of its changes never arrived.
 */

/** @param {any} raw @returns {RoleNotice | null} */
function noticeOf(raw) {
  if (
    !raw ||
    !['took-over', 'rejoined', 'handed-over'].includes(raw.kind) ||
    !Number.isSafeInteger(raw.at)
  ) {
    return null;
  }
  return {
    kind: raw.kind,
    at: raw.at,
    extra: Number.isSafeInteger(raw.extra) && raw.extra > 0 ? raw.extra : 0,
    backup: text(raw.backup) ? String(raw.backup) : null,
    atSeq: Number.isSafeInteger(raw.atSeq) && raw.atSeq >= 0 ? raw.atSeq : null,
  };
}

/** @returns {NodeState} */
export function singleNode() {
  return {
    role: 'single',
    peer: null,
    keys: null,
    term: 0,
    pairedAt: null,
    clockOffset: 0,
    notice: null,
  };
}

/**
 * Reads `node.json`; a missing or damaged file is a single computer (the safe reading: it then
 * never takes a role it can't prove).
 * @param {string} dataDir
 * @returns {NodeState}
 */
export function loadNode(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(path.join(dataDir, NODE_FILE), 'utf8'));
    if (
      raw &&
      (raw.role === 'primary' || raw.role === 'standby') &&
      typeof raw.peer?.installId === 'string' &&
      INSTALL_ID.test(raw.peer.installId) &&
      text(raw.peer.name) &&
      text(raw.peer.address) &&
      /^http:\/\//.test(raw.peer.address) &&
      typeof raw.keys?.enc === 'string' &&
      KEY.test(raw.keys.enc) &&
      typeof raw.keys?.mac === 'string' &&
      KEY.test(raw.keys.mac)
    ) {
      return {
        role: raw.role,
        peer: {
          installId: String(raw.peer.installId),
          name: String(raw.peer.name),
          address: String(raw.peer.address),
        },
        keys: { enc: String(raw.keys.enc), mac: String(raw.keys.mac) },
        term: Number.isSafeInteger(raw.term) && raw.term >= 0 ? raw.term : 0,
        pairedAt: Number.isSafeInteger(raw.pairedAt) ? raw.pairedAt : null,
        clockOffset: Number.isSafeInteger(raw.clockOffset) ? raw.clockOffset : 0,
        notice: noticeOf(raw.notice),
      };
    }
  } catch {
    // Not paired.
  }
  return singleNode();
}

/**
 * Writes `node.json` in one step (a temp file renamed over it), readable by this user only.
 * @param {string} dataDir
 * @param {NodeState} state
 */
export function saveNode(dataDir, state) {
  const file = path.join(dataDir, NODE_FILE);
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(temp, 0o600);
  } catch {
    // Windows: no POSIX modes.
  }
  renameSync(temp, file);
}
