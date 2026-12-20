// SPDX-License-Identifier: AGPL-3.0-only

// Smoke test of a built single executable (phase-08 P8.1), run in CI on every platform:
// start it on a fresh data folder, wait for /api/v1/health, check the version and commit, load
// the web app and one of its scripts, run the setup wizard and list serial ports (serialport
// loads inside the executable, ADR 002), choose a pretend USB stick and wait for the live
// copy (its writer thread loads from inside the executable, Phase 12), download a pretend update
// from a local stand-in for GitHub (file writes inside the executable: Node 26's virtual file
// system once crashed them, see server/src/fileSink.js), check it is still running,
// stop it, and check it stopped cleanly. Prints cold start
// and resident memory for ADR 001's budget (cold start under 2 s, idle RSS under 120 MB).
//
//   node scripts/smoke-sea.js dist/release/axtime-<version>-<target>[.exe]
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const exe = path.resolve(process.argv[2] ?? '');
const port = 4600 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(path.join(tmpdir(), 'axtime-smoke-'));
// AXTIME_USB_ROOTS lists folders whose subfolders count as drives.
const usbRoot = mkdtempSync(path.join(tmpdir(), 'axtime-smoke-usb-'));
const stick = path.join(usbRoot, 'STICK');
mkdirSync(stick);
const version = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '../package.json'), 'utf8'),
).version;
/** @type {string[]} */
const failures = [];

/** @param {string} label @param {unknown} value */
const report = (label, value) => console.log(`${label.padEnd(34)} ${value}`);
/** @param {boolean} ok @param {string} what */
const check = (ok, what) => {
  if (!ok) failures.push(what);
};

// A stand-in for GitHub's releases API: one release, 99.0.0, whose file for every target is 4 MB
// sent in many small pieces, so pieces wait while the download file is still opening.
const UPDATE = Buffer.alloc(4 * 1024 * 1024, 7);
const UPDATE_SHA = createHash('sha256').update(UPDATE).digest('hex');
const TARGETS = ['linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64', 'win-x64'];
/** @param {string} target */
const updateName = (target) =>
  `axtime-99.0.0-${target}${target.startsWith('linux') ? '.tar.gz' : '.zip'}`;
const github = createServer((req, res) => {
  const here = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (github.address()).port}`;
  if (req.url?.startsWith('/repos/')) {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify([
        {
          tag_name: 'v99.0.0',
          name: 'v99.0.0',
          body: '',
          draft: false,
          prerelease: false,
          published_at: '2026-01-01T00:00:00Z',
          html_url: `${here}/release`,
          assets: [
            ...TARGETS.map((t) => ({
              name: updateName(t),
              size: UPDATE.length,
              browser_download_url: `${here}/dl/${updateName(t)}`,
            })),
            { name: 'SHA256SUMS', size: 1000, browser_download_url: `${here}/dl/SHA256SUMS` },
          ],
        },
      ]),
    );
  } else if (req.url === '/dl/SHA256SUMS') {
    res.end(TARGETS.map((t) => `${UPDATE_SHA}  ${updateName(t)}\n`).join(''));
  } else if (req.url?.startsWith('/dl/')) {
    res.setHeader('content-length', String(UPDATE.length));
    for (let i = 0; i < UPDATE.length; i += 16 * 1024) res.write(UPDATE.subarray(i, i + 16 * 1024));
    res.end();
  } else {
    res.statusCode = 404;
    res.end();
  }
});
github.listen(0, '127.0.0.1');
await once(github, 'listening');
const githubUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (github.address()).port}`;

report('executable size', `${(statSync(exe).size / 2 ** 20).toFixed(1)} MB`);

let log = '';
const started = performance.now();
const server = spawn(exe, [], {
  env: {
    ...process.env,
    AXTIME_DATA_DIR: dataDir,
    AXTIME_PORT: String(port),
    AXTIME_HOST: '127.0.0.1',
    AXTIME_USB_ROOTS: usbRoot,
    AXTIME_UPDATES_URL: githubUrl,
  },
});
server.stdout.on('data', (d) => {
  log += d;
});
server.stderr.on('data', (d) => {
  log += d;
});
const exited = new Promise((resolve) =>
  server.once('exit', (code, signal) => resolve({ code, signal })),
);

try {
  let health;
  for (let i = 0; i < 500 && !health; i++) {
    try {
      const res = await fetch(`${base}/api/v1/health`);
      if (res.ok) health = await res.json();
    } catch {
      await sleep(20);
    }
  }
  if (!health) throw new Error(`the server did not start:\n${log}`);
  report('cold start to first health answer', `${(performance.now() - started).toFixed(0)} ms`);
  report(
    'health',
    JSON.stringify({ version: health.version, build: health.build, db: health.db?.schemaVersion }),
  );
  check(health.version === version, `version ${health.version}, expected ${version}`);
  check(typeof health.build?.commit === 'string' && health.build.commit !== '', 'no build commit');
  check(health.db?.schemaVersion > 0, 'database not migrated');

  const page = await fetch(`${base}/`);
  const html = await page.text();
  check(page.status === 200 && html.includes('<div id="app">'), 'index.html not served');
  const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  // The app falls back to index.html for unknown paths, so a missing bundle would still be 200.
  const js = asset ? await fetch(`${base}${asset}`) : null;
  const jsType = js?.headers.get('content-type') ?? '';
  report('web app script', js ? `${js.status} ${jsType}` : 'missing');
  check(js?.status === 200 && jsType.includes('javascript'), 'web app script not served');

  // Serial ports through the API, which loads serialport from inside the executable (ADR 002;
  // Linux lists through udevadm and only needs the binding to open a port). No hardware needed.
  const setup = await fetch(`${base}/api/v1/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      club: { name: 'Smoke Test Club', shortName: 'smoke' },
      admin: { username: 'smoke', password: 'smoke-test-password-1' },
    }),
  });
  check(setup.status === 201, `setup wizard answered ${setup.status}`);
  const cookie = setup.headers.get('set-cookie')?.split(';')[0] ?? '';
  const ports = await fetch(`${base}/api/v1/hardware/ports`, { headers: { cookie } });
  const listed = /** @type {{ ports?: { path: string }[], error?: string }} */ (
    await ports.json().catch(() => ({}))
  );
  report(
    'serial ports',
    `${ports.status} ${listed.error ? `error: ${listed.error}` : JSON.stringify(listed.ports?.map((p) => p.path))}`,
  );
  check(ports.status === 200 && !listed.error && Array.isArray(listed.ports), 'serial ports');

  await sleep(2000);
  if (process.platform !== 'win32') {
    const rss = await rssMb(server.pid);
    if (rss !== null) report('idle RSS', `${rss.toFixed(1)} MB`);
  }

  // USB live backup: the writer runs in a worker thread, loaded from inside the executable.
  const chosen = await fetch(`${base}/api/v1/usb-backup`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ drive: stick }),
  });
  check(chosen.status === 200, `choosing the USB stick answered ${chosen.status}`);
  /** @type {{ state?: string, message?: string }} */
  let usb = {};
  for (let i = 0; i < 100 && usb.state !== 'ok'; i++) {
    await sleep(100);
    const res = await fetch(`${base}/api/v1/usb-backup`, { headers: { cookie } });
    usb = (await res.json().catch(() => ({}))).status ?? {};
  }
  report('USB live copy', `${usb.state}${usb.message ? `: ${usb.message}` : ''}`);
  check(usb.state === 'ok', `USB live copy is ${usb.state}`);
  check(
    existsSync(path.join(stick, 'AXtime Backup', 'axtime-live.db')),
    'no live copy on the stick',
  );
  if (process.platform !== 'win32') {
    const rss = await rssMb(server.pid);
    if (rss !== null) report('RSS with the USB copy running', `${rss.toFixed(1)} MB`);
  }

  // Check for updates and Download, as on Server settings → Updates.
  const checked = await fetch(`${base}/api/v1/server/updates/check`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ includePrereleases: false }),
  });
  const found = await checked.json().catch(() => ({}));
  check(found.ok === true && found.latest?.version === '99.0.0', 'update check found no 99.0.0');
  const download = await fetch(`${base}/api/v1/server/updates/download`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ version: '99.0.0' }),
  });
  check(download.status === 202, `update download answered ${download.status}`);
  /** @type {{ state?: string, problem?: string | null, file?: string | null }} */
  let state = {};
  for (let i = 0; i < 100 && (state.state === undefined || state.state === 'downloading'); i++) {
    await sleep(100);
    const res = await fetch(`${base}/api/v1/server/updates/download`, { headers: { cookie } });
    state = (await res.json().catch(() => ({}))).download ?? {};
  }
  report('update download', `${state.state}${state.problem ? `: ${state.problem}` : ''}`);
  check(state.state === 'ready', `update download is ${state.state}`);
  check(
    !!state.file && existsSync(state.file) && statSync(state.file).size === UPDATE.length,
    'the downloaded update is missing or the wrong size',
  );
} catch (err) {
  failures.push(err instanceof Error ? err.message : String(err));
} finally {
  github.close();
  // Still running after the checks and the idle wait: a crash here must not pass as a stop.
  const alive = server.exitCode === null && server.signalCode === null;
  check(
    alive,
    `it exited by itself (${server.exitCode ?? server.signalCode}) before being stopped`,
  );
  server.kill('SIGTERM');
}

const { code, signal } = /** @type {{ code: number | null, signal: string | null }} */ (
  await Promise.race([exited, sleep(10_000).then(() => ({ code: null, signal: 'timeout' }))])
);
report('stopped', code === null ? `signal ${signal}` : `exit ${code}`);
check(signal !== 'timeout', 'did not stop within 10 s');
// Windows has no SIGTERM: kill() ends the process there, so its exit code says nothing.
if (process.platform !== 'win32') check(code === 0, `did not stop cleanly (${code ?? signal})`);
if (signal === 'timeout') server.kill('SIGKILL');

rmSync(dataDir, { recursive: true, force: true });
rmSync(usbRoot, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`\nFAILED:\n- ${failures.join('\n- ')}\n\nServer log:\n${log}`);
  process.exitCode = 1;
} else console.log('\nSmoke test passed.');

/**
 * Resident memory of a process in MB, from ps (macOS and Linux), or null.
 * @param {number | undefined} pid
 */
async function rssMb(pid) {
  if (!pid) return null;
  const { execFileSync } = await import('node:child_process');
  try {
    return (
      Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) / 1024
    );
  } catch {
    return null;
  }
}
