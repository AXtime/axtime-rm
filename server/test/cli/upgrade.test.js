// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { systemdUnit } from '../../src/cli/service.js';
import {
  formatChoices,
  installedDataDir,
  pickChoice,
  runUpgrade,
  serviceCommands,
} from '../../src/cli/upgrade.js';

const API = 'https://api.test';
const ARCHIVE = Buffer.from('pretend this is a tar.gz');
const DIGEST = createHash('sha256').update(ARCHIVE).digest('hex');

/** @param {string} version @param {boolean} prerelease @param {string} [published] */
function ghRelease(version, prerelease, published = '2026-12-01T00:00:00Z') {
  const archive = `axtime-${version}-linux-arm64.tar.gz`;
  return {
    tag_name: `v${version}`,
    name: `v${version}`,
    body: '',
    draft: false,
    prerelease,
    published_at: published,
    html_url: `https://github.test/releases/v${version}`,
    assets: [
      { name: archive, size: ARCHIVE.length, browser_download_url: `${API}/dl/${archive}` },
      { name: 'SHA256SUMS', size: 200, browser_download_url: `${API}/dl/${version}/SHA256SUMS` },
    ],
  };
}

const RELEASES = [
  ghRelease('3.0.0-alpha.7', true, '2026-12-20T00:00:00Z'),
  ghRelease('3.0.0-alpha.6', true, '2026-12-17T00:00:00Z'),
  ghRelease('3.0.0-alpha.5', true, '2026-12-16T00:00:00Z'),
];

/** @type {string} */
let tmp;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'axtime-upgrade-test-'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/**
 * A pretend Pi: the GitHub API, the service and the programs, all recorded.
 * @param {object} [over]
 * @param {string} [over.sums] The checksum list's text.
 * @param {string} [over.doctor] What the new version's doctor prints.
 * @param {(version: string) => boolean} [over.healthy] Whether that version answers once installed.
 * @param {number} [over.backupStatus]
 * @param {number} [over.restoreStatus]
 * @param {number} [over.doctorStatus]
 * @param {boolean} [over.stopFails] The service keeps answering after the stop.
 * @param {(string | null)[]} [over.answers] What the person types, in order.
 * @param {Partial<import('../../src/cli/service.js').Machine>} [over.machine]
 * @param {boolean} [over.packaged]
 */
function aPi(over = {}) {
  const installedPath = path.join(tmp, 'bin', 'axtime');
  mkdirSync(path.dirname(installedPath), { recursive: true });
  writeFileSync(installedPath, 'old program');
  const work = path.join(tmp, 'work');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work);
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  let running = '3.0.0-alpha.6';
  const answers = [...(over.answers ?? [])];
  const sums =
    over.sums ??
    ['7', '6', '5'].map((n) => `${DIGEST}  axtime-3.0.0-alpha.${n}-linux-arm64.tar.gz\n`).join('');

  /** @param {string} program */
  const versionOf = (program) => {
    if (program === installedPath)
      return readFileSync(installedPath, 'utf8') === 'old program' ? '3.0.0-alpha.6' : '?';
    if (program.endsWith('.previous')) return '3.0.0-alpha.6';
    const m = /axtime-([^/\\]+)-linux-arm64[/\\]axtime$/.exec(program);
    return m ? m[1] : '?';
  };

  /** @type {import('../../src/cli/upgrade.js').Exec} */
  const exec = (cmd, args, options = {}) => {
    const name =
      cmd === installedPath
        ? 'installed'
        : cmd.endsWith('.previous')
          ? 'previous'
          : cmd.startsWith(work)
            ? 'new'
            : cmd;
    const line = `${name} ${args.map((a) => (a.includes(tmp) ? path.basename(a) : a)).join(' ')}${options.asService ? ' [as axtime]' : ''}`;
    if (args[0] !== '--version') calls.push(line);
    if (cmd === 'tar') {
      const dir = args[args.indexOf('-C') + 1];
      const folder = path.basename(args[1]).replace('.tar.gz', '');
      mkdirSync(path.join(dir, folder), { recursive: true });
      writeFileSync(path.join(dir, folder, 'axtime'), 'new program');
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === '--version')
      return { status: 0, stdout: `${versionOf(cmd)} (abc1234)\n`, stderr: '' };
    if (args[0] === 'doctor')
      return {
        status: over.doctorStatus ?? 0,
        stdout: over.doctor ?? 'OK    Database  schema 30\n',
        stderr: '',
      };
    if (args[0] === 'restore' && over.restoreStatus)
      return { status: over.restoreStatus, stdout: '', stderr: 'restore refused' };
    if (args[0] === 'backup') {
      return over.backupStatus
        ? { status: over.backupStatus, stdout: '', stderr: 'disk full' }
        : {
            status: 0,
            stdout: 'Backup written to /var/lib/axtime/backups/axtime-1-manual.axtbak\n',
            stderr: '',
          };
    }
    if (args[0] === 'install-service') running = versionOf(cmd);
    if (cmd === 'systemctl' && args[0] === 'stop' && !over.stopFails) running = '';
    if (cmd === 'systemctl' && args[0] === 'start') running = '3.0.0-alpha.6';
    return { status: 0, stdout: '', stderr: '' };
  };

  /** @type {typeof fetch} */
  const fakeFetch = async (input) => {
    const url = String(input);
    if (url === `${API}/repos/AXtime/axtime-rm/releases?per_page=100`)
      return Response.json(RELEASES);
    if (url.endsWith('/SHA256SUMS')) return new Response(sums);
    if (url.startsWith(`${API}/dl/`)) return new Response(ARCHIVE);
    if (url === 'http://127.0.0.1:5181/api/v1/health') {
      const healthy = over.healthy ?? (() => true);
      if (!running || !healthy(running)) throw new Error('ECONNREFUSED');
      return Response.json({ status: 'ok', version: running });
    }
    return new Response('not found', { status: 404 });
  };

  let now = 0;
  /** @type {import('../../src/cli/upgrade.js').UpgradeDeps} */
  const deps = {
    machine: {
      platform: 'linux',
      home: '/home/pi',
      env: {},
      admin: true,
      uid: 0,
      systemd: true,
      userExists: true,
      dialout: true,
      installed: true,
      ...over.machine,
    },
    packaged: over.packaged ?? true,
    target: 'linux-arm64',
    runningVersion: '3.0.0-alpha.6',
    apiUrl: API,
    repo: 'AXtime/axtime-rm',
    config: () => ({ host: '0.0.0.0', port: 5181, updatesUrl: API }),
    exec,
    fetch: fakeFetch,
    ask: async () => (answers.length ? (answers.shift() ?? null) : null),
    readFile: (file) =>
      file === '/etc/systemd/system/axtime.service'
        ? systemdUnit({ command: ['/usr/local/bin/axtime', 'start'], dataDir: '/var/lib/axtime' })
        : null,
    tmpDir: work,
    freeBytes: () => 10e9,
    sleep: async (ms) => {
      now += ms;
    },
    clock: () => now,
    installedPath,
    holdOn: () => {
      calls.push('(hold on)');
      return () => calls.push('(let go)');
    },
    healthTimeoutMs: 5000,
  };
  const io = {
    out: (/** @type {string} */ t) => out.push(t),
    err: (/** @type {string} */ t) => err.push(t),
  };
  return { deps, io, calls, out, err, installedPath, work };
}

const base = { list: false, to: undefined, yes: false, stable: false, dataDir: null };

test('upgrade downloads, checks, backs up, keeps the old program and installs the new one', async () => {
  const pi = aPi();
  const code = await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps);
  assert.equal(code, 0, pi.err.join('\n'));
  assert.deepEqual(pi.calls, [
    `tar -xf axtime-3.0.0-alpha.7-linux-arm64.tar.gz --no-same-owner -C ${pi.calls[0]?.split(' -C ')[1]}`,
    'new doctor --data-dir /var/lib/axtime --service [as axtime]',
    '(hold on)',
    'systemctl stop axtime',
    'installed backup --data-dir /var/lib/axtime --service [as axtime]',
    'new install-service --data-dir /var/lib/axtime',
    '(let go)',
  ]);
  assert.equal(readFileSync(`${pi.installedPath}.previous`, 'utf8'), 'old program');
  assert.match(pi.out.join('\n'), /Done: AXti\.me 3\.0\.0-alpha\.7 is running/);
  assert.match(pi.out.join('\n'), /axtime-1-manual\.axtbak/);
  // The work folder is gone.
  assert.deepEqual(readdirSync(pi.work), []);
});

test('the person picks from the list, then confirms', async () => {
  const pi = aPi({ answers: ['', 'y'] });
  const code = await runUpgrade(base, pi.io, pi.deps);
  assert.equal(code, 0, pi.err.join('\n'));
  const listing = pi.out.join('\n');
  assert.match(listing, /1\) 3\.0\.0-alpha\.7 {2}2026-12-20 {2}\(test version\)/);
  assert.match(listing, /2\) 3\.0\.0-alpha\.6 {2}2026-12-17 {2}\(test version, installed now\)/);
  assert.match(listing, /3\) 3\.0\.0-alpha\.5 {2}2026-12-16 {2}\(test version, older\)/);
  assert.ok(pi.calls.includes('new install-service --data-dir /var/lib/axtime'));
});

test('saying no, or picking the installed version, changes nothing', async () => {
  const no = aPi({ answers: ['1', 'n'] });
  assert.equal(await runUpgrade(base, no.io, no.deps), 0);
  assert.deepEqual(no.calls, []);
  assert.match(no.out.join('\n'), /Nothing was changed/);

  const same = aPi({ answers: ['2'] });
  assert.equal(await runUpgrade(base, same.io, same.deps), 0);
  assert.deepEqual(same.calls, []);
  assert.match(same.out.join('\n'), /already installed/);
});

test('without a terminal it needs --to', async () => {
  const pi = aPi();
  assert.equal(await runUpgrade(base, pi.io, pi.deps), 1);
  assert.match(pi.err.join('\n'), /--to <version>/);
  assert.deepEqual(pi.calls, []);
});

test('--list only lists, and needs no sudo', async () => {
  const pi = aPi({ machine: { admin: false } });
  assert.equal(await runUpgrade({ ...base, list: true }, pi.io, pi.deps), 0);
  assert.match(pi.out.join('\n'), /3\.0\.0-alpha\.7/);
  assert.deepEqual(pi.calls, []);
});

test('a download that does not match its checksum stops before the service is touched', async () => {
  const pi = aPi({ sums: `${'0'.repeat(64)}  axtime-3.0.0-alpha.7-linux-arm64.tar.gz\n` });
  assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
  assert.match(pi.err.join('\n'), /doesn't match its checksum/);
  assert.deepEqual(pi.calls, []);
  assert.equal(existsSync(`${pi.installedPath}.previous`), false);
});

test('a version that cannot open the database is refused before anything stops', async () => {
  const pi = aPi({
    doctor:
      'FAIL  Database  schema 31 is newer than this version knows (29): use a newer AXti.me\n',
  });
  assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.5', yes: true }, pi.io, pi.deps), 1);
  assert.match(pi.err.join('\n'), /can't open this database/);
  assert.equal(pi.calls.includes('systemctl stop axtime'), false);
});

test('a failed backup starts the old service again and changes nothing', async () => {
  const pi = aPi({ backupStatus: 1 });
  assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
  assert.deepEqual(pi.calls.slice(-3), [
    'installed backup --data-dir /var/lib/axtime --service [as axtime]',
    'systemctl start axtime',
    '(let go)',
  ]);
  assert.match(pi.err.join('\n'), /disk full/);
});

test('a new version that does not start is replaced by the old program and the backup', async () => {
  const pi = aPi({ healthy: (v) => v !== '3.0.0-alpha.7' });
  assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
  assert.deepEqual(pi.calls.slice(-5), [
    'new install-service --data-dir /var/lib/axtime',
    'systemctl stop axtime',
    'previous restore /var/lib/axtime/backups/axtime-1-manual.axtbak --data-dir /var/lib/axtime --service [as axtime]',
    'previous install-service --data-dir /var/lib/axtime',
    '(let go)',
  ]);
  assert.match(pi.err.join('\n'), /3\.0\.0-alpha\.6 is running again/);
});

test('upgrade refuses where it cannot work', async () => {
  const cases = /** @type {const} */ ([
    [{ machine: { admin: false } }, /sudo/],
    [{ machine: { installed: false } }, /isn't installed as a service/],
    [{ machine: { platform: 'win32' } }, /On Windows/],
    [{ packaged: false }, /source checkout/],
  ]);
  for (const [over, message] of cases) {
    const pi = aPi(over);
    assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
    assert.match(pi.err.join('\n'), message);
    assert.deepEqual(pi.calls, []);
  }
});

test('the data folder is the one in the unit; another --data-dir is refused', async () => {
  const other = aPi();
  const opts = { ...base, to: '3.0.0-alpha.7', yes: true, dataDir: '/srv/axtime data' };
  assert.equal(await runUpgrade(opts, other.io, other.deps), 1);
  assert.match(other.err.join('\n'), /The service uses the data in \/var\/lib\/axtime/);
  assert.deepEqual(other.calls, []);

  // Without a readable unit, --data-dir says where the data is.
  const pi = aPi();
  pi.deps.readFile = () => null;
  assert.equal(await runUpgrade(opts, pi.io, pi.deps), 0, pi.err.join('\n'));
  assert.ok(pi.calls.includes('new install-service --data-dir /srv/axtime data'));
});

test('a doctor that cannot read the settings or the database stops before anything stops', async () => {
  for (const doctor of [
    'FAIL  Database      file is not a database\n',
    'FAIL  Configuration  bad JSON\n',
  ]) {
    const pi = aPi({ doctor });
    assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
    assert.match(pi.err.join('\n'), /couldn't check the data/);
    assert.equal(pi.calls.includes('systemctl stop axtime'), false);
  }
});

test('settings that cannot be read stop it before the download', async () => {
  const pi = aPi();
  pi.deps.config = () => {
    throw new Error('axtime.config.json is not valid JSON');
  };
  assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
  assert.match(pi.err.join('\n'), /not valid JSON/);
  assert.deepEqual(pi.calls, []);
});

test('installedDataDir reads the systemd unit and the launchd agent', () => {
  const unit = systemdUnit({ command: ['/usr/local/bin/axtime'], dataDir: '/srv/100%/axtime' });
  assert.equal(
    installedDataDir(/** @type {any} */ ({ platform: 'linux' }), () => unit),
    '/srv/100%/axtime',
  );
  const plist =
    '<key>WorkingDirectory</key>\n  <string>/Users/a &amp; b/Library/Application Support/AXtime</string>';
  assert.equal(
    installedDataDir(/** @type {any} */ ({ platform: 'darwin', home: '/Users/a' }), () => plist),
    '/Users/a & b/Library/Application Support/AXtime',
  );
  assert.equal(
    installedDataDir(/** @type {any} */ ({ platform: 'linux' }), () => null),
    null,
  );
});

test('serviceCommands stop and start the service on Linux and macOS', () => {
  assert.deepEqual(serviceCommands(/** @type {any} */ ({ platform: 'linux' })), {
    stop: ['systemctl', 'stop', 'axtime'],
    start: ['systemctl', 'start', 'axtime'],
  });
  assert.deepEqual(
    serviceCommands(/** @type {any} */ ({ platform: 'darwin', uid: 501, home: '/Users/a' })),
    {
      stop: ['launchctl', 'bootout', 'gui/501/me.axti.rm'],
      start: [
        'launchctl',
        'bootstrap',
        'gui/501',
        '/Users/a/Library/LaunchAgents/me.axti.rm.plist',
      ],
    },
  );
});

test('pickChoice takes a number, a version or Enter', () => {
  const choices = /** @type {any[]} */ ([
    { release: { version: '3.1.0' }, relation: 'newer' },
    { release: { version: '3.0.0' }, relation: 'installed' },
  ]);
  assert.equal(pickChoice('', choices), choices[0]);
  assert.equal(pickChoice(' 2 ', choices), choices[1]);
  assert.equal(pickChoice('v3.0.0', choices), choices[1]);
  assert.equal(pickChoice('3', choices), null);
  assert.equal(pickChoice('9.9.9', choices), null);
  assert.match(formatChoices(choices), / 1\) 3\.1\.0 {2}/);
});

test('an empty, failed doctor report stops before anything stops', async () => {
  const pi = aPi({ doctor: '', doctorStatus: 1 });
  assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
  assert.match(pi.err.join('\n'), /couldn't check the data/);
  assert.equal(pi.calls.includes('systemctl stop axtime'), false);
});

test('a service that still answers after the stop is started again and left alone', async () => {
  const pi = aPi({ stopFails: true });
  assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
  assert.deepEqual(pi.calls.slice(-3), [
    'systemctl stop axtime',
    'systemctl start axtime',
    '(let go)',
  ]);
  assert.match(pi.err.join('\n'), /Could not stop AXti\.me/);
});

test('a rollback whose restore fails leaves AXti.me stopped instead of starting the old program', async () => {
  const pi = aPi({ healthy: (v) => v !== '3.0.0-alpha.7', restoreStatus: 1 });
  assert.equal(await runUpgrade({ ...base, to: '3.0.0-alpha.7', yes: true }, pi.io, pi.deps), 1);
  assert.equal(pi.calls.includes('previous install-service --data-dir /var/lib/axtime'), false);
  assert.match(pi.err.join('\n'), /the restore failed, so AXti\.me was left stopped/);
});

test("releases come from the service's own updatesUrl", async () => {
  const pi = aPi();
  /** @type {string[]} */
  const asked = [];
  const inner = pi.deps.fetch;
  pi.deps.fetch = async (input, init) => {
    asked.push(String(input));
    return inner(String(input).replace('https://mirror.test', API), init);
  };
  pi.deps.apiUrl = 'https://unused.test';
  pi.deps.config = () => ({ host: '0.0.0.0', port: 5181, updatesUrl: 'https://mirror.test' });
  assert.equal(await runUpgrade({ ...base, list: true }, pi.io, pi.deps), 0);
  assert.equal(asked[0], 'https://mirror.test/repos/AXtime/axtime-rm/releases?per_page=100');
});
