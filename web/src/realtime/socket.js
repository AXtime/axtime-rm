// SPDX-License-Identifier: AGPL-3.0-only
import { io } from 'socket.io-client';
import { computed, readonly, ref } from 'vue';
import { EVENTS } from '../../../server/src/realtime/events.js';
import { CLIENT_NAME } from '../api/clientName.js';

export { EVENTS };

/** @typedef {'connected' | 'reconnecting' | 'offline'} ConnectionStatus */

// One connection for the whole app. Same origin: Vite proxies /socket.io in dev, and the Node
// server serves both in production. socket.io retries forever with backoff, which suits phones
// moving in and out of event Wi-Fi.
export const socket = io({
  autoConnect: false,
  reconnectionDelay: 500,
  reconnectionDelayMax: 5000,
  // Which app and version this is, for the server's activity log (phase-17 P17.1).
  auth: { client: CLIENT_NAME },
});

/** @type {import('vue').Ref<ConnectionStatus>} */
const status = ref('reconnecting');
/** @type {import('vue').Ref<string | null>} */
const serverVersion = ref(null);
/**
 * The timing hardware as `system:hello` and `system:status` tell it (null: none, or an older RM).
 * @type {import('vue').Ref<import('../hardware.js').PublicTimer | null>}
 */
const timer = ref(null);
/**
 * This computer's part in a pair, as `system:hello` and `system:status` tell it (phase 12, P12.9):
 * role `single`, `primary` or `standby`, and its term (null before it was known, or an older RM).
 * @type {import('vue').Ref<{ role: string | null, term: number | null }>}
 */
const pairRole = ref({ role: null, term: null });
/** @param {any} connect */
function notePair(connect) {
  pairRole.value = {
    role: typeof connect?.role === 'string' ? connect.role : null,
    term: typeof connect?.term === 'number' ? connect.term : null,
  };
}

function update() {
  // The browser's offline event can arrive before socket.io notices the drop, so check it first.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) status.value = 'offline';
  else if (socket.connected) status.value = 'connected';
  else status.value = 'reconnecting';
}

socket.on('connect', update);
socket.on('disconnect', update);
socket.on('connect_error', update);
socket.on(EVENTS.SYSTEM_HELLO, (hello) => {
  serverVersion.value = hello?.version ?? null;
  timer.value = hello?.connect?.timer ?? null;
  notePair(hello?.connect);
});
socket.on(EVENTS.SYSTEM_STATUS, (connect) => {
  timer.value = connect?.timer ?? null;
  notePair(connect);
});
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    update();
    if (!socket.connected) socket.connect();
  });
  window.addEventListener('offline', update);
}

/** Start the connection (called once from main.js). */
export function connectSocket() {
  if (!socket.connected) socket.connect();
}

/**
 * Connect again so the server sees the new session cookie (after logging in or out). Streams
 * rejoin on `connect`, and the server checks permissions again then.
 */
export function reconnectSocket() {
  if (socket.connected || socket.active) socket.disconnect();
  socket.connect();
}

/**
 * Connection state for the status badge and anything that should pause while offline.
 * @returns {{ status: Readonly<import('vue').Ref<ConnectionStatus>>, serverVersion: Readonly<import('vue').Ref<string | null>> }}
 */
export function useConnectionStatus() {
  return { status: readonly(status), serverVersion: readonly(serverVersion) };
}

/**
 * The timing hardware's last known state, for the header's timer icon. It is only known while
 * connected, so it reads null while the connection is down.
 */
export function useTimerStatus() {
  return computed(() => (status.value === 'connected' ? timer.value : null));
}

/** This computer's role and term in a pair, for pages that follow the main computer (P12.9). */
export function usePairRole() {
  return readonly(pairRole);
}
