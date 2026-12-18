// SPDX-License-Identifier: AGPL-3.0-only

// Finding USB drives for the live backup (phase 12, P12.3). Only mounted drives that the OS
// shows as separate volumes are offered; nothing here mounts, formats or writes.

import { access, readdir, readFile, realpath, stat, statfs } from 'node:fs/promises';
import path from 'node:path';

/** The folder made on a drive chosen for the live backup, unless another is named. */
export const BACKUP_FOLDER = 'AXtime Backup';
/** How deep below a drive's top a backup folder may be, and still be found on it. */
export const MAX_FOLDER_DEPTH = 3;
/** How many folders on a drive are looked in for a backup, at most. */
export const MAX_FOLDERS_LOOKED = 2000;
/** The copy of the database inside it. */
export const COPY_FILE = 'axtime-live.db';
/** Where `axtime install-service` mounts a drive labelled AXTIME on Linux (P12.3). */
export const LINUX_SERVICE_MOUNT = '/media/axtime-backup';
/** The volume label that the Linux service's udev rule mounts at LINUX_SERVICE_MOUNT. */
export const USB_LABEL = 'AXTIME';
/**
 * Where `systemd-mount` puts any other USB drive that the Linux service's udev rule mounts
 * (`/run/media/system/<label>`); `candidateMounts` looks under `/run/media` already.
 */
export const LINUX_OTHER_MOUNTS = '/run/media/system';

/**
 * @typedef {object} Drive
 * @property {string} path Where the drive is mounted.
 * @property {string} label Its name as people see it (the folder name of the mount).
 * @property {number | null} freeBytes
 * @property {number | null} totalBytes
 * @property {boolean} hasBackup Whether it already holds a USB backup.
 * @property {UsbBackupInfo | null} backup What that backup is, when there is one: the one in
 *   `AXtime Backup`, else the newest one found up to MAX_FOLDER_DEPTH folders down.
 */

/**
 * A USB live backup on a drive, as its manifest and files tell, without opening the database
 * (restore copies it off the drive first).
 * @typedef {object} UsbBackupInfo
 * @property {string} folder The folder holding it.
 * @property {string | null} installId The computer that writes it.
 * @property {string | null} computer That computer's name.
 * @property {string[]} clubs
 * @property {number} lastWrittenAt Epoch ms the copy last changed.
 */

// Everything here is asynchronous: a drive that stopped answering must not hold up the server
// (file system calls on a dead mount can hang).

/** @param {string} dir @returns {Promise<string[]>} */
async function subfolders(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

/** @param {string} dir */
async function isDir(dir) {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether a folder is where a drive is mounted, not just an empty folder on this computer's own
 * disk (an unmounted `/mnt/usb`, or the folder a pulled stick left behind): a mount point sits
 * on another device than its parent.
 * @param {string} dir
 */
export async function isMountPoint(dir) {
  try {
    const [own, parent] = await Promise.all([stat(dir), stat(path.dirname(dir))]);
    return own.isDirectory() && own.dev !== parent.dev;
  } catch {
    return false;
  }
}

/**
 * @param {string[]} dirs
 * @param {(dir: string) => Promise<boolean>} keep
 */
async function filterAsync(dirs, keep) {
  const kept = await Promise.all(dirs.map(keep));
  return dirs.filter((_, i) => kept[i]);
}

/**
 * Folders where a removable drive is mounted now, per OS.
 * @param {NodeJS.Platform} platform
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<string[]>}
 */
export async function candidateMounts(platform, env) {
  if (platform === 'win32') {
    const system = (env.SystemDrive ?? 'C:').toUpperCase();
    /** @type {string[]} */
    const letters = [];
    for (let code = 'D'.charCodeAt(0); code <= 'Z'.charCodeAt(0); code++) {
      const drive = `${String.fromCharCode(code)}:`;
      if (drive !== system) letters.push(`${drive}\\`);
    }
    // A drive letter is a volume of its own.
    return filterAsync(letters, isDir);
  }
  // macOS: /Volumes also lists the startup disk, as a link to /; the mount check drops it.
  const dirs =
    platform === 'darwin'
      ? await subfolders('/Volumes')
      : [
          LINUX_SERVICE_MOUNT,
          // Desktop Linux mounts drives at /media/<user>/<label> or /run/media/<user>/<label>.
          ...(
            await Promise.all(
              (
                await subfolders('/media')
              )
                .filter((dir) => dir !== LINUX_SERVICE_MOUNT)
                .map(subfolders),
            )
          ).flat(),
          ...(await Promise.all((await subfolders('/run/media')).map(subfolders))).flat(),
          ...(await subfolders('/mnt')),
        ];
  return filterAsync(dirs, isMountPoint);
}

/**
 * A drive's name as people see it: the folder it is mounted at, or a Windows drive root itself.
 * @param {string} mount
 */
export function driveLabel(mount) {
  return path.basename(mount.replace(/[\\/]+$/, '')) || mount;
}

/**
 * The drives a live backup can go on.
 *
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string[]} [options.extraRoots] Folders whose subfolders count as drives too, without
 *   the mount check (`AXTIME_USB_ROOTS`, for tests, the e2e suite and the executable smoke test).
 * @param {boolean} [options.systemMounts] Also look where the OS mounts drives (off in tests).
 * @returns {Promise<Drive[]>}
 */
export async function listDrives({
  platform = process.platform,
  env = process.env,
  extraRoots = (env.AXTIME_USB_ROOTS ?? '').split(path.delimiter).filter(Boolean),
  systemMounts = true,
} = {}) {
  const mounts = [
    ...(await Promise.all(extraRoots.map(subfolders))).flat(),
    ...(systemMounts ? await candidateMounts(platform, env) : []),
  ];
  const unique = [...new Set(mounts)];
  return Promise.all(
    unique.map(async (mount) => {
      let freeBytes = null;
      let totalBytes = null;
      try {
        const fs = await statfs(mount);
        freeBytes = fs.bavail * fs.bsize;
        totalBytes = fs.blocks * fs.bsize;
      } catch {
        // Some mounts (network shares, odd file systems) don't say; still offered.
      }
      const backup = await findDriveBackup(mount);
      const hasBackup = backup !== null;
      return {
        path: mount,
        label: driveLabel(mount),
        freeBytes,
        totalBytes,
        hasBackup,
        backup,
      };
    }),
  );
}

/**
 * The manifest the USB writer keeps beside the copy, or null.
 * @param {string} folder The `AXtime Backup` folder.
 * @returns {Promise<{ installId?: string, computer?: string, clubs?: string[] } | null>}
 */
export async function readUsbManifest(folder) {
  try {
    const parsed = JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * What the USB backup in `folder` is, or null when there is none.
 * @param {string} folder
 * @returns {Promise<UsbBackupInfo | null>}
 */
export async function describeUsbBackup(folder) {
  let copied;
  try {
    copied = await stat(path.join(folder, COPY_FILE));
  } catch {
    return null;
  }
  const manifest = await readUsbManifest(folder);
  // A journal left by a pulled stick is part of the copy too.
  const journal = await stat(path.join(folder, `${COPY_FILE}-journal`)).catch(() => null);
  return {
    folder,
    installId: typeof manifest?.installId === 'string' ? manifest.installId : null,
    computer: typeof manifest?.computer === 'string' ? manifest.computer : null,
    clubs: Array.isArray(manifest?.clubs)
      ? manifest.clubs.filter((c) => typeof c === 'string')
      : [],
    lastWrittenAt: Math.floor(Math.max(copied.mtimeMs, journal?.mtimeMs ?? 0)),
  };
}

/**
 * Where the database of a USB backup is: given its folder, the drive holding it (in
 * `AXtime Backup` or a folder found by findDriveBackup), or the `axtime-live.db` file itself.
 * @param {string} location
 * @returns {Promise<{ folder: string, dbFile: string } | { problem: string }>}
 */
export async function findUsbBackup(location) {
  const info = await stat(location).catch(() => null);
  if (!info) return { problem: `Nothing at ${location}.` };
  // A folder is the backup itself, or a drive searched for its newest backup (below).
  const candidates = info.isDirectory() ? [path.join(location, COPY_FILE)] : [location];
  for (const dbFile of candidates) {
    if (
      await access(dbFile).then(
        () => true,
        () => false,
      )
    ) {
      if (path.basename(dbFile) !== COPY_FILE && !dbFile.endsWith('.db')) break;
      return { folder: path.dirname(dbFile), dbFile };
    }
  }
  if (info.isDirectory()) {
    const found = await findDriveBackup(location);
    if (found) return { folder: found.folder, dbFile: path.join(found.folder, COPY_FILE) };
  }
  return { problem: `There is no AXti.me USB backup (${COPY_FILE}) at ${location}.` };
}

/**
 * The newest USB backup on a drive, in `AXtime Backup` or in folders up to MAX_FOLDER_DEPTH
 * down (a folder someone named on the Backups page). Only folder names are read, at most
 * MAX_FOLDERS_LOOKED of them, so a full drive still answers quickly.
 * @param {string} mount
 * @returns {Promise<UsbBackupInfo | null>}
 */
export async function findDriveBackup(mount) {
  /** @type {UsbBackupInfo | null} */
  let newest = await describeUsbBackup(path.join(mount, BACKUP_FOLDER));
  let level = [mount];
  let looked = 0;
  for (let depth = 1; depth <= MAX_FOLDER_DEPTH && level.length > 0; depth++) {
    const next = (await Promise.all(level.map(subfolders)))
      .flat()
      // Hidden and system folders (.Trashes, System Volume Information) never hold one: a name
      // typed on the Backups page can't start with . or $ (checkFolderName).
      .filter((dir) => !/^[.$]|^System Volume Information$/i.test(path.basename(dir)))
      .slice(0, MAX_FOLDERS_LOOKED - looked);
    looked += next.length;
    const found = await Promise.all(next.map(describeUsbBackup));
    // The newest wins, `AXtime Backup` too: an old one there must not hide today's elsewhere.
    for (const info of found) {
      if (info && (!newest || info.lastWrittenAt > newest.lastWrittenAt)) newest = info;
    }
    // A backup folder's own subfolders (uploads, photos) hold no other backup.
    level = next.filter((_, i) => !found[i]);
  }
  return newest;
}

/**
 * Checks a folder name typed for a drive (`AXtime Backup`, `Club/Live backup`): a path inside
 * the drive, never above it or elsewhere, in names every OS can store.
 * @param {string} name
 * @returns {{ segments: string[] } | { problem: string }}
 */
export function checkFolderName(name) {
  const segments = name
    .trim()
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return { problem: 'Type a folder name' };
  if (segments.length > MAX_FOLDER_DEPTH) {
    return { problem: `Use at most ${MAX_FOLDER_DEPTH} folders, like Club/Live backup` };
  }
  for (const s of segments) {
    // Windows can't store these, and a folder named like a drive (C:) would leave the drive.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
    if (/[<>:"|?*\u0000-\u001f]/.test(s)) {
      return { problem: 'A folder name can’t have any of < > : " | ? *' };
    }
    // Hidden (.name) and system ($name) folders are skipped when a drive is searched.
    if (/^[.$]/.test(s) || /[. ]$/.test(s)) {
      return { problem: 'A folder name can’t start with . or $, or end with a dot' };
    }
    if (s.length > 100) return { problem: 'Use a shorter folder name' };
  }
  return { segments };
}

/**
 * What a folder holds, before it is used for the live backup: the writer mirrors `photos` and
 * `uploads` into it (removing files that aren't RM's), so only a new folder, an empty one, or
 * one that already holds a USB backup may be used.
 * @param {string} folder
 * @returns {Promise<'missing' | 'empty' | 'backup' | 'other' | 'not-folder'>}
 */
export async function folderState(folder) {
  const info = await stat(folder).catch(() => null);
  if (!info) return 'missing';
  if (!info.isDirectory()) return 'not-folder';
  const names = await readdir(folder).catch(() => null);
  if (names === null) return 'other';
  // Files an OS leaves in any folder it has shown.
  const real = names.filter((n) => !/^(\.DS_Store|desktop\.ini|Thumbs\.db|\._.*)$/i.test(n));
  if (real.length === 0) return 'empty';
  if (real.includes(COPY_FILE)) return 'backup';
  // A first copy that stopped part way leaves only the writer's own files.
  const own = ['README.txt', 'manifest.json', 'uploads', 'photos', `${COPY_FILE}-journal`];
  if (real.every((n) => own.includes(n) || n.startsWith(`${COPY_FILE}.tmp`))) {
    if (real.some((n) => n.startsWith(COPY_FILE))) return 'backup';
    const manifest = real.includes('manifest.json') ? await readUsbManifest(folder) : null;
    if (typeof manifest?.installId === 'string') return 'backup';
    const readme = real.includes('README.txt')
      ? await readFile(path.join(folder, 'README.txt'), 'utf8').catch(() => '')
      : '';
    if (readme.startsWith('This is a live copy of AXti.me data')) return 'backup';
  }
  return 'other';
}

/**
 * A folder with symbolic links resolved, as far as it exists (a folder not made yet is resolved
 * through its nearest existing parent), so two paths can be compared for overlap.
 * @param {string} dir
 */
export async function canonicalPath(dir) {
  const missing = [];
  let at = path.resolve(dir);
  for (;;) {
    try {
      return path.join(await realpath(at), ...missing.reverse());
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(dir);
      missing.push(path.basename(at));
      at = up;
    }
  }
}

/**
 * Whether `a` is `b` or inside it.
 * @param {string} a
 * @param {string} b
 */
export function isInside(a, b) {
  const rel = path.relative(b, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * A USB backup folder that `dir` would sit inside (its photos and uploads are mirrored, and a
 * backup inside another is hidden from the drive search), or null.
 * @param {string} dir
 * @returns {Promise<string | null>}
 */
export async function backupAbove(dir) {
  let at = path.dirname(path.resolve(dir));
  for (;;) {
    if (
      await stat(path.join(at, COPY_FILE)).then(
        () => true,
        () => false,
      )
    ) {
      return at;
    }
    const up = path.dirname(at);
    if (up === at) return null;
    at = up;
  }
}

/**
 * Whether two folders are on the same disk (a copy on the computer's own disk is lost with it).
 * @param {string} a
 * @param {string} b
 */
export async function sameDevice(a, b) {
  try {
    const [one, two] = await Promise.all([stat(a), stat(b)]);
    return one.dev === two.dev;
  } catch {
    return false;
  }
}
