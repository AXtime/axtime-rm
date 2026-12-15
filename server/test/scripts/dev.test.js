// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { applyEnvFiles, envFilesFor, proxyTarget } from '../../../scripts/dev.js';

test('proxyTarget follows the configured port and host', () => {
  const cases = [
    { config: { host: '0.0.0.0', port: 3000 }, want: 'http://localhost:3000' },
    { config: { host: '::', port: 8080 }, want: 'http://localhost:8080' },
    { config: { host: '127.0.0.1', port: 4100 }, want: 'http://127.0.0.1:4100' },
    { config: { host: '::1', port: 4100 }, want: 'http://[::1]:4100' },
    { config: { host: '0.0.0.0', port: 0 }, want: undefined },
  ];
  for (const { config, want } of cases) assert.equal(proxyTarget(config), want);
});

test('envFilesFor picks .env, a profile with its local file, or a given file', () => {
  const root = path.resolve('/checkout');
  assert.deepEqual(envFilesFor(undefined, root), [path.join(root, '.env')]);
  assert.deepEqual(envFilesFor('demo', root), [
    path.join(root, 'env', 'demo.local.env'),
    path.join(root, 'env', 'demo.env'),
  ]);
  assert.deepEqual(envFilesFor('mine.env', root), [path.resolve('mine.env')]);
  assert.deepEqual(envFilesFor('../other/x', root), [path.resolve('../other/x')]);
  assert.throws(() => envFilesFor('demo club', root), /not a profile name/);
});

test('applyEnvFiles keeps shell variables and lets the local file win over the profile', () => {
  const files = {
    'demo.local.env': 'AXTIME_PORT=6000\n',
    'demo.env': '# comment\nAXTIME_PORT=5191\nAXTIME_DATA_DIR=data-demo\nAXTIME_LOG_LEVEL=debug\n',
  };
  /** @param {string} file */
  const read = (file) => files[/** @type {keyof typeof files} */ (file)];
  /** @type {NodeJS.ProcessEnv} */
  const env = { AXTIME_LOG_LEVEL: 'warn' };
  const used = applyEnvFiles(env, ['demo.local.env', 'demo.env'], { read });
  assert.deepEqual(used, ['demo.local.env', 'demo.env']);
  assert.deepEqual(env, {
    AXTIME_LOG_LEVEL: 'warn',
    AXTIME_PORT: '6000',
    AXTIME_DATA_DIR: 'data-demo',
  });
});

test('applyEnvFiles skips missing files, and refuses a named profile with none', () => {
  const read = () => undefined;
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  assert.deepEqual(applyEnvFiles(env, ['.env'], { read }), []);
  assert.deepEqual(env, {});
  /** @type {NodeJS.ProcessEnv} */
  const blank = { AXTIME_PORT: '' };
  applyEnvFiles(blank, ['a.local.env', 'a.env'], {
    read: (file) =>
      file === 'a.env' ? 'AXTIME_PORT=4000\nAXTIME_LOG_LEVEL=debug\n' : 'AXTIME_LOG_LEVEL=\n',
  });
  assert.deepEqual(
    blank,
    { AXTIME_PORT: '4000', AXTIME_LOG_LEVEL: 'debug' },
    'empty counts as unset',
  );
  assert.throws(
    () => applyEnvFiles(env, ['a.local.env', 'a.env'], { required: true, read }),
    /No env file found/,
  );
});

test('the committed profiles hold only known settings and give each instance its own ports', () => {
  const dir = new URL('../../../env/', import.meta.url);
  const known = new Set(
    [...readFileSync(new URL('example.env', dir), 'utf8').matchAll(/AXTIME_\w+/g)].map((m) => m[0]),
  );
  const ports = new Set(['5181', '5173']);
  for (const name of readdirSync(dir).filter(
    (f) => f.endsWith('.env') && !f.endsWith('.local.env') && f !== 'example.env',
  )) {
    const vars = parseEnv(readFileSync(new URL(name, dir), 'utf8'));
    for (const key of Object.keys(vars))
      assert.ok(known.has(key), `${name}: ${key} is not in example.env`);
    assert.ok(vars.AXTIME_DATA_DIR?.startsWith('data-'), `${name} needs its own data-* folder`);
    // The usual dev server answers for axtime.local; a second instance must not too.
    assert.ok(vars.AXTIME_PUBLIC_DEMO === '1' || vars.AXTIME_MDNS_NAME === '', `${name}: mDNS on`);
    for (const port of [vars.AXTIME_PORT, vars.AXTIME_DEV_WEB_PORT]) {
      assert.ok(port && !ports.has(port), `${name}: port ${port} is missing or already used`);
      ports.add(port);
    }
  }
});
