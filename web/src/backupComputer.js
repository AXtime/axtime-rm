// SPDX-License-Identifier: AGPL-3.0-only

// How the backup computer is doing, in one word everywhere (phase 12, P12.7): the chip on the
// Time Keeper, the red bar, the event home line, the Overview tile and the backup computer's own
// status strip all read it from here. On screen: "main computer" and "backup computer".

/**
 * @typedef {object} BackupHealth
 * @property {'primary' | 'standby'} role
 * @property {'not-connected' | 'catching-up' | 'in-sync' | 'behind' | 'lost-contact' | 'waiting' | 'problem'} state
 * @property {number} seq The last change the backup computer has.
 * @property {number} behindBy Changes it doesn't have yet.
 * @property {number | null} heardAt When the other computer was last heard, epoch ms.
 * @property {string | null} [problem]
 * @property {boolean} [unpaired]
 */

/** @typedef {{ tone: 'ok' | 'info' | 'warn' | 'danger' | 'muted', word: string, text: string }} HealthLine */

/** @param {number | null} at */
const timeOf = (at) =>
  at === null ? '' : new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * The main computer's view of its backup computer.
 * @param {BackupHealth | null | undefined} health
 * @returns {HealthLine}
 */
export function mainHealthLine(health) {
  if (!health) return { tone: 'muted', word: 'None', text: 'No backup computer' };
  switch (health.state) {
    case 'in-sync':
      return { tone: 'ok', word: 'In sync', text: 'Backup: in sync' };
    case 'catching-up':
      return { tone: 'info', word: 'Catching up', text: 'Backup: catching up' };
    case 'behind':
      return {
        tone: 'warn',
        word: 'Behind',
        text: `Backup: ${health.behindBy} ${health.behindBy === 1 ? 'change' : 'changes'} behind`,
      };
    case 'lost-contact':
      return {
        tone: 'danger',
        word: 'No contact',
        text: `Backup: no contact since ${timeOf(health.heardAt)}`,
      };
    default:
      return { tone: 'muted', word: 'Not connected', text: 'Backup not connected' };
  }
}

/**
 * The backup computer's view of its main computer.
 * @param {BackupHealth | null | undefined} health
 * @param {string} mainName
 * @returns {HealthLine}
 */
export function backupHealthLine(health, mainName) {
  if (!health) return { tone: 'muted', word: 'Starting', text: `Backup for ${mainName}` };
  switch (health.state) {
    case 'in-sync':
      return { tone: 'ok', word: 'In sync', text: `In sync with ${mainName}` };
    case 'catching-up':
      return {
        tone: 'info',
        word: 'Catching up',
        text:
          health.behindBy > 0
            ? `Copying from ${mainName}: ${health.behindBy} to go`
            : `Copying from ${mainName}`,
      };
    case 'lost-contact':
      return {
        tone: 'danger',
        word: 'No contact',
        text: `No contact with ${mainName} since ${timeOf(health.heardAt)}`,
      };
    case 'problem':
      return { tone: 'danger', word: 'Problem', text: health.problem ?? 'Something is wrong' };
    default:
      return { tone: 'muted', word: 'Waiting', text: `Waiting for ${mainName}` };
  }
}

/** Which screen the backup computer shows, remembered on that computer. */
export const BACKUP_SCREEN_KEY = 'axtime.backupScreen';

/** @returns {'time-keeper' | 'announcer'} */
export function backupScreen() {
  try {
    return localStorage.getItem(BACKUP_SCREEN_KEY) === 'announcer' ? 'announcer' : 'time-keeper';
  } catch {
    return 'time-keeper';
  }
}

/** @param {'time-keeper' | 'announcer'} screen */
export function rememberBackupScreen(screen) {
  try {
    localStorage.setItem(BACKUP_SCREEN_KEY, screen);
  } catch {
    // Private browsing: it just isn't remembered.
  }
}
