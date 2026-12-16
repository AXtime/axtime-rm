// SPDX-License-Identifier: AGPL-3.0-only

// Runs the server (restarting on change) and the Vite dev server side by side, and stops both
// when either exits or on Ctrl+C. Kept dependency-free on purpose.
//
//   npm run dev                  settings from .env, if there is one
//   npm run dev -- --env demo    settings from env/demo.env (and env/demo.local.env)
//   npm run dev -- --env my.env  settings from that file
//
// The files hold AXTIME_* variables (see env/example.env). Variables already set in the shell
// win over the files, and the files over axtime.config.json in the data folder.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { loadConfig } from '../server/src/config.js';

/**
 * The env files to read for a profile, most important first: `env/<name>.local.env` (yours, not
 * committed) before `env/<name>.env`. A value with a slash or ending in `.env` is a file path.
 * No profile means `.env` in the checkout.
 * @param {string | undefined} profile
 * @param {string} root Folder of the checkout.
 * @returns {string[]}
 */
export function envFilesFor(profile, root) {
  if (!profile) return [path.join(root, '.env')];
  if (/[\\/]/.test(profile) || profile.endsWith('.env')) return [path.resolve(profile)];
  if (!/^[\w-]+$/.test(profile)) {
    throw new Error(
      `"${profile}" is not a profile name (letters, digits, - and _) or a .env file.`,
    );
  }
  return [path.join(root, 'env', `${profile}.local.env`), path.join(root, 'env', `${profile}.env`)];
}

/**
 * Adds the variables of the env files to `env`, without replacing any that are already set (to
 * something other than empty): the shell wins, then the files in the order given. Missing files are skipped, unless none of a
 * named profile's files exist.
 * @param {NodeJS.ProcessEnv} env Changed in place.
 * @param {string[]} files Most important first, from `envFilesFor`.
 * @param {{ required?: boolean, read?: (file: string) => string | undefined }} [options]
 * @returns {string[]} The files that were read.
 */
export function applyEnvFiles(env, files, { required = false, read = readIfExists } = {}) {
  const used = [];
  for (const file of files) {
    const text = read(file);
    if (text === undefined) continue;
    used.push(file);
    for (const [key, value] of Object.entries(parseEnv(text))) {
      // Empty counts as unset, as it does for the server's settings.
      if (env[key] === undefined || env[key] === '') env[key] = value;
    }
  }
  if (required && used.length === 0) {
    throw new Error(`No env file found: looked for ${files.join(' and ')}.`);
  }
  return used;
}

/** @param {string} file */
function readIfExists(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

/**
 * The address Vite's dev proxy forwards API and socket traffic to, from the server's own config
 * (axtime.config.json plus AXTIME_* variables), so a changed port works in dev too.
 * @param {{ host: string, port: number }} config
 * @returns {string | undefined} undefined when the port is picked at start-up (port 0).
 */
export function proxyTarget({ host, port }) {
  if (port === 0) return undefined;
  const wildcard = host === '0.0.0.0' || host === '::';
  const name = wildcard ? 'localhost' : host.includes(':') ? `[${host}]` : host;
  return `http://${name}:${port}`;
}

function main() {
  const webPackage = JSON.parse(
    readFileSync(new URL('../web/package.json', import.meta.url), 'utf8'),
  );

  const root = path.resolve(import.meta.dirname, '..');
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, AXTIME_DEV: '1' };
  /** @type {string | undefined} */
  let profile;
  try {
    const { values } = parseArgs({ options: { env: { type: 'string' } } });
    profile = values.env;
    const used = applyEnvFiles(env, envFilesFor(values.env, root), { required: !!values.env });
    for (const file of used) console.log(`[dev] settings from ${path.relative(root, file)}`);
  } catch (err) {
    console.error(`[dev] ${err instanceof Error ? err.message : err}`);
    process.exitCode = 2;
    return;
  }
  try {
    const target = proxyTarget(loadConfig({ env }));
    if (target) env.AXTIME_DEV_PROXY_TARGET = target;
    else console.warn('[dev] port is 0, so the web dev server cannot proxy to the API server.');
  } catch {
    // The server reports a bad config itself when it starts, and that stops both.
  }

  /** @type {{ name: string, command: string, args: string[] }[]} */
  const tasks = [
    {
      name: 'server',
      command: process.execPath,
      args: ['--watch-path=server/src', 'server/src/index.js'],
    },
  ];
  if (webPackage.scripts?.dev) {
    const args = ['run', 'dev', '--workspace', 'web'];
    // Vite 8 refuses a second dev server per checkout. A profile has its own port, so let it
    // run beside the usual one (strictPort still stops two on the same port).
    if (profile) args.push('--', '--bypass-lock');
    tasks.push({ name: 'web', command: 'npm', args });
  }

  /** @type {import('node:child_process').ChildProcess[]} */
  const children = [];
  let stopping = false;

  function stopAll(code = 0) {
    if (stopping) return;
    stopping = true;
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
    process.exitCode = code;
  }

  for (const task of tasks) {
    // npm is a .cmd file on Windows, which only starts through a shell.
    const child = spawn(task.command, task.args, {
      stdio: 'inherit',
      shell: task.command === 'npm' && process.platform === 'win32',
      env,
    });
    child.on('exit', (code) => {
      if (!stopping) {
        console.log(`[dev] ${task.name} exited with code ${code}; stopping the others.`);
        stopAll(code ?? 1);
      }
    });
    children.push(child);
  }

  process.on('SIGINT', () => stopAll(0));
  process.on('SIGTERM', () => stopAll(0));
}

if (import.meta.main) main();
