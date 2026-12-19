// SPDX-License-Identifier: AGPL-3.0-only

// Text for the Backups page (phase-08 P8.5).

/** What people see for each kind of backup. */
export const KIND_LABELS = Object.freeze({
  manual: 'Made by hand',
  daily: 'Daily',
  'before-upgrade': 'Before an upgrade',
  'before-restore': 'Before a restore',
  'before-import': 'Before an RM 2 import',
  'before-unpair': 'Before this backup computer was unpaired',
  'before-rejoin': 'Changes the new main computer never received',
  'before-replace': 'Before this computer became a backup computer',
});
/** The word to type before this computer's data is replaced by a main computer's copy. */
export const REPLACE_WORD = 'REPLACE';

/** The word to type before a restore replaces everything. */
export const CONFIRM_WORD = 'RESTORE';

/**
 * @param {number} bytes
 * @returns {string}
 */
export function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  // Drive sizes: a USB stick's free space read "1073741824.0 MB" before.
  if (bytes < 1024 ** 4) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${(bytes / 1024 ** 4).toFixed(1)} TB`;
}

/**
 * @param {string} typed
 * @returns {boolean}
 */
export function confirmed(typed) {
  return typed.trim().toUpperCase() === CONFIRM_WORD;
}
