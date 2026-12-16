// SPDX-License-Identifier: AGPL-3.0-only
import { once } from 'node:events';
import http from 'node:http';

/**
 * Keeps a test server's idle keep-alive connections open until the test closes them.
 *
 * Node closes an idle connection after 5 s (`keepAliveTimeout`). A test that does a long
 * synchronous stretch of database work between two requests (seconds on a slow Windows runner)
 * blocks the event loop past that: the server's timer and fetch's reuse of the pooled connection
 * then race, and the next request fails with ECONNRESET or "could not be reached". The servers
 * here are closed with `closeAllConnections` when the test ends, so nothing is left open.
 * @param {http.Server} server
 */
export function keepIdleConnections(server) {
  server.keepAliveTimeout = 0;
}

/**
 * Listen with `app` on a random localhost port for the rest of the test and return its base URL.
 * @param {import('node:test').TestContext} t
 * @param {http.RequestListener} app
 * @returns {Promise<string>}
 */
export async function listen(t, app) {
  const server = http.createServer(app);
  keepIdleConnections(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return `http://127.0.0.1:${port}`;
}
