// SPDX-License-Identifier: AGPL-3.0-only

// `axtime upgrade`: puts another release in place of the installed service, from a terminal (on
// a Pi, the SSH window). It lists recent releases (test versions too), asks which one, and then:
//
//   1. downloads that release's file for this computer and checks it against its SHA256SUMS
//   2. unpacks it and checks that the new program runs and can open this database
//   3. stops the service and makes a backup with the installed program
//   4. keeps the installed program as `<program>.previous`
//   5. installs the new one with its own `install-service` (which copies it and starts it)
//   6. waits until the new version answers; if it doesn't, puts the previous program and the
//      backup back and starts that again
//
// It reuses what "Check for updates" (P8.8) already knows: domain/updates/releases.js picks the
// file and reads the checksum list. GitHub is asked only when someone runs this command (offline
// rule, AGENTS.md §2.2). Windows isn't handled: install-service there can't replace the program
// that is running it, so Windows keeps the Server settings steps.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statfsSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  parseChecksums,
  parseVersion,
  releaseArchiveName,
  releaseFolderName,
  releasesFromGitHub,
  upgradeChoices,
} from '../domain/updates/releases.js';
import { fileSink } from '../fileSink.js';
import { LINUX_UNIT, LINUX_USER, MAC_LABEL, programLocation, refusal } from './service.js';

/** @typedef {import('./service.js').Machine} Machine */
/** @typedef {import('../domain/updates/releases.js').Release} Release */

/**
 * What a command printed and how it ended. `status` is null when it couldn't be started.
 * @typedef {{ status: number | null, stdout: string, stderr: string }} RunResult
 */

/**
 * Runs a program. `asService` runs it as the Linux service's user (so files it makes in the data
 * folder belong to that user); `show` prints its output once it is done.
 * @typedef {(cmd: string, args: string[], options?: { asService?: boolean, show?: boolean }) => RunResult | Promise<RunResult>} Exec
 */

/**
 * @typedef {object} UpgradeOptions
 * @property {boolean} list Only list the releases.
 * @property {string | undefined} to The version to install, instead of asking.
 * @property {boolean} yes Don't ask before stopping AXti.me.
 * @property {boolean} stable Leave test versions (pre-releases) out.
 * @property {string | null} dataDir The data folder given with `--data-dir`, used when the
 *   service's own can't be read.
 */

/**
 * @typedef {object} UpgradeDeps
 * @property {Machine} machine
 * @property {boolean} packaged This copy is a built executable.
 * @property {string | null} target This computer's release target.
 * @property {string} runningVersion This program's version, when the installed one can't say.
 * @property {string} apiUrl GitHub's API, when the service's settings can't be read.
 * @property {string} repo `owner/name`.
 * @property {(dataDir: string) => { host: string, port: number, updatesUrl: string }} config
 * @property {Exec} exec
 * @property {typeof fetch} fetch
 * @property {(question: string) => Promise<string | null>} ask null when there is no terminal.
 * @property {(file: string) => string | null} readFile
 * @property {string} tmpDir Where the download is unpacked.
 * @property {(dir: string) => number} freeBytes
 * @property {(ms: number) => Promise<void>} sleep
 * @property {() => number} clock
 * @property {() => () => void} holdOn From the moment AXti.me is stopped until it runs again, keep
 *   going through Ctrl+C and a dropped SSH connection, so a half-done swap finishes or rolls back.
 *   Returns the function that ends it.
 * @property {string} [installedPath] The installed program (default: where install-service puts it).
 * @property {number} [healthTimeoutMs] How long the new version may take to answer.
 * @property {number} [stallTimeoutMs] A download that receives nothing for this long stops.
 */

/** Releases listed. */
const LIST_LIMIT = 12;

/** Biggest checksum list read. */
const MAX_SUMS_BYTES = 64 * 1024;

/** Room needed for the download and the unpacked program, beyond the archive itself. */
const SPARE_BYTES = 300 * 1024 * 1024;

const OFFLINE =
  'Could not reach GitHub. Check that this computer is on the internet and try again.';

const GUIDE = 'https://docs.axti.me/upgrading';

/** @param {unknown} err */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/**
 * The data folder the installed service uses: the WorkingDirectory that install-service wrote in
 * its systemd unit or launchd agent (it is the `--data-dir` it was given), or null.
 * @param {Machine} machine
 * @param {(file: string) => string | null} readFile
 * @returns {string | null}
 */
export function installedDataDir(machine, readFile) {
  if (machine.platform === 'linux') {
    const unit = readFile(LINUX_UNIT);
    const m = unit && /^WorkingDirectory=(.+)$/m.exec(unit);
    return m ? m[1].trim().replaceAll('%%', '%') : null;
  }
  if (machine.platform === 'darwin') {
    const plist = readFile(macPlist(machine));
    const m = plist && /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(plist);
    return m
      ? m[1]
          .replaceAll('&lt;', '<')
          .replaceAll('&gt;', '>')
          .replaceAll('&quot;', '"')
          .replaceAll('&amp;', '&')
      : null;
  }
  return null;
}

/** @param {Machine} machine */
function macPlist(machine) {
  return path.posix.join(machine.home, 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`);
}

/**
 * The commands that stop and start the installed service.
 * @param {Machine} machine
 * @returns {{ stop: string[], start: string[] }}
 */
export function serviceCommands(machine) {
  if (machine.platform === 'darwin') {
    const domain = `gui/${machine.uid}`;
    return {
      stop: ['launchctl', 'bootout', `${domain}/${MAC_LABEL}`],
      start: ['launchctl', 'bootstrap', domain, macPlist(machine)],
    };
  }
  return { stop: ['systemctl', 'stop', 'axtime'], start: ['systemctl', 'start', 'axtime'] };
}

/**
 * Formats the list of releases to choose from.
 * @param {import('../domain/updates/releases.js').UpgradeChoice[]} choices
 * @returns {string}
 */
export function formatChoices(choices) {
  const width = Math.max(...choices.map((c) => c.release.version.length));
  return choices
    .map((c, i) => {
      const date = c.release.publishedAt?.slice(0, 10) ?? '          ';
      const notes = [
        c.release.prerelease ? 'test version' : '',
        c.relation === 'installed' ? 'installed now' : c.relation === 'older' ? 'older' : '',
      ]
        .filter(Boolean)
        .join(', ');
      const num = String(i + 1).padStart(String(choices.length).length);
      return `  ${num}) ${c.release.version.padEnd(width)}  ${date}${notes ? `  (${notes})` : ''}`;
    })
    .join('\n');
}

/**
 * Which choice an answer means: its number in the list, or a version (with or without `v`).
 * Empty means the first (the newest).
 * @param {string} answer
 * @param {import('../domain/updates/releases.js').UpgradeChoice[]} choices
 */
export function pickChoice(answer, choices) {
  const text = answer.trim().replace(/^v/, '');
  if (text === '') return choices[0] ?? null;
  if (/^\d+$/.test(text)) return choices[Number(text) - 1] ?? null;
  return choices.find((c) => c.release.version === text) ?? null;
}

/** @param {string | null} answer */
const yes = (answer) => /^y(es)?$/i.test(answer?.trim() ?? '');

/**
 * Runs `axtime upgrade`.
 * @param {UpgradeOptions} options
 * @param {{ out: (text: string) => void, err: (text: string) => void }} io
 * @param {UpgradeDeps} deps
 * @returns {Promise<number>} The exit code.
 */
export async function runUpgrade(options, io, deps) {
  const { machine } = deps;
  if (!deps.packaged) {
    io.err(
      'This copy runs from a source checkout, which upgrades with git: git fetch --tags, git checkout v<version>, npm ci, npm run build.',
    );
    return 1;
  }
  if (machine.platform === 'win32') {
    io.err(
      `On Windows, download the new version from Server settings → Updates and follow the steps it shows (or ${GUIDE}#windows).`,
    );
    return 1;
  }
  if (!deps.target) {
    io.err(`No release is built for this computer (${machine.platform}).`);
    return 1;
  }
  const target = deps.target;

  if (!options.list) {
    const refused = refusal(machine);
    if (refused) {
      io.err(refused.replace('./axtime install-service', 'axtime upgrade'));
      return 1;
    }
    if (!machine.installed) {
      io.err(
        `AXti.me isn't installed as a service on this computer, so there is nothing to upgrade in place. Install it with install-service first, or follow ${GUIDE} for a copy you start by hand.`,
      );
      return 1;
    }
  }

  // The service's own folder: install-service rewrites the unit with the folder it is given, so
  // another one would quietly move the service onto other data.
  const serviceDir = installedDataDir(machine, deps.readFile);
  if (
    !options.list &&
    serviceDir &&
    options.dataDir &&
    path.resolve(options.dataDir) !== path.resolve(serviceDir)
  ) {
    io.err(
      `The service uses the data in ${serviceDir}, not ${options.dataDir}. Leave --data-dir out to upgrade it.`,
    );
    return 1;
  }
  const dataDir = serviceDir ?? options.dataDir;
  // The service's settings: its port (to wait for the new version) and where it looks for
  // releases. Read before anything stops. `--list` without sudo may not be able to read them.
  /** @type {{ host: string, port: number, updatesUrl: string } | null} */
  let config = null;
  if (dataDir) {
    try {
      config = deps.config(dataDir);
    } catch (err) {
      if (!options.list) {
        io.err(`Could not read the settings in ${dataDir}: ${messageOf(err)}`);
        return 1;
      }
    }
  }
  if (!options.list && (!dataDir || !config)) {
    io.err('Could not tell which data folder the service uses. Add --data-dir <folder>.');
    return 1;
  }
  const apiUrl = config?.updatesUrl ?? deps.apiUrl;

  const installedPath = deps.installedPath ?? programLocation(machine);
  const installedVersion = (await readVersion(deps, installedPath)) ?? deps.runningVersion;

  // The releases.
  /** @type {Release[]} */
  let releases;
  try {
    const res = await deps.fetch(
      `${apiUrl.replace(/\/$/, '')}/repos/${deps.repo}/releases?per_page=100`,
      { headers: githubHeaders(deps.runningVersion), signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) {
      io.err(
        res.status === 403 || res.status === 429
          ? 'GitHub is limiting requests from this network. Try again in an hour.'
          : `GitHub answered with an error (${res.status}). Try again later.`,
      );
      return 1;
    }
    releases = releasesFromGitHub(await res.json());
  } catch {
    io.err(OFFLINE);
    return 1;
  }
  const choices = upgradeChoices(releases, installedVersion, {
    includePrereleases: !options.stable,
    target,
    limit: LIST_LIMIT,
  });
  if (choices.length === 0) {
    io.err(`No release has a file for this computer (${target}).`);
    return 1;
  }

  io.out(`AXti.me RM ${installedVersion} is installed. Recent releases for ${target}:\n`);
  io.out(formatChoices(choices));
  if (options.list) return 0;

  // Which one.
  /** @type {import('../domain/updates/releases.js').UpgradeChoice | null} */
  let choice;
  if (options.to !== undefined) {
    choice =
      pickChoice(options.to, choices) ??
      findRelease(options.to, releases, installedVersion, target);
    if (!choice) {
      io.err(`\nNo release ${options.to} with a file for ${target}.`);
      return 1;
    }
  } else {
    const answer = await deps.ask('\nWhich one? Type its number (Enter for 1): ');
    if (answer === null) {
      io.err('\nNo terminal to ask in: say which version with --to <version>.');
      return 1;
    }
    choice = pickChoice(answer, choices);
    if (!choice) {
      io.err(`"${answer.trim()}" isn't in the list.`);
      return 1;
    }
  }
  const { release } = choice;
  if (choice.relation === 'installed') {
    io.out(`\n${release.version} is already installed. Nothing to do.`);
    return 0;
  }

  io.out(`\n${release.version}: ${release.url || 'release notes on GitHub'}`);
  if (choice.relation === 'older') {
    io.out(
      `That is older than the installed ${installedVersion}. If the newer version changed the database, the older one can't open it, and this stops before changing anything.`,
    );
  }
  if (!options.yes) {
    const answer = await deps.ask(
      `\nAXti.me stops for a minute or two while it is replaced. Never do this during an event.\nInstall ${release.version} now? (y/N) `,
    );
    if (!yes(answer)) {
      io.out('Nothing was changed.');
      return answer === null ? 1 : 0;
    }
  }

  const archiveName = releaseArchiveName(release.version, target);
  const asset = /** @type {import('../domain/updates/releases.js').ReleaseAsset} */ (
    release.assets.find((a) => a.name === archiveName)
  );
  const sums = /** @type {import('../domain/updates/releases.js').ReleaseAsset} */ (
    release.assets.find((a) => a.name === 'SHA256SUMS')
  );

  try {
    if (deps.freeBytes(deps.tmpDir) < asset.size * 3 + SPARE_BYTES) {
      io.err(
        `Not enough free space in ${deps.tmpDir} for the ${Math.ceil(asset.size / 1e6)} MB download and the unpacked program.`,
      );
      return 1;
    }
  } catch {
    // Can't tell: the download says so if the disk fills.
  }
  const work = mkdtempSync(path.join(deps.tmpDir, 'axtime-upgrade-'));
  // The Linux service's user runs the new program's health report from here.
  chmodSync(work, 0o755);
  try {
    return await install({
      io,
      deps,
      release,
      asset,
      sums,
      work,
      dataDir: /** @type {string} */ (dataDir),
      config: /** @type {{ host: string, port: number }} */ (config),
      installedPath,
      installedVersion,
      target,
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * A release given with --to that the list doesn't reach (older, or a test version with
 * --stable).
 * @param {string} wanted
 * @param {Release[]} releases
 * @param {string} installedVersion
 * @param {string} target
 */
function findRelease(wanted, releases, installedVersion, target) {
  const all = upgradeChoices(releases, installedVersion, {
    includePrereleases: true,
    target,
    limit: Number.POSITIVE_INFINITY,
  });
  const version = wanted.trim().replace(/^v/, '');
  return all.find((c) => c.release.version === version) ?? null;
}

/**
 * Steps 1 to 6, in a work folder that the caller deletes afterwards.
 * @param {object} input
 * @param {{ out: (text: string) => void, err: (text: string) => void }} input.io
 * @param {UpgradeDeps} input.deps
 * @param {Release} input.release
 * @param {import('../domain/updates/releases.js').ReleaseAsset} input.asset
 * @param {import('../domain/updates/releases.js').ReleaseAsset} input.sums
 * @param {string} input.work
 * @param {string} input.dataDir
 * @param {{ host: string, port: number }} input.config
 * @param {string} input.installedPath
 * @param {string} input.installedVersion
 * @param {string} input.target
 * @returns {Promise<number>}
 */
async function install({
  io,
  deps,
  release,
  asset,
  sums,
  work,
  dataDir,
  config,
  installedPath,
  installedVersion,
  target,
}) {
  const { machine, exec } = deps;
  const service = machine.platform === 'linux' ? ['--service'] : [];
  const dirArgs = ['--data-dir', dataDir, ...service];

  // 1. Download and check.
  io.out(`\nDownloading ${asset.name} (${Math.ceil(asset.size / 1e6)} MB)…`);
  const archive = path.join(work, asset.name);
  try {
    const expected = await readChecksum(deps, sums.url, asset.name);
    await downloadChecked(deps, asset, expected, archive, (pct) => io.out(`  ${pct}%`));
  } catch (err) {
    io.err(`The download failed: ${messageOf(err)}\nNothing was changed.`);
    return 1;
  }
  io.out('OK  Downloaded, and it matches the release’s SHA256SUMS');

  // 2. Unpack and try it.
  const unpacked = await exec('tar', ['-xf', archive, '--no-same-owner', '-C', work]);
  const newProgram = path.join(work, releaseFolderName(release.version, target), 'axtime');
  if (unpacked.status !== 0 || !existsSync(newProgram)) {
    io.err(
      `Could not unpack ${asset.name}: ${unpacked.stderr.trim() || 'no program inside'}\nNothing was changed.`,
    );
    return 1;
  }
  const newVersion = await readVersion(deps, newProgram);
  if (newVersion !== release.version) {
    io.err(
      `The new program doesn't run on this computer (it said ${JSON.stringify(newVersion)}).\nNothing was changed.`,
    );
    return 1;
  }
  // The new version's health report reads the database without changing it. One that can't open
  // it (a database changed by a newer version) says so, and nothing is stopped.
  const doctor = await exec(newProgram, ['doctor', ...dirArgs], { asService: true });
  if (/newer than this version knows/.test(doctor.stdout)) {
    io.err(
      `${release.version} can't open this database: a newer version has changed it. Nothing was changed.\nTo go back that far, restore a backup made before the upgrade (${GUIDE}#going-back-to-the-old-version).`,
    );
    return 1;
  }
  // Any other failure to read the settings or the database (or no report at all) stops here too;
  // other FAIL lines (a timer port, say) are not about this.
  if (
    doctor.status === null ||
    /^FAIL\s+(Configuration|Database)\b/m.test(doctor.stdout) ||
    (doctor.status !== 0 && !/^FAIL\s/m.test(doctor.stdout))
  ) {
    io.err(
      `${release.version} couldn't check the data in ${dataDir}, so nothing was changed. Its report:\n${(doctor.stdout || doctor.stderr).trim()}`,
    );
    return 1;
  }
  io.out(`OK  ${release.version} runs on this computer and can open the data in ${dataDir}`);

  // 3. Stop, and back up with the installed program.
  const { stop, start } = serviceCommands(machine);
  const endHold = deps.holdOn();
  try {
    return await swap();
  } finally {
    endHold();
  }

  async function swap() {
    const stopped = await exec(stop[0], stop.slice(1));
    // launchctl also fails when the agent wasn't loaded, so what counts is that nothing answers.
    if (
      (stopped.status !== 0 && machine.platform === 'linux') ||
      (await answersAny(deps, config))
    ) {
      await exec(start[0], start.slice(1));
      io.err(
        `Could not stop AXti.me${stopped.stderr.trim() ? `: ${stopped.stderr.trim()}` : ''}\nNothing was changed.`,
      );
      return 1;
    }
    io.out('OK  Stopped AXti.me');
    const backup = await exec(installedPath, ['backup', ...dirArgs], { asService: true });
    const backupFile = /Backup written to (.+?)(?: \(also kept as .*\))?$/m.exec(
      backup.stdout,
    )?.[1];
    if (backup.status !== 0 || !backupFile) {
      await exec(start[0], start.slice(1));
      io.err(
        `The backup failed, so nothing was changed and AXti.me was started again:\n${(backup.stderr || backup.stdout).trim()}`,
      );
      return 1;
    }
    io.out(`OK  Backup: ${backupFile}`);

    // 4. Keep the installed program.
    const previous = `${installedPath}.previous`;
    try {
      copyFileSync(installedPath, previous);
      chmodSync(previous, 0o755);
    } catch (err) {
      await exec(start[0], start.slice(1));
      io.err(
        `Could not keep a copy of the installed program: ${messageOf(err)}\nNothing was changed and AXti.me was started again.`,
      );
      return 1;
    }
    io.out(`OK  Kept ${installedVersion} as ${previous}`);

    // 5. Install the new one.
    io.out(`\nInstalling ${release.version}:`);
    const installed = await exec(newProgram, ['install-service', '--data-dir', dataDir], {
      show: true,
    });

    // 6. Wait for it.
    if (installed.status === 0 && (await answers(deps, config, release.version))) {
      io.out(
        `\nDone: AXti.me ${release.version} is running.\nThe backup from just before is ${backupFile}\nThe old program is kept as ${previous}; to go back, see ${GUIDE}#going-back-to-the-old-version`,
      );
      return 0;
    }

    io.err(`\n${release.version} didn't start. Putting ${installedVersion} back…`);
    await exec(stop[0], stop.slice(1));
    // The restore itself refuses while AXti.me answers on the port; the old program is started
    // again only on the restored data, never on what the failed version may have changed.
    const restored = await exec(previous, ['restore', backupFile, ...dirArgs], { asService: true });
    const back =
      restored.status === 0
        ? await exec(previous, ['install-service', '--data-dir', dataDir], { show: true })
        : null;
    if (back?.status === 0 && (await answers(deps, config, installedVersion))) {
      io.err(
        `${installedVersion} is running again, with the data from just before. The log of the failed start is in ${path.join(dataDir, 'logs')}.`,
      );
    } else {
      io.err(
        `Putting ${installedVersion} back didn't work either${restored.status === 0 ? '' : ` (the restore failed, so AXti.me was left stopped: ${(restored.stderr || restored.stdout).trim()})`}.\nThe backup is ${backupFile} and the old program ${previous}: follow ${GUIDE}#going-back-to-the-old-version, or ask for help with the output of: axtime doctor${machine.platform === 'linux' ? ' --service' : ''}`,
      );
    }
    return 1;
  }
}

/** @param {string} version */
function githubHeaders(version) {
  return {
    accept: 'application/vnd.github+json',
    'user-agent': `AXti.me-RM/${version}`,
    'x-github-api-version': '2022-11-28',
  };
}

/**
 * The version a program prints for `--version` (the first word), or null.
 * @param {UpgradeDeps} deps
 * @param {string} program
 */
async function readVersion(deps, program) {
  if (!existsSync(program)) return null;
  const done = await deps.exec(program, ['--version']);
  const word = done.status === 0 ? done.stdout.trim().split(/\s+/)[0] : '';
  return word && parseVersion(word) ? word : null;
}

/**
 * The digest the release's checksum list gives for a file.
 * @param {UpgradeDeps} deps
 * @param {string} url
 * @param {string} name
 */
async function readChecksum(deps, url, name) {
  const res = await deps.fetch(url, {
    headers: githubHeaders(deps.runningVersion),
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`the checksum list answered ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_SUMS_BYTES) throw new Error('the checksum list is too big');
  const expected = parseChecksums(text).get(name);
  if (!expected) throw new Error(`the checksum list doesn't name ${name}`);
  return expected;
}

/**
 * Downloads a file while hashing it, and keeps it only if its size and SHA-256 match.
 * @param {UpgradeDeps} deps
 * @param {import('../domain/updates/releases.js').ReleaseAsset} asset
 * @param {string} expected
 * @param {string} file
 * @param {(percent: number) => void} progress Called at every 10%.
 */
async function downloadChecked(deps, asset, expected, file, progress) {
  const controller = new AbortController();
  /** @type {NodeJS.Timeout | undefined} */
  let stall;
  const arm = () => {
    clearTimeout(stall);
    stall = setTimeout(
      () => controller.abort(new Error('no data for a while')),
      deps.stallTimeoutMs ?? 30_000,
    );
    stall.unref?.();
  };
  const hash = createHash('sha256');
  let received = 0;
  let shown = 0;
  arm();
  try {
    const res = await deps.fetch(asset.url, {
      headers: githubHeaders(deps.runningVersion),
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
    await pipeline(
      Readable.fromWeb(
        /** @type {import('node:stream/web').ReadableStream<Uint8Array>} */ (res.body),
      ),
      async function* (/** @type {AsyncIterable<Uint8Array>} */ source) {
        for await (const chunk of source) {
          arm();
          received += chunk.byteLength;
          if (received > asset.size) throw new Error('it is bigger than its listed size');
          hash.update(chunk);
          const pct = Math.floor((received / asset.size) * 10) * 10;
          if (pct > shown && pct < 100) {
            shown = pct;
            progress(pct);
          }
          yield chunk;
        }
      },
      fileSink(file),
    );
  } finally {
    clearTimeout(stall);
  }
  if (received !== asset.size) throw new Error('it is smaller than its listed size');
  if (hash.digest('hex') !== expected) throw new Error("it doesn't match its checksum");
}

/** @param {{ host: string, port: number }} config */
function healthUrl(config) {
  const host = ['0.0.0.0', '::', ''].includes(config.host) ? '127.0.0.1' : config.host;
  return `http://${host.includes(':') ? `[${host}]` : host}:${config.port}/api/v1/health`;
}

/**
 * Whether anything still answers as AXti.me on its port right now.
 * @param {UpgradeDeps} deps
 * @param {{ host: string, port: number }} config
 */
async function answersAny(deps, config) {
  try {
    const res = await deps.fetch(healthUrl(config), { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Waits until AXti.me answers on this computer with the given version.
 * @param {UpgradeDeps} deps
 * @param {{ host: string, port: number }} config
 * @param {string} version
 */
async function answers(deps, config, version) {
  const url = healthUrl(config);
  const until = deps.clock() + (deps.healthTimeoutMs ?? 120_000);
  while (deps.clock() < until) {
    try {
      const res = await deps.fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const body = /** @type {{ version?: unknown }} */ (await res.json());
        if (body.version === version) return true;
      }
    } catch {
      // Not up yet.
    }
    await deps.sleep(1000);
  }
  return false;
}

/** Writes to the terminal, if there still is one. @param {string} text */
function safeWrite(text) {
  try {
    process.stdout.write(text);
  } catch {
    // The terminal is gone (SSH dropped).
  }
}

/**
 * The real machine: runs programs, asks in the terminal, reads files.
 * @param {Machine} machine
 * @returns {Pick<UpgradeDeps, 'exec' | 'holdOn' | 'ask' | 'readFile' | 'tmpDir' | 'freeBytes' | 'sleep' | 'clock' | 'fetch'>}
 */
export function realDeps(machine) {
  /** @type {{ uid: number, gid: number } | null | undefined} */
  let serviceUser;
  const ids = () => {
    if (serviceUser !== undefined) return serviceUser;
    const uid = spawnSync('id', ['-u', LINUX_USER], { encoding: 'utf8' });
    const gid = spawnSync('id', ['-g', LINUX_USER], { encoding: 'utf8' });
    serviceUser =
      uid.status === 0 && gid.status === 0
        ? { uid: Number(uid.stdout.trim()), gid: Number(gid.stdout.trim()) }
        : null;
    return serviceUser;
  };
  return {
    // Children get their own process group and pipes, not the terminal: Ctrl+C or a dropped SSH
    // connection then can't kill an install-service halfway (see holdOn).
    exec(cmd, args, { asService = false, show = false } = {}) {
      const user = asService && machine.platform === 'linux' ? ids() : null;
      return new Promise((resolve) => {
        /** @type {Buffer[]} */
        const out = [];
        /** @type {Buffer[]} */
        const err = [];
        const child = spawn(cmd, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
          ...(user ? { uid: user.uid, gid: user.gid } : {}),
        });
        child.stdout.on('data', (b) => out.push(b));
        child.stderr.on('data', (b) => err.push(b));
        child.on('error', (e) => resolve({ status: null, stdout: '', stderr: messageOf(e) }));
        child.on('close', (status) => {
          const stdout = Buffer.concat(out).toString('utf8');
          const stderr = Buffer.concat(err).toString('utf8');
          if (show) safeWrite(`${stdout}${stderr}`);
          resolve({ status, stdout, stderr });
        });
      });
    },
    holdOn() {
      const ignore = () => {
        safeWrite('\nStill working: AXti.me must not be left half replaced. Please wait.\n');
      };
      const signals = /** @type {const} */ (['SIGINT', 'SIGHUP', 'SIGTERM']);
      for (const sig of signals) process.on(sig, ignore);
      // A terminal that went away makes writes fail; carry on without it.
      const quiet = () => {};
      process.stdout.on('error', quiet);
      process.stderr.on('error', quiet);
      return () => {
        for (const sig of signals) process.off(sig, ignore);
      };
    },
    async ask(question) {
      if (!process.stdin.isTTY) return null;
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
    readFile(file) {
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
    // /var/tmp is on the disk; /tmp can be memory (Raspberry Pi OS trixie), too small on a Pi.
    tmpDir: machine.platform === 'linux' && existsSync('/var/tmp') ? '/var/tmp' : os.tmpdir(),
    freeBytes(dir) {
      const s = statfsSync(dir);
      return s.bavail * s.bsize;
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    clock: Date.now,
    fetch,
  };
}
