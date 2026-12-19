// SPDX-License-Identifier: AGPL-3.0-only

// Records the backup computer demo video (phase 12, P12.11): the main computer and the backup
// computer side by side, with a phone, running the demo club's event; the main computer dies with
// cars on course, the backup computer takes over, the timer cable moves, the Time Keeper checks
// the cars caught in the switch, and timing carries on while the phone follows by itself.
//
// Two real RMs run in this process, each in a throwaway data folder, with the demo club only
// (made-up people). The timer is a fake JaCircuits Chrono console whose cable is "plugged" into
// one computer at a time; its clock keeps running through the switch, as a real console's does.
// The browsers are real (Playwright's Chromium), each recorded to video; ffmpeg puts the three
// side by side with labels and captions.
//   npm run build, then: node scripts/make-backup-demo-video.js [--out backup-demo.mp4]
// Needs ffmpeg on the PATH. PLAYWRIGHT_CHROMIUM_EXECUTABLE picks the browser if Playwright's own
// isn't installed. It runs in real time: about three minutes.

import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startServer } from '../server/src/index.js';
import { DEMO_PASSWORD } from '../server/src/services/demo.js';

const OWNER = { username: 'video-owner', password: 'only for the demo video' };
/** Each pane's browser size, and the phone's. */
const PANE = { width: 760, height: 900 };
const PHONE = { width: 390, height: 844 };
/** A car starts this often, and its run takes about this long (a real autocross course). */
const START_GAP_MS = 25_000;
const RUN_MS = [44_000, 51_000];

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The timer console: start (`A`) and finish (`B`) eyes, a 6-digit millisecond clock that keeps
 * running whatever happens to the computers, and one cable, plugged into one computer's port at a
 * time. A reading sent with the cable unplugged is lost, as it would be.
 */
function createConsole() {
  const startedAt = Date.now() - 100_000;
  /** @type {Map<string, any>} */
  const ports = new Map();
  /** @type {string | null} */
  let cable = null;
  return {
    /** A fake serial port for one computer, as `startServer`'s `openPort` wants. */
    port(/** @type {string} */ computer) {
      const port = /** @type {any} */ (new EventEmitter());
      port.close = async () => port.emit('close');
      port.write = async () => {};
      ports.set(computer, port);
      return port;
    },
    /** What the computer's port list shows: the console only while its cable is plugged in. */
    listed(/** @type {string} */ computer) {
      return cable === computer ? [{ path: 'DEMO', manufacturer: 'Demo timer' }] : [];
    },
    plug(/** @type {string | null} */ computer) {
      cable = computer;
    },
    /**
     * @param {'A' | 'B'} eye
     * @returns {boolean} whether a computer heard it
     */
    send(eye) {
      const stamp = (Date.now() - startedAt) % 1_000_000;
      const port = cable && ports.get(cable);
      if (port) port.emit('data', Buffer.from(`${eye}${String(stamp).padStart(6, '0')}\r\n`));
      return Boolean(port);
    },
  };
}

/** A signed-in API client for one computer. */
async function apiAs(/** @type {string} */ base, /** @type {string} */ username, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (res.status !== 200) throw new Error(`${username} could not sign in (${res.status}).`);
  const cookie = String(res.headers.get('set-cookie')).split(';')[0];
  /** @param {string} method @param {string} route @param {unknown} [body] */
  return async (method, route, body) => {
    const r = await fetch(`${base}/api/v1${route}`, {
      method,
      headers: {
        cookie,
        'x-axtime-client': 'backup-demo-video/1',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await r.json().catch(() => ({}));
    if (r.status >= 400) throw new Error(`${method} ${route}: ${r.status} ${JSON.stringify(json)}`);
    return json;
  };
}

/**
 * Puts the three recordings side by side, with a label over each and the captions underneath.
 * @param {{ videos: string[], captions: { at: number, text: string }[], length: number, work: string, out: string }} options
 */
export function sideBySide({ videos, captions, length, work, out }) {
  const font = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
  // Each text goes in its own file, so drawtext never needs it escaped.
  let texts = 0;
  const textFile = (/** @type {string} */ text) => {
    const file = path.join(work, `text-${texts++}.txt`);
    writeFileSync(file, text);
    return file;
  };
  const label = (/** @type {string} */ text, /** @type {number} */ x) =>
    `drawtext=fontfile=${font}:textfile=${textFile(text)}:x=${x}:y=24:fontsize=30:fontcolor=white`;
  const shown = captions.map((c, i) => {
    const until = captions[i + 1]?.at ?? length;
    return `drawtext=fontfile=${font}:textfile=${textFile(c.text)}:x=(w-text_w)/2:y=1012:fontsize=34:fontcolor=white:enable=between(t\\,${c.at.toFixed(2)}\\,${until.toFixed(2)})`;
  });
  const filter = [
    `color=c=0x1b1f24:s=1920x1080:d=${length.toFixed(2)}[bg]`,
    `[0:v]setpts=PTS-STARTPTS[a]`,
    `[1:v]setpts=PTS-STARTPTS[b]`,
    `[2:v]setpts=PTS-STARTPTS,scale=370:-2[c]`,
    `[bg][a]overlay=x=0:y=80[ab]`,
    `[ab][b]overlay=x=770:y=80[abc]`,
    `[abc][c]overlay=x=1545:y=120:shortest=1,${[
      label('Main computer', 20),
      label('Backup computer', 790),
      label('A phone', 1555),
      ...shown,
    ].join(',')}[out]`,
  ].join(';\n');
  const filterFile = path.join(work, 'filter.txt');
  writeFileSync(filterFile, filter);
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      ...videos.flatMap((v) => ['-i', v]),
      '-filter_complex_script',
      filterFile,
      '-map',
      '[out]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '25',
      '-movflags',
      '+faststart',
      out,
    ],
    { stdio: 'inherit' },
  );
}

/**
 * @param {{ out: string, keep?: boolean }} options
 */
export async function makeBackupDemoVideo({ out, keep = false }) {
  const work = mkdtempSync(path.join(tmpdir(), 'axtime-backup-video-'));
  const timer = createConsole();
  /** @type {Record<string, any>} */
  const running = {};
  /** @param {string} name */
  const start = async (name) => {
    // Each computer names itself after its host name (`Timing laptop`, `Spare laptop`).
    os.hostname = () => name;
    syncBuiltinESMExports();
    const dataDir = path.join(work, name.replace(/\s/g, '-'));
    mkdirSync(dataDir, { recursive: true });
    running[name] = await startServer({
      env: {
        AXTIME_DATA_DIR: dataDir,
        AXTIME_PORT: '0',
        AXTIME_HOST: '127.0.0.1',
        AXTIME_RATE_LIMIT: '0',
      },
      stdout: null,
      openPort: async () => timer.port(name),
      listPorts: async () => ({ ok: true, ports: timer.listed(name) }),
    });
    return `http://127.0.0.1:${running[name].port}`;
  };

  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {},
  );
  /** @type {(() => void) | null} */
  let stopCars = null;
  try {
    const mainUrl = await start('Timing laptop');
    const spareUrl = await start('Spare laptop');

    // The main computer: an owner, the demo club, the console's cable, today's event live.
    const setup = await fetch(`${mainUrl}/api/v1/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        club: { name: 'Video Club', shortName: 'video' },
        admin: { ...OWNER, displayName: 'Video owner' },
      }),
    });
    if (setup.status >= 400) throw new Error(`Setup failed (${setup.status}).`);
    const owner = await apiAs(mainUrl, OWNER.username, OWNER.password);
    await owner('POST', '/demo', {});
    let demo = (await owner('GET', '/demo')).demo;
    for (let i = 0; !demo?.todayEventId && i < 120; i++) {
      await sleep(500);
      demo = (await owner('GET', '/demo')).demo;
    }
    const eventId = demo?.todayEventId;
    if (!eventId) throw new Error('The demo club has no event today.');
    const club = demo.shortName;
    timer.plug('Timing laptop');
    await owner('PUT', '/hardware', {
      enabled: true,
      port: 'DEMO',
      interface: 'jacircuits-chrono',
      recordRaw: false,
    });
    await owner('POST', `/events/${eventId}/live`, {});
    const pin = (
      await owner('POST', `/events/${eventId}/worker-pins`, {
        roles: ['time_keeper'],
        expiresAt: Date.now() + 4 * 3600_000,
      })
    ).items[0].pin;

    // Pairing, off camera, the way a person does it.
    const setupPage = await (await browser.newContext({ viewport: PANE })).newPage();
    const sparePage = await (await browser.newContext({ viewport: PANE })).newPage();
    await setupPage.goto(`${mainUrl}/login`);
    await setupPage.getByLabel('Username').fill(OWNER.username);
    await setupPage.getByLabel('Password').fill(OWNER.password);
    await setupPage.getByRole('button', { name: 'Log in' }).click();
    await setupPage.getByRole('button', { name: 'Log out' }).waitFor();
    await setupPage.goto(`${mainUrl}/server/backups#backup-computer`);
    const card = setupPage.getByTestId('backup-computer');
    await card.getByTestId('backup-computer-pair').click();
    await card.getByTestId('backup-computer-state').waitFor();
    await sparePage.goto(`${spareUrl}/setup`);
    await sparePage.getByTestId('setup-be-backup').getByRole('button').click();
    await sparePage.getByTestId('setup-backup').waitFor();
    await sparePage
      .getByLabel("Or type the main computer's address")
      .fill(`127.0.0.1:${running['Timing laptop'].port}`);
    await sparePage.getByRole('button', { name: 'Pair', exact: true }).last().click();
    await card.getByTestId('backup-computer-check').waitFor();
    await card.getByRole('button', { name: 'They match' }).click();
    await sparePage.getByRole('button', { name: 'They match' }).click();
    await sparePage.getByTestId('setup-backup-paired').waitFor();
    await setupPage.context().close();
    await sparePage.context().close();

    // The cars: the Car Queuer keeps three waiting, the console starts one every START_GAP_MS
    // and finishes it after its run. Cars are held while there is no timing computer.
    let keeperBase = mainUrl;
    let queuer = await apiAs(keeperBase, 'demo-queuer', DEMO_PASSWORD);
    let held = false;
    /** @type {{ startedAt: number, finishAt: number, rawMs: number }[]} */
    const onCourse = [];
    /** Run times of cars that finished with the cable unplugged: only the console saw them. */
    /** @type {number[]} */
    const unseen = [];
    let lastStart = 0;
    let seed = 7;
    const rnd = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const entries = (await owner('GET', `/events/${eventId}/participants`)).items;
    const tick = async () => {
      const now = Date.now();
      for (const car of [...onCourse]) {
        if (car.finishAt <= now) {
          if (!timer.send('B')) unseen.push(car.rawMs);
          onCourse.splice(onCourse.indexOf(car), 1);
        }
      }
      if (held) return;
      const runs = (await queuer('GET', `/events/${eventId}/runs`)).items;
      const waiting = runs.filter((/** @type {any} */ r) => r.status === 'Q');
      if (waiting.length < 3 + onCourse.length) {
        const busy = new Set(waiting.map((/** @type {any} */ r) => r.participantId));
        const free = entries.filter((/** @type {any} */ p) => !busy.has(p.id));
        const next = free[Math.floor(rnd() * free.length)];
        if (next) await queuer('POST', `/events/${eventId}/queue`, { carNumber: next.carNumber });
      }
      if (now - lastStart >= START_GAP_MS) {
        lastStart = now;
        const rawMs = RUN_MS[0] + Math.floor(rnd() * (RUN_MS[1] - RUN_MS[0]));
        onCourse.push({ startedAt: now, finishAt: now + rawMs, rawMs });
        timer.send('A');
      }
    };
    let carsRunning = true;
    const carLoop = (async () => {
      while (carsRunning) {
        await tick().catch((err) => console.warn(`cars: ${err.message}`));
        await sleep(200);
      }
    })();
    stopCars = () => {
      carsRunning = false;
    };

    // Let a car finish on the timer before the cameras roll (the demo day has results already).
    const finished = async () =>
      (await owner('GET', `/events/${eventId}/runs`)).items.filter(
        (/** @type {any} */ r) => r.status === 'F',
      ).length;
    const before = await finished();
    while ((await finished()) === before) await sleep(1000);

    // The three recorded screens.
    const videoDir = path.join(work, 'video');
    const record = (/** @type {{ width: number, height: number }} */ size, extra = {}) =>
      browser.newContext({
        viewport: size,
        recordVideo: { dir: path.join(videoDir, String(Math.random()).slice(2)), size },
        ...extra,
      });
    const contexts = await Promise.all([
      record(PANE),
      record(PANE),
      record(PHONE, { isMobile: true, hasTouch: true }),
    ]);
    const filmStart = Date.now();
    const [mainPage, backupPage, phone] = await Promise.all(contexts.map((c) => c.newPage()));
    /** @type {{ at: number, text: string }[]} */
    const captions = [];
    const caption = (/** @type {string} */ text) => {
      captions.push({ at: (Date.now() - filmStart) / 1000, text });
      console.log(text);
    };

    await mainPage.goto(`${mainUrl}/login`);
    await mainPage.getByLabel('Username').fill('demo-timekeeper');
    await mainPage.getByLabel('Password').fill(DEMO_PASSWORD);
    await mainPage.getByRole('button', { name: 'Log in' }).click();
    await mainPage.getByRole('button', { name: 'Log out' }).waitFor();
    await mainPage.goto(`${mainUrl}/c/${club}/events/${eventId}/time-keeper`);
    await backupPage.goto(`${spareUrl}/`);
    const open = backupPage.getByRole('button', { name: 'Open the backup screen' });
    await backupPage
      .getByTestId('timer-gap')
      .or(open)
      .or(backupPage.locator('.tk-grid'))
      .first()
      .waitFor();
    if (await open.isVisible()) await open.click();
    await phone.goto(`${mainUrl}/c/${club}/events/${eventId}/results`);
    caption('The timing laptop runs the event. The spare laptop follows every change.');
    await sleep(20_000);

    // The main computer dies a few seconds after a start, with an older car still out.
    while (
      !(onCourse.length >= 2 && Date.now() - lastStart > 4000 && Date.now() - lastStart < 6000)
    ) {
      await sleep(100);
    }
    held = true;
    const outAtSwitch = [...onCourse];
    timer.plug(null);
    await running['Timing laptop'].stop();
    delete running['Timing laptop'];
    await mainPage.goto('about:blank');
    await mainPage.setContent(
      '<body style="margin:0;background:#111;color:#888;font:32px sans-serif;display:grid;place-items:center;height:100vh">Switched off</body>',
    );
    caption('The timing laptop dies with two cars on course.');
    await backupPage.getByTestId('backup-lost-contact').waitFor({ timeout: 60_000 });
    caption('15 seconds later the spare says it lost contact.');
    await sleep(2500);
    await backupPage.getByTestId('take-over-open').click();
    await backupPage.getByTestId('take-over').waitFor();
    caption('Take over. Hold cars and make sure the old laptop is off.');
    await sleep(1500);
    await backupPage.getByTestId('take-over-held').check();
    await sleep(800);
    await backupPage.getByTestId('take-over-main-off').check();
    await sleep(1200);
    caption('Move the timer cable. It is found by itself.');
    timer.plug('Spare laptop');
    await backupPage.getByTestId('take-over-found').waitFor({ timeout: 15_000 });
    await sleep(1500);
    caption("Today's Time Keeper PIN, then Take over now.");
    await backupPage.getByLabel('Today’s Time Keeper PIN').pressSequentially(pin, { delay: 120 });
    await sleep(800);
    await backupPage.getByTestId('take-over-now').click();
    // The backup screen is a Time Keeper page already: wait for this computer to be the main one.
    for (let i = 0; i < 60; i++) {
      const state = await (await fetch(`${spareUrl}/api/v1/backup-computer/state`)).json();
      if (state.role !== 'standby') break;
      await sleep(500);
    }
    keeperBase = spareUrl;
    queuer = await apiAs(keeperBase, 'demo-queuer', DEMO_PASSWORD);

    // The older car finished while nobody was timing: its time is on the console.
    caption('The spare is the timing laptop now. It lists the cars to check against the console.');
    const gap = backupPage.getByTestId('timer-gap');
    await gap.waitFor({ timeout: 15_000 });
    await sleep(3000);
    for (const rawMs of unseen.splice(0)) {
      caption('The first car finished during the switch. Its time from the console goes in.');
      await gap.getByTestId('timer-gap-enter').first().click();
      await gap.getByPlaceholder('45.123').pressSequentially((rawMs / 1000).toFixed(3), {
        delay: 120,
      });
      await sleep(600);
      await gap.getByRole('button', { name: 'Save' }).click();
      await sleep(2500);
    }
    caption('The other car is still out. It finishes on the timer by itself.');
    while (outAtSwitch.some((car) => onCourse.includes(car))) await sleep(500);
    await sleep(3000);
    const fine = gap.getByTestId('timer-gap-fine');
    while (await fine.count()) {
      caption('The next car had not started. Nothing to do.');
      await fine.first().click();
      await sleep(1500);
    }
    held = false;
    caption('Timing carries on. The phone moved to the spare by itself.');
    await sleep(25_000);

    // Stop filming, then put the three side by side.
    stopCars();
    await carLoop;
    const videos = [];
    for (const page of [mainPage, backupPage, phone]) videos.push(await page.video().path());
    await Promise.all(contexts.map((c) => c.close()));
    const length = (Date.now() - filmStart) / 1000;
    writeFileSync(path.join(work, 'captions.json'), JSON.stringify({ videos, captions, length }));
    sideBySide({ videos, captions, length, work, out });
    if (keep) console.log(`Raw videos kept in ${videoDir}: ${readdirSync(videoDir).join(', ')}`);
    return out;
  } finally {
    stopCars?.();
    await browser.close();
    for (const server of Object.values(running)) await server.stop();
    if (!keep) rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: path.join(tmpdir(), 'backup-demo.mp4') },
      keep: { type: 'boolean', default: false },
    },
  });
  const file = await makeBackupDemoVideo({ out: values.out, keep: values.keep });
  console.log(file);
  process.exit(0);
}
