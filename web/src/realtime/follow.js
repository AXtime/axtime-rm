// SPDX-License-Identifier: AGPL-3.0-only
import { watch } from 'vue';
import { get, post } from '../api/client.js';
import { fetchLan } from '../api/lan.js';
import {
  ASK_EVERY_MS,
  arrival,
  DOWN_BEFORE_ASKING_MS,
  followsByAddress,
  moveUrl,
  PASS_EVERY_MS,
  shouldMove,
} from '../follow.js';
import { useAuthStore } from '../stores/auth.js';
import { useToastsStore } from '../stores/toasts.js';
import { useConnectionStatus } from './socket.js';

/**
 * On arrival from the other computer (P12.9): signs in with the pass, if there is one, and takes
 * it out of the address. Call before the app mounts, so the first page already sees the sign-in.
 * @returns {Promise<string | null>} The name of the computer this page moved to, for the note.
 */
export async function arriveFromPartner() {
  const { pass, switched, clean } = arrival(window.location.href);
  if (clean) window.history.replaceState(window.history.state, '', clean);
  if (pass) {
    try {
      await post('/lan/handoff', { pass });
    } catch {
      // Refused or out of time: the page asks for a sign-in as usual.
    }
  }
  return switched;
}

/**
 * Keeps the partner's address and a fresh pass while connected, and moves the page once the
 * partner took over. Call once, after the app mounts.
 * @param {string | null} switched From `arriveFromPartner`.
 */
export function startFollowing(switched) {
  const toasts = useToastsStore();
  if (switched) {
    toasts.push(`Switched to the backup computer (${switched}).`, { timeoutMs: 10_000 });
  }
  if (!followsByAddress(window.location.hostname)) return;
  const auth = useAuthStore();
  const { status } = useConnectionStatus();
  /** @type {{ name: string, url: string, role: string }[]} */
  let peers = [];
  /** @type {number | null} */
  let ownTerm = null;
  /** @type {{ pass: string, expiresAt: number } | null} */
  let pass = null;
  let lastPassAt = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let asking;

  async function refresh() {
    try {
      const [lan, connect] = await Promise.all([fetchLan(), get('/connect')]);
      peers = lan.peers ?? [];
      ownTerm = typeof connect.term === 'number' ? connect.term : null;
      if (peers.length > 0 && auth.loggedIn && Date.now() - lastPassAt >= PASS_EVERY_MS) {
        const issued = await get('/lan/handoff');
        pass = issued.pass ? { pass: issued.pass, expiresAt: issued.expiresAt } : null;
        lastPassAt = Date.now();
      }
      if (!auth.loggedIn) pass = null;
    } catch {
      // Tried again later.
    }
  }

  async function ask() {
    for (const peer of peers) {
      try {
        const res = await fetch(`${peer.url}/api/v1/connect`, { cache: 'no-store' });
        if (!res.ok) continue;
        if (shouldMove(await res.json(), ownTerm)) {
          window.location.assign(moveUrl(window.location, peer, pass, Date.now()));
          return;
        }
      } catch {
        // Not reachable from here either: ask again.
      }
    }
    asking = setTimeout(ask, ASK_EVERY_MS);
  }

  watch(
    status,
    (now) => {
      clearTimeout(asking);
      if (now === 'connected') {
        refresh();
      } else if (peers.length > 0) {
        asking = setTimeout(ask, DOWN_BEFORE_ASKING_MS);
      }
    },
    { immediate: true },
  );
  // A fresh pass before the last runs out, and the partner's address if it changed.
  setInterval(() => {
    if (status.value === 'connected') refresh();
  }, PASS_EVERY_MS);
  // Signing in or out changes whether there is a pass.
  watch(
    () => auth.loggedIn,
    () => {
      lastPassAt = 0;
      if (status.value === 'connected') refresh();
    },
  );
}
