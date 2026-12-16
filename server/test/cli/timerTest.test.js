// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  browserCommand,
  sendSettings,
  startTimerTest,
  timerTestEnv,
} from '../../src/cli/timerTest.js';
import { runCli } from '../../src/cli.js';
import { tempDir } from '../helpers/tmp.js';

test('the throwaway server ignores the real install’s settings', () => {
  const env = timerTestEnv(
    {
      PATH: '/bin',
      AXTIME_DATA_DIR: '/srv/axtime',
      AXTIME_HOST: '0.0.0.0',
      AXTIME_PORT: '80',
      AXTIME_LIVE_URL: 'https://live.example',
    },
    '/tmp/x',
  );
  assert.equal(env.PATH, '/bin');
  assert.equal(env.AXTIME_DATA_DIR, '/tmp/x');
  assert.equal(env.AXTIME_HOST, '127.0.0.1');
  assert.equal(env.AXTIME_PORT, '0');
  assert.equal(env.AXTIME_MDNS_NAME, '');
  // Live sync is off; Send to AXti.me follows the real install (sendSettings).
  assert.equal(env.AXTIME_LIVE_URL, undefined);
  assert.equal(env.AXTIME_LIVE_ENABLED, '0');
  assert.equal(env.AXTIME_UPDATES_ENABLED, '0');
});

test('Send to AXti.me follows the real install’s live.axti.me settings', (t) => {
  const cwd = tempDir(t);
  assert.deepEqual(sendSettings({ AXTIME_DATA_DIR: path.join(cwd, 'none') }, cwd), {
    liveUrl: 'https://live.axti.me',
    enabled: true,
  });
  assert.deepEqual(
    sendSettings(
      {
        AXTIME_DATA_DIR: path.join(cwd, 'none'),
        AXTIME_LIVE_URL: 'https://live.example',
        AXTIME_LIVE_ENABLED: '0',
      },
      cwd,
    ),
    { liveUrl: 'https://live.example', enabled: false },
  );
  // Read only: nothing was written for the real install.
  assert.equal(existsSync(path.join(cwd, 'none')), false);
  // Settings that can't be read keep Send off: they may say live.axti.me is turned off.
  const broken = path.join(cwd, 'broken');
  mkdirSync(broken);
  writeFileSync(path.join(broken, 'axtime.config.json'), '{ "liveEnabled": false,');
  assert.deepEqual(sendSettings({ AXTIME_DATA_DIR: broken }, cwd), {
    liveUrl: 'https://live.axti.me',
    enabled: false,
  });
});

test('opening the browser on each system', () => {
  assert.deepEqual(browserCommand('darwin', 'http://x'), ['open', ['http://x']]);
  assert.deepEqual(browserCommand('linux', 'http://x'), ['xdg-open', ['http://x']]);
  assert.equal(browserCommand('win32', 'http://x')[0], 'cmd.exe');
});

test('axtime timer-test: no setup, this computer only, recordings where asked', async (t) => {
  const cwd = tempDir(t);
  const run = await startTimerTest({ env: {}, cwd, out: 'caps', browser: false });
  let stopped = false;
  t.after(async () => {
    if (!stopped) await run.stop();
  });
  assert.match(run.url, /^http:\/\/127\.0\.0\.1:\d+\/timer-test$/);
  assert.equal(run.capturesDir, path.join(cwd, 'caps'));
  const api = new URL('/api/v1/timer-test', run.url);
  const res = await fetch(api);
  assert.equal(res.status, 200);
  // The page itself is served for the router to show (the built web app may be missing in a
  // checkout that wasn't built, so only the API is checked here).
  assert.equal(run.running.config.host, '127.0.0.1');
  await run.stop();
  stopped = true;
  assert.equal(existsSync(run.dataDir), false);
});

test('timer-test takes no arguments', async () => {
  /** @type {string[]} */
  const errors = [];
  const code = await runCli(['timer-test', 'extra'], {
    env: {},
    cwd: process.cwd(),
    out: () => {},
    err: (text) => errors.push(text),
  });
  assert.equal(code, 2);
  assert.match(errors[0], /takes no arguments/);
});
