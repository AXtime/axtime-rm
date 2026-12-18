// SPDX-License-Identifier: AGPL-3.0-only
import {
  Activity,
  Archive,
  Building2,
  Cable,
  CircleArrowUp,
  FileInput,
  FlaskConical,
  LayoutDashboard,
  Monitor,
  Radio,
} from '@lucide/vue';
import { backupHealthLine, mainHealthLine } from './backupComputer.js';
import { interfaceLabel, stateHelp, stateLabel } from './hardware.js';
import { diskSize } from './serverSettings.js';
import { usbWarningText } from './usbBackup.js';

// The Server settings area: its menu, and the status tiles on its Overview, so an admin sees at a
// glance whether the timer, the backups and the disk are ready for race day.

/**
 * @typedef {'ok' | 'warn' | 'bad' | 'muted'} Tone
 * @typedef {{ tone: Tone, value: string, detail: string }} Tile
 * @typedef {import('../../server/src/auth/permissions.js').Permission} Permission
 * @typedef {(permission: Permission) => boolean} Can
 */

/**
 * @typedef {object} ServerNavItem
 * @property {string} label
 * @property {string} to
 * @property {import('vue').Component} icon
 * @property {Permission} permission
 */

/** @type {ServerNavItem[]} */
const MAIN = [
  { label: 'Overview', to: '/server', icon: LayoutDashboard, permission: 'server.manage' },
  { label: 'Timer', to: '/server/timer', icon: Cable, permission: 'server.manage' },
  { label: 'Backups', to: '/server/backups', icon: Archive, permission: 'backups.manage' },
  { label: 'Updates', to: '/server/updates', icon: CircleArrowUp, permission: 'server.manage' },
  { label: 'Clubs', to: '/server/clubs', icon: Building2, permission: 'clubs.create' },
  { label: 'Activity', to: '/server/activity', icon: Activity, permission: 'server.manage' },
  { label: 'This computer', to: '/server/computer', icon: Monitor, permission: 'server.manage' },
];

/** Jobs done now and then, kept under the main menu. @type {ServerNavItem[]} */
const MORE = [
  { label: 'Timer test', to: '/timer-test', icon: Radio, permission: 'server.manage' },
  { label: 'Import from RM 2', to: '/import-rm', icon: FileInput, permission: 'clubs.create' },
  { label: 'Demo club', to: '/demo', icon: FlaskConical, permission: 'clubs.create' },
];

/**
 * The Server settings menu for this login: club admins see the computer's pages, the install's
 * owner also sees Backups and Clubs (only the owner may handle every club's data).
 * @param {Can} can
 * @returns {{ main: ServerNavItem[], more: ServerNavItem[] }}
 */
export function serverNav(can) {
  return {
    main: MAIN.filter((i) => can(i.permission)),
    more: MORE.filter((i) => can(i.permission)),
  };
}

/**
 * The Timer tile.
 * @param {import('./api/hardware.js').HardwareReply | null} reply
 * @param {{ locked?: boolean }} [opts] locked: a live event's club has the timer (403)
 * @returns {Tile}
 */
export function timerTile(reply, { locked = false } = {}) {
  if (locked) {
    return {
      tone: 'muted',
      value: 'With the live event',
      detail: 'The live event’s staff change the timer on its Hardware page.',
    };
  }
  if (!reply) return { tone: 'muted', value: 'Can’t be read', detail: 'Try again in a moment.' };
  const { status, live } = reply;
  const { settings } = status;
  if (status.state === 'disabled') {
    return {
      tone: 'muted',
      value: 'Off',
      detail: 'Times come only from the Manual Timer and the Time Keeper.',
    };
  }
  const state = stateLabel(status.state);
  if (status.state === 'connected' && !status.garbled) {
    const parts = [
      interfaceLabel(settings.interface),
      settings.port ? `on ${settings.port}` : '',
      `${settings.baud ?? 9600} baud`,
    ].filter(Boolean);
    return {
      tone: 'ok',
      value: state.label,
      detail: `${parts.join(', ')}.${live ? ` Feeding ${live.name}.` : ' No event is live.'}`,
    };
  }
  if (status.garbled) {
    return {
      tone: 'bad',
      value: 'Unreadable data',
      detail: 'Check the interface, the speed and the cable.',
    };
  }
  const tone = state.tone === 'ok' || state.tone === 'muted' ? 'muted' : state.tone;
  return { tone, value: state.label, detail: status.error || stateHelp(status, live) };
}

/** @param {number} at @param {number} now */
function whenText(at, now) {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { timeStyle: 'short' });
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return `Today, ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  return d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The Backups tile: the newest backup. AXti.me makes one each day, so one older than two days
 * means the server was off or something is wrong.
 * @param {{ createdAt: number }[]} items
 * @param {number} now epoch ms
 * @returns {Tile}
 */
export function backupTile(items, now) {
  if (items.length === 0) {
    return {
      tone: 'warn',
      value: 'No backups yet',
      detail: 'Make one now, then copy it somewhere safe.',
    };
  }
  const newest = items.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
  const count = `${items.length} ${items.length === 1 ? 'backup' : 'backups'} on this computer.`;
  const old = now - newest.createdAt > 2 * DAY_MS;
  return {
    tone: old ? 'warn' : 'ok',
    value: whenText(newest.createdAt, now),
    detail: old ? `The last backup is old. ${count}` : `Last backup made. ${count}`,
  };
}

/**
 * The USB live backup tile.
 * @param {import('./api/usbBackup.js').UsbBackupStatus | null} status
 * @returns {Tile}
 */
export function usbTile(status) {
  if (!status) return { tone: 'muted', value: 'Can’t be read', detail: 'Try again in a moment.' };
  if (!status.enabled) {
    return {
      tone: 'warn',
      value: 'Off',
      detail:
        'Keep a live copy on a USB drive, so another computer can carry on if this one fails.',
    };
  }
  if (status.warning) return { tone: 'bad', value: 'Stopped', detail: usbWarningText(status) };
  if (status.state === 'ok') {
    return { tone: 'ok', value: 'Up to date', detail: `On ${status.drive ?? 'the USB drive'}.` };
  }
  return {
    tone: 'muted',
    value: status.state === 'copying' ? 'Copying…' : 'Waiting',
    detail: status.message,
  };
}

/** The health tones in the tiles' tones. */
const TILE_TONES = /** @type {const} */ ({
  ok: 'ok',
  info: 'muted',
  warn: 'warn',
  danger: 'bad',
  muted: 'muted',
});

/**
 * The Backup computer tile (phase 12, P12.6; health since P12.7).
 * @param {import('./api/backupComputer.js').BackupComputerStatus | null} status
 * @returns {Tile}
 */
export function backupComputerTile(status) {
  if (!status) return { tone: 'muted', value: 'Can’t be read', detail: 'Try again in a moment.' };
  if (status.role === 'standby') {
    const line = backupHealthLine(status.health, status.peer?.name ?? 'the main computer');
    return { tone: TILE_TONES[line.tone], value: 'This is the backup', detail: `${line.text}.` };
  }
  if (status.peer) {
    const line = mainHealthLine(status.health);
    return {
      tone: status.health ? TILE_TONES[line.tone] : 'ok',
      value: status.health ? line.word : 'Paired',
      detail: `${status.peer.name} is the backup computer.`,
    };
  }
  if (status.window) {
    return { tone: 'muted', value: 'Waiting', detail: 'Waiting for a backup computer to pair.' };
  }
  return {
    tone: 'muted',
    value: 'None',
    detail: 'A second laptop or Pi on this Wi-Fi can keep a copy and take over.',
  };
}

/**
 * The Updates tile. Nothing is asked of GitHub here: the check runs only when pressed.
 * @param {Pick<import('./api/server.js').ServerInfo, 'version' | 'updates' | 'eventsNow'>} info
 * @returns {Tile}
 */
export function updatesTile(info) {
  if (!info.updates.enabled) {
    return {
      tone: 'muted',
      value: info.version,
      detail: 'Checking for updates is turned off on this computer.',
    };
  }
  if (info.eventsNow.length) {
    const names = info.eventsNow.map((e) => e.name).join(', ');
    return {
      tone: 'muted',
      value: info.version,
      detail: `Upgrade after ${names}, not on race day.`,
    };
  }
  return {
    tone: 'muted',
    value: info.version,
    detail: 'Check for a newer version early in the week after an event.',
  };
}

/**
 * The disk tile: free space, and the photos on it (phase-13).
 * @param {import('./api/server.js').ServerInfo['photos']} photos
 * @returns {Tile}
 */
export function diskTile(photos) {
  const held =
    photos.photos === 0
      ? 'No photos yet.'
      : `${photos.photos} ${photos.photos === 1 ? 'photo uses' : 'photos use'} ${diskSize(photos.bytes)}.`;
  if (!photos.roomForEventPhotos) {
    return {
      tone: 'bad',
      value: `${diskSize(photos.freeBytes)} free`,
      detail: `Less than 2 GB free, so event photos can’t be sent. ${held}`,
    };
  }
  return { tone: 'ok', value: `${diskSize(photos.freeBytes)} free`, detail: held };
}

/**
 * The Clubs tile.
 * @param {{ name: string }[]} clubs
 * @returns {Tile}
 */
export function clubsTile(clubs) {
  if (clubs.length === 0)
    return { tone: 'warn', value: 'No clubs', detail: 'Add a club to start.' };
  return {
    tone: 'muted',
    value: `${clubs.length} ${clubs.length === 1 ? 'club' : 'clubs'}`,
    detail: clubs.map((c) => c.name).join(', '),
  };
}
