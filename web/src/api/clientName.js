// SPDX-License-Identifier: AGPL-3.0-only

// Sent with every request and socket as `X-AXTime-Client` (phase-17 P17.1), so the server's
// activity log shows which app and version a device runs: a phone still on an old cached page
// shows up as an older web version.

/** The header's name. */
export const CLIENT_HEADER = 'x-axtime-client';

// The build writes the version in (`define` in web/vite.config.js); tests in Node have none.
const version = typeof globalThis.__RM_VERSION__ === 'string' ? globalThis.__RM_VERSION__ : 'dev';

/** `web/<version>`, for example `web/3.0.0`. */
export const CLIENT_NAME = `web/${version}`;
