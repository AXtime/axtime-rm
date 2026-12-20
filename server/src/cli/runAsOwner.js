// SPDX-License-Identifier: AGPL-3.0-only

// `sudo axtime doctor` (and the other data commands) on Linux. The service's data folder
// belongs to the axtime user and only it may open it (install-service, P8.3), so a person who
// types `axtime doctor --service` gets "permission denied", and `sudo axtime doctor` used to
// look in root's own, empty folder instead. Under sudo these commands now use the installed
// service's folder and switch to the folder's owner before touching it, so nothing they write
// (the database's -wal file, logs, backups) ends up belonging to root, which the service could
// then no longer change.

import { accessSync, constants, readdirSync, readFileSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { LINUX_UNIT } from './service.js';

/** The commands that open the data folder and run once, then end (cli.js lists them too). */
const DATA_COMMANDS = new Set([
  'doctor',
  'reset-password',
  'demo',
  'backup',
  'restore',
  'import-rm',
]);

/**
 * What a data command run by root on Linux does: which folder it uses when none was given, and
 * whose user and group it switches to. Commands run by anyone else, elsewhere, or other
 * commands (start, install-service, upgrade) are left as they are.
 * Only the packaged program does this: it carries all its code inside the executable, so it
 * keeps working as another user wherever it was unpacked. A source checkout reads its modules
 * and migrations from disk, often under a home folder that user can't open.
 * @param {{ platform: NodeJS.Platform, uid: number, command: string, folderGiven: boolean,
 *   packaged: boolean, installedDir: string | null, defaultDir: string,
 *   ownerOf: (dir: string) => { uid: number, gid: number } | null }} input
 * @returns {{ dataDir: string, switchTo: { uid: number, gid: number } | null,
 *   problem: string | null }}
 */
export function planForRoot({
  platform,
  uid,
  command,
  folderGiven,
  packaged,
  installedDir,
  defaultDir,
  ownerOf,
}) {
  if (platform !== 'linux' || uid !== 0 || !packaged || !DATA_COMMANDS.has(command)) {
    return { dataDir: defaultDir, switchTo: null, problem: null };
  }
  // root's own folder (/root/.local/share/axtime) is never the one anybody means.
  const service = !folderGiven && installedDir !== null;
  const dataDir = service ? installedDir : defaultDir;
  const owner = ownerOf(dataDir);
  if (service && !owner) {
    // Made now as root, the service could never open it.
    return {
      dataDir,
      switchTo: null,
      problem: `The service's data folder ${dataDir} is missing. Run sudo axtime install-service to make it again, then restore a backup into it.`,
    };
  }
  return { dataDir, switchTo: owner && owner.uid !== 0 ? owner : null, problem: null };
}

/**
 * The installed systemd service's data folder (its WorkingDirectory, which install-service sets
 * to the folder it passes as --data-dir), or null.
 * @returns {string | null}
 */
export function installedServiceDir() {
  try {
    const m = /^WorkingDirectory=(.+)$/m.exec(readFileSync(LINUX_UNIT, 'utf8'));
    return m ? m[1].trim().replaceAll('%%', '%') : null;
  } catch {
    return null;
  }
}

/** @param {string} dir @returns {{ uid: number, gid: number } | null} */
export function ownerOf(dir) {
  try {
    const s = statSync(dir);
    return { uid: s.uid, gid: s.gid };
  } catch {
    return null;
  }
}

/**
 * Becomes that user, with its groups too (dialout, for doctor's list of serial ports). For good:
 * a process that is no longer root can't come back.
 * @param {{ uid: number, gid: number }} owner
 */
export function becomeOwner({ uid, gid }) {
  try {
    // Node 26 still has initgroups (POSIX only), but @types/node 25+ leaves it out.
    /** @type {{ initgroups?: (user: number | string, extraGroup: number | string) => void }} */ (
      /** @type {unknown} */ (process)
    ).initgroups?.(uid, gid);
  } catch {
    // A folder whose owner has no account any more: just its group.
    process.setgroups?.([gid]);
  }
  process.setgid?.(gid);
  process.setuid?.(uid);
  // Root's HOME, USER and LOGNAME would still be in the environment.
  let me = { homedir: '/', username: String(uid) };
  try {
    me = userInfo();
  } catch {
    // No account for that uid (a folder left by a removed user): its number will do.
  }
  process.env.HOME = me.homedir;
  process.env.USER = me.username;
  process.env.LOGNAME = me.username;
}

/**
 * For anybody but root: the line to print when the data folder exists but this user can't open
 * it (the service's folder, for a person who typed `axtime doctor --service`), or null.
 * @param {{ platform: NodeJS.Platform, uid: number, command: string, dataDir: string,
 *   argv: string[], canOpen: (dir: string) => boolean }} input
 * @returns {string | null}
 */
export function cannotOpenNote({ platform, uid, command, dataDir, argv, canOpen }) {
  if (platform !== 'linux' || uid === 0 || !DATA_COMMANDS.has(command) || canOpen(dataDir)) {
    return null;
  }
  const again = ['sudo', 'axtime', ...argv.filter((a) => a !== '--service')]
    .map(shellWord)
    .join(' ');
  return `This user can't open the data folder ${dataDir}. Run it with sudo instead:\n  ${again}`;
}

/** @param {string} dir True when the folder can be opened, or doesn't exist (yet). */
export function canOpenDir(dir) {
  try {
    accessSync(dir, constants.R_OK | constants.X_OK);
    return true;
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT';
  }
}

/**
 * After switching to the folder's owner: the file a command reads (restore, import-rm) or writes
 * (backup --out) may be somewhere that user can't reach, such as the home folder of the person
 * who typed sudo. The line that says so, or null.
 * @param {{ command: string, rest: string[], argv: string[], fileIndex: number | undefined,
 *   out: string | undefined, cwd: string, user: string,
 *   canRead: (file: string) => boolean, canWriteTo: (file: string) => boolean }} input
 * @returns {string | null}
 */
export function fileProblem({
  command,
  rest,
  argv,
  fileIndex,
  out,
  cwd,
  user,
  canRead,
  canWriteTo,
}) {
  // Only after sudo on Linux switched user, so POSIX paths on every test machine.
  const { basename, resolve } = path.posix;
  if ((command === 'restore' || command === 'import-rm') && rest.length === 1) {
    const file = resolve(cwd, rest[0]);
    if (canRead(file)) return null;
    const copy = `/var/tmp/${basename(file)}`;
    return [
      `The user ${user} can't read ${file}. Copy it where it can, then use the copy:`,
      `  sudo cp -r ${shellWord(file)} /var/tmp/ && sudo chown -R ${shellWord(user)}: ${shellWord(copy)}`,
      `  ${['sudo', 'axtime', ...argv.map((a, i) => (i === fileIndex ? copy : a))].map(shellWord).join(' ')}`,
    ].join('\n');
  }
  if (command === 'backup' && out) {
    const target = resolve(cwd, out);
    if (canWriteTo(target)) return null;
    return `The user ${user} can't write ${target}. Leave out --out: the backup goes to the data folder's backups folder, and sudo cp can copy it from there.`;
  }
  return null;
}

/**
 * @param {string} file True when it can be read, every file inside it too for a folder (an RM
 * 2.x backup unzipped), or when it isn't there (the command says so).
 */
export function canReadFile(file) {
  try {
    accessSync(file, constants.R_OK);
    if (!statSync(file).isDirectory()) return true;
    accessSync(file, constants.X_OK);
    for (const name of readdirSync(file, { recursive: true })) {
      accessSync(path.join(file, String(name)), constants.R_OK);
    }
    return true;
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT';
  }
}

/**
 * @param {string} file True when it is a file that can be written, or isn't there and its
 * folder is there and can be written in.
 */
export function canWriteTo(file) {
  try {
    if (statSync(file).isFile()) {
      accessSync(file, constants.W_OK);
      return true;
    }
    return false;
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') return false;
  }
  try {
    accessSync(path.dirname(file), constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} word Quoted for a shell when it needs it. */
export function shellWord(word) {
  return /^[\w./:=@%+-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}
