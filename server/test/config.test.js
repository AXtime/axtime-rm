// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  CONFIG_FILE_NAME,
  ConfigError,
  DEFAULT_CHANGE_LOG_MAX_MB,
  DEFAULT_LIVE_URL,
  DEFAULT_MSR_URL,
  DEFAULT_REQUESTS_PER_MINUTE,
  DEFAULT_SESSION_REQUESTS_PER_MINUTE,
  DEFAULT_SOCKETS_PER_ADDRESS,
  DEFAULT_UPDATES_URL,
  DEFAULTS,
  loadConfig,
} from '../src/config.js';
import { tempDir } from './helpers/tmp.js';

test('first run creates the config file with defaults in ./data', (t) => {
  const cwd = tempDir(t);
  const config = loadConfig({ env: {}, cwd });
  assert.deepEqual(config, {
    ...DEFAULTS,
    liveUrl: DEFAULT_LIVE_URL,
    liveEnabled: true,
    msrUrl: DEFAULT_MSR_URL,
    msrEnabled: false,
    updatesUrl: DEFAULT_UPDATES_URL,
    updatesEnabled: true,
    rateLimit: DEFAULT_REQUESTS_PER_MINUTE,
    sessionRateLimit: DEFAULT_SESSION_REQUESTS_PER_MINUTE,
    socketsPerAddress: DEFAULT_SOCKETS_PER_ADDRESS,
    publicDemo: false,
    trustProxy: false,
    dailyBackups: true,
    changeLogMaxMb: DEFAULT_CHANGE_LOG_MAX_MB,
    dataDir: path.join(cwd, 'data'),
  });
  const written = JSON.parse(readFileSync(path.join(cwd, 'data', CONFIG_FILE_NAME), 'utf8'));
  assert.deepEqual(written, DEFAULTS);
});

test('the config file overrides defaults and env vars override the file', (t) => {
  const dataDir = tempDir(t);
  writeFileSync(
    path.join(dataDir, CONFIG_FILE_NAME),
    JSON.stringify({ port: 8080, host: '127.0.0.1', logLevel: 'warn', mdnsName: '' }),
  );
  const env = { AXTIME_DATA_DIR: dataDir };
  assert.deepEqual(loadConfig({ env }), {
    port: 8080,
    host: '127.0.0.1',
    logLevel: 'warn',
    mdnsName: '',
    liveUrl: DEFAULT_LIVE_URL,
    liveEnabled: true,
    msrUrl: DEFAULT_MSR_URL,
    msrEnabled: false,
    updatesUrl: DEFAULT_UPDATES_URL,
    updatesEnabled: true,
    rateLimit: DEFAULT_REQUESTS_PER_MINUTE,
    sessionRateLimit: DEFAULT_SESSION_REQUESTS_PER_MINUTE,
    socketsPerAddress: DEFAULT_SOCKETS_PER_ADDRESS,
    publicDemo: false,
    trustProxy: false,
    dailyBackups: true,
    changeLogMaxMb: DEFAULT_CHANGE_LOG_MAX_MB,
    dataDir,
  });

  const overridden = loadConfig({
    env: {
      ...env,
      AXTIME_PORT: '80',
      AXTIME_HOST: '192.168.1.5',
      AXTIME_LOG_LEVEL: 'debug',
      AXTIME_LIVE_URL: 'http://127.0.0.1:9000',
      AXTIME_MSR_URL: 'http://127.0.0.1:9001/rest',
      AXTIME_MSR_ENABLED: '1',
      AXTIME_LIVE_ENABLED: 'false',
      AXTIME_UPDATES_URL: 'http://127.0.0.1:9002',
      AXTIME_UPDATES_ENABLED: '0',
      AXTIME_RATE_LIMIT: '0',
      AXTIME_SESSION_RATE_LIMIT: '100',
      AXTIME_SOCKETS_PER_ADDRESS: '5',
    },
  });
  assert.deepEqual(overridden, {
    port: 80,
    host: '192.168.1.5',
    logLevel: 'debug',
    mdnsName: '',
    liveUrl: 'http://127.0.0.1:9000',
    liveEnabled: false,
    msrUrl: 'http://127.0.0.1:9001/rest',
    msrEnabled: true,
    updatesUrl: 'http://127.0.0.1:9002',
    updatesEnabled: false,
    rateLimit: 0,
    sessionRateLimit: 100,
    socketsPerAddress: 5,
    publicDemo: false,
    trustProxy: false,
    dailyBackups: true,
    changeLogMaxMb: DEFAULT_CHANGE_LOG_MAX_MB,
    dataDir,
  });
});

test('a relative AXTIME_DATA_DIR resolves against the working folder', (t) => {
  const cwd = tempDir(t);
  const config = loadConfig({ env: { AXTIME_DATA_DIR: 'club-data' }, cwd });
  assert.equal(config.dataDir, path.join(cwd, 'club-data'));
});

test('invalid settings fail with a readable message', async (t) => {
  const cases = [
    { name: 'port out of range', file: { port: 70000 }, env: {}, match: /port must be between/ },
    {
      name: 'live server not a web address',
      file: {},
      env: { AXTIME_LIVE_URL: 'live.axti.me' },
      match: /AXTIME_LIVE_URL must be a web address/,
    },
    {
      name: 'MotorsportReg not a web address',
      file: {},
      env: { AXTIME_MSR_URL: 'api.motorsportreg.com' },
      match: /AXTIME_MSR_URL must be a web address/,
    },
    {
      name: 'live switch not on or off',
      file: {},
      env: { AXTIME_LIVE_ENABLED: 'maybe' },
      match: /AXTIME_LIVE_ENABLED must be true or false/,
    },
    {
      name: 'unknown log level',
      file: { logLevel: 'loud' },
      env: {},
      match: /logLevel must be one of/,
    },
    {
      name: 'non-numeric env port',
      file: {},
      env: { AXTIME_PORT: 'abc' },
      match: /AXTIME_PORT must be a number/,
    },
    {
      name: 'rate limit below 0',
      file: { rateLimit: -1 },
      env: {},
      match: /rateLimit must be 0 \(off\) or more/,
    },
    {
      name: 'non-numeric env rate limit',
      file: {},
      env: { AXTIME_RATE_LIMIT: 'lots' },
      match: /AXTIME_RATE_LIMIT must be a number/,
    },
    {
      name: 'bad env log level',
      file: {},
      env: { AXTIME_LOG_LEVEL: 'x' },
      match: /AXTIME_LOG_LEVEL/,
    },
  ];
  for (const c of cases) {
    await t.test(c.name, (t) => {
      const dataDir = tempDir(t);
      writeFileSync(path.join(dataDir, CONFIG_FILE_NAME), JSON.stringify(c.file));
      assert.throws(
        () => loadConfig({ env: { AXTIME_DATA_DIR: dataDir, ...c.env } }),
        (err) => err instanceof ConfigError && c.match.test(err.message),
      );
    });
  }
});

test('mdnsName must be a host name label, or empty to turn it off', (t) => {
  for (const [mdnsName, ok] of [
    ['axtime-2', true],
    ['', true],
    ['axtime.local', false],
    ['-axtime', false],
    ['two words', false],
  ]) {
    const dataDir = tempDir(t);
    writeFileSync(path.join(dataDir, CONFIG_FILE_NAME), JSON.stringify({ mdnsName }));
    const load = () => loadConfig({ env: { AXTIME_DATA_DIR: dataDir } });
    if (ok) assert.equal(load().mdnsName, mdnsName);
    else assert.throws(load, /mdnsName must be letters, digits and dashes/, String(mdnsName));
  }
});

test('AXTIME_MDNS_NAME overrides the file, and set but empty turns axtime.local off', (t) => {
  for (const [value, want] of [
    ['axtime-2', 'axtime-2'],
    ['', ''],
    [undefined, 'axtime'],
  ]) {
    const dataDir = tempDir(t);
    const env = { AXTIME_DATA_DIR: dataDir, AXTIME_MDNS_NAME: value };
    assert.equal(loadConfig({ env }).mdnsName, want, String(value));
  }
  const dataDir = tempDir(t);
  assert.throws(
    () => loadConfig({ env: { AXTIME_DATA_DIR: dataDir, AXTIME_MDNS_NAME: 'a.local' } }),
    /AXTIME_MDNS_NAME must be letters/,
  );
});

test('a config file that is not JSON fails with the file name', (t) => {
  const dataDir = tempDir(t);
  writeFileSync(path.join(dataDir, CONFIG_FILE_NAME), '{ port: 3000 ');
  assert.throws(
    () => loadConfig({ env: { AXTIME_DATA_DIR: dataDir } }),
    (err) => err instanceof ConfigError && err.message.includes(CONFIG_FILE_NAME),
  );
});

test('a public demo turns off live.axti.me, MotorsportReg, updates and axtime.local', (t) => {
  const cwd = tempDir(t);
  const dir = path.join(cwd, 'data');
  loadConfig({ env: {}, cwd });
  writeFileSync(
    path.join(dir, CONFIG_FILE_NAME),
    JSON.stringify({ liveEnabled: true, msrEnabled: true, updatesEnabled: true }),
  );
  const config = loadConfig({ env: { AXTIME_PUBLIC_DEMO: '1', AXTIME_TRUST_PROXY: 'true' }, cwd });
  assert.equal(config.publicDemo, true);
  assert.equal(config.trustProxy, true);
  assert.equal(config.liveEnabled, false);
  assert.equal(config.msrEnabled, false);
  assert.equal(config.updatesEnabled, false);
  assert.equal(config.mdnsName, '');

  assert.throws(
    () => loadConfig({ env: { AXTIME_PUBLIC_DEMO: 'yes' }, cwd }),
    (err) =>
      err instanceof ConfigError && /AXTIME_PUBLIC_DEMO must be true or false/.test(err.message),
  );
});

test('daily backups and the change log cap are settings; a public demo has its own defaults', (t) => {
  const cwd = tempDir(t);
  const dir = path.join(cwd, 'data');
  const normal = loadConfig({ env: {}, cwd });
  assert.equal(normal.dailyBackups, true);
  assert.equal(normal.changeLogMaxMb, 256);

  const demo = loadConfig({ env: { AXTIME_PUBLIC_DEMO: '1' }, cwd });
  assert.equal(demo.dailyBackups, false);
  assert.equal(demo.changeLogMaxMb, 16);

  // What the file or the environment says wins, on a public demo too.
  writeFileSync(
    path.join(dir, CONFIG_FILE_NAME),
    JSON.stringify({ publicDemo: true, dailyBackups: true, changeLogMaxMb: 64 }),
  );
  const set = loadConfig({ env: { AXTIME_CHANGE_LOG_MAX_MB: '32' }, cwd });
  assert.equal(set.dailyBackups, true);
  assert.equal(set.changeLogMaxMb, 32);
  assert.equal(loadConfig({ env: { AXTIME_DAILY_BACKUPS: '0' }, cwd }).dailyBackups, false);

  assert.throws(
    () => loadConfig({ env: { AXTIME_CHANGE_LOG_MAX_MB: '0' }, cwd }),
    (err) =>
      err instanceof ConfigError && /AXTIME_CHANGE_LOG_MAX_MB must be 1 or more/.test(err.message),
  );
  assert.throws(
    () => loadConfig({ env: { AXTIME_DAILY_BACKUPS: 'maybe' }, cwd }),
    (err) =>
      err instanceof ConfigError && /AXTIME_DAILY_BACKUPS must be true or false/.test(err.message),
  );
});
