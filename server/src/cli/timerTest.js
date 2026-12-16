// SPDX-License-Identifier: AGPL-3.0-only

// `axtime timer-test` (P5.9): the timer capture kit without installing or setting up anything.
// RM runs from a throwaway data folder, listens on this computer only and opens the timer test
// page. Recordings go to ./axtime-captures (or --out); the throwaway folder is removed on exit,
// so the recordings are all that is left behind.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_LIVE_URL, loadConfig } from '../config.js';

export const DEFAULT_OUT = 'axtime-captures';

/**
 * The environment for the throwaway server: the caller's, minus every AXTIME_ setting (a data
 * folder, port or address meant for the real install must not apply here), plus ours. Live sync
 * is off; Send to AXti.me follows the real install's settings (`sendSettings`).
 * @param {Record<string, string | undefined>} env
 * @param {string} dataDir
 * @returns {Record<string, string | undefined>}
 */
export function timerTestEnv(env, dataDir) {
  /** @type {Record<string, string | undefined>} */
  const clean = {};
  for (const [key, value] of Object.entries(env))
    if (!key.startsWith('AXTIME_')) clean[key] = value;
  return {
    ...clean,
    AXTIME_DATA_DIR: dataDir,
    AXTIME_HOST: '127.0.0.1',
    AXTIME_PORT: '0',
    AXTIME_MDNS_NAME: '',
    AXTIME_LIVE_ENABLED: '0',
    AXTIME_UPDATES_ENABLED: '0',
  };
}

/**
 * Where Send to AXti.me goes, and whether it may: the real install's live.axti.me settings (its
 * config file and AXTIME_ variables), read without writing anything. Defaults if there is none;
 * off if they can't be read, so a broken file never overrides `liveEnabled: false`.
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {{ liveUrl: string, enabled: boolean }}
 */
export function sendSettings(env, cwd) {
  try {
    const real = loadConfig({ env, cwd, write: false });
    return { liveUrl: real.liveUrl, enabled: real.liveEnabled };
  } catch {
    return { liveUrl: DEFAULT_LIVE_URL, enabled: false };
  }
}

/**
 * The command that opens a URL in the default browser.
 * @param {string} platform
 * @param {string} url
 * @returns {[string, string[]]}
 */
export function browserCommand(platform, url) {
  if (platform === 'darwin') return ['open', [url]];
  if (platform === 'win32') return ['cmd.exe', ['/d', '/c', 'start', '""', url]];
  return ['xdg-open', [url]];
}

/**
 * Starts the throwaway server. Resolves once it listens, with its URL and a `stop` that also
 * removes the throwaway folder.
 * @param {object} options
 * @param {Record<string, string | undefined>} options.env
 * @param {string} options.cwd
 * @param {string} [options.out] recordings folder, relative to cwd
 * @param {boolean} [options.browser] open the page in the default browser
 * @param {(path: string, options?: { baudRate?: number }) => Promise<import('../hardware/ports.js').PortLike>} [options.openPort]
 */
export async function startTimerTest({ env, cwd, out = DEFAULT_OUT, browser = true, openPort }) {
  const { startServer } = await import('../index.js');
  const dataDir = mkdtempSync(path.join(tmpdir(), 'axtime-timer-test-'));
  const capturesDir = path.resolve(cwd, out);
  let running;
  try {
    running = await startServer({
      env: timerTestEnv(env, dataDir),
      cwd,
      stdout: null,
      capturesDir,
      openPort,
      captureSend: sendSettings(env, cwd),
    });
  } catch (err) {
    rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
  const url = `http://127.0.0.1:${running.port}/timer-test`;
  if (browser) {
    try {
      const [command, args] = browserCommand(process.platform, url);
      const child = spawn(command, args, { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
    } catch {
      // No browser to open (a Pi without a desktop): the printed address is enough.
    }
  }
  const server = running;
  return {
    url,
    capturesDir,
    dataDir,
    running: server,
    async stop() {
      await server.stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
