// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer } from '../../src/index.js';
import { keepIdleConnections } from './http.js';
import { removeWhenFree } from './tmp.js';

/**
 * Start the real server on a random localhost port with a temp data folder. One cleanup hook
 * stops the server and then deletes the folder, in that order: Windows can't delete the open
 * database and log files. A file Windows still holds a moment after that (a helper process on
 * its way out) leaves the folder to be deleted once the test file is done.
 *
 * @param {import('node:test').TestContext} t
 * @param {{ env?: Record<string, string>, dataDir?: string }} [options] More environment (e.g.
 *   AXTIME_LIVE_URL), and a data folder to start in again (the caller deletes it).
 * @returns {Promise<{ running: import('../../src/index.js').RunningServer, url: string, dataDir: string }>}
 */
export async function startTestServer(t, { env = {}, dataDir: given } = {}) {
  const dataDir = given ?? mkdtempSync(path.join(tmpdir(), 'axtime-server-'));
  let running;
  try {
    running = await startServer({
      env: { AXTIME_DATA_DIR: dataDir, AXTIME_PORT: '0', AXTIME_HOST: '127.0.0.1', ...env },
      stdout: null,
    });
  } catch (err) {
    if (!given) rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
  const server = running;
  keepIdleConnections(server.server);
  t.after(async () => {
    await server.stop();
    if (!given) removeWhenFree(dataDir);
  });
  return { running: server, url: `http://127.0.0.1:${server.port}`, dataDir };
}
