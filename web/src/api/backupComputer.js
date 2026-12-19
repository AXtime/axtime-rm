// SPDX-License-Identifier: AGPL-3.0-only
import { del, get, post } from './client.js';

/**
 * Pairing a backup computer (phase 12, P12.6). On screen: "main computer" and "backup computer".
 * @typedef {object} BackupComputerStatus
 * @property {'single' | 'primary' | 'standby'} role
 * @property {{ name: string, address: string, installId: string } | null} peer
 * @property {number | null} pairedAt Epoch ms.
 * @property {{ until: number, request: { name: string, address: string, check: string | null, confirmed: boolean } | null } | null} window
 *   The main computer is waiting for a backup computer until `until`.
 * @property {{ name: string, address: string, check: string, state: 'comparing' | 'waiting' | 'paired' | 'refused' | 'failed', problem: string | null } | null} joining
 *   This computer is pairing as a backup computer.
 * @property {import('../backupComputer.js').BackupHealth | null} [health] How the copy is doing
 *   (P12.7).
 */

/**
 * What this computer is, for anyone (the backup computer's own screens open without sign-in).
 * @typedef {object} BackupState
 * @property {'single' | 'primary' | 'standby'} role
 * @property {string | null} peerName The main computer's name, on a backup computer.
 * @property {import('../backupComputer.js').BackupHealth | null} health On a backup computer.
 * @property {{ id: number, name: string, clubShort: string } | null} liveEvent On a backup
 *   computer: the event its screen follows.
 * @property {import('../backupComputer.js').RoleNotice | null} [notice] The last switch (P12.8).
 * @property {{ offered: boolean, reason: 'talking' | 'never-heard' | 'problem' | 'no-copy' | 'not-backup' | null, behindBy: number, heardAt: number | null } | null} [takeOver]
 *   On a backup computer: whether Take over is offered now, or why not.
 */

/** @returns {Promise<BackupState>} */
export const getBackupState = () => get('/backup-computer/state');

// --- Take over and hand over (P12.8) --------------------------------------------------------

/**
 * @typedef {object} TakeOverPorts
 * @property {{ path: string, manufacturer?: string }[]} ports
 * @property {string | null} error
 * @property {{ port: string, interface: string, baud: number, enabled: boolean } | null} mainTimer
 */

/** On the backup computer, before anyone signs in. @returns {Promise<TakeOverPorts>} */
export const getTakeOverPorts = () => get('/backup-computer/take-over/ports');

/**
 * @param {{ pin?: string, username?: string, password?: string, anyway?: boolean,
 *   timer?: { port: string, interface: string, baud: number } | null }} body
 * @returns {Promise<{ term: number, me: import('./auth.js').Me }>}
 */
export const takeOver = (body) => post('/backup-computer/take-over', body);

/** On the main computer. @returns {Promise<{ term: number }>} */
export const handOver = () => post('/backup-computer/hand-over', {});

/**
 * An AXti.me computer found on the Wi-Fi.
 * @typedef {object} BackupCandidate
 * @property {string} address
 * @property {string} name
 * @property {string} installId
 * @property {string} version
 * @property {'single' | 'primary' | 'standby'} role
 * @property {boolean} accepting Waiting for a backup computer now.
 * @property {string[]} clubs
 * @property {string | null} liveEvent
 */

// --- On the main computer ----------------------------------------------------------------

/** @returns {Promise<{ status: BackupComputerStatus }>} */
export const getBackupComputer = () => get('/backup-computer');

/** @returns {Promise<{ status: BackupComputerStatus }>} */
export const openPairingWindow = () => post('/backup-computer/window', {});

/** @returns {Promise<{ status: BackupComputerStatus }>} */
export const closePairingWindow = () => del('/backup-computer/window');

/**
 * @param {boolean} match
 * @param {string} check The number on screen when the person pressed.
 * @returns {Promise<{ status: BackupComputerStatus }>}
 */
export const confirmPairing = (match, check) => post('/backup-computer/confirm', { match, check });

/** @returns {Promise<{ status: BackupComputerStatus }>} */
export const unpairBackupComputer = () => del('/backup-computer');

// --- On the spare, during setup ------------------------------------------------------------

/** @returns {Promise<{ status: BackupComputerStatus }>} */
export const getSetupBackup = () => get('/setup/backup-computer');

/** @returns {Promise<{ candidates: BackupCandidate[] }>} */
export const findMainComputers = () => get('/setup/backup-computer/candidates');

/** @param {string} address @returns {Promise<{ status: BackupComputerStatus }>} */
export const joinMainComputer = (address) => post('/setup/backup-computer', { address });

/** @param {boolean} match @returns {Promise<{ status: BackupComputerStatus }>} */
export const confirmJoin = (match) => post('/setup/backup-computer/confirm', { match });

/** @returns {Promise<{ status: BackupComputerStatus }>} */
export const cancelJoin = () => del('/setup/backup-computer');

/** Unpairs the spare from its setup screen. @returns {Promise<{ status: BackupComputerStatus }>} */
export const unpairFromSetup = () => del('/setup/backup-computer/pair');

// --- A computer with data of its own becomes the backup computer anyway (P12.9c) ------------

/** @returns {Promise<{ candidates: BackupCandidate[] }>} */
export const findMainComputersToReplace = () => get('/backup-computer/replace/candidates');

/**
 * @param {string} address
 * @param {string} confirm The typed word (REPLACE).
 * @returns {Promise<{ status: BackupComputerStatus }>}
 */
export const startReplace = (address, confirm) =>
  post('/backup-computer/replace', { address, confirm });

/** @param {boolean} match @returns {Promise<{ status: BackupComputerStatus }>} */
export const confirmReplace = (match) => post('/backup-computer/replace/confirm', { match });

/** @returns {Promise<{ status: BackupComputerStatus }>} */
export const cancelReplace = () => del('/backup-computer/replace');
