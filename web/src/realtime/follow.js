// SPDX-License-Identifier: AGPL-3.0-only
import { watch } from 'vue';
import { get, post } from '../api/client.js';
import { fetchLan } from '../api/lan.js';
import {
  ASK_EVERY_MS,
  ASK_TIMEOUT_MS,
  arrival,
  DOWN_BEFORE_ASKING_MS,
  followsByAddress,
  moveUrl,
  PASS_EVERY_MS,
  PASS_SLACK_MS,
  peerKey,
  shouldMove,
} from '../follow.js';
import { router } from '../router.js';
import { useAuthStore } from '../stores/auth.js';
import { useToastsStore } from '../stores/toasts.js';
import { useConnectionStatus, usePairRole } from './socket.js';

/**
 * On arrival from the other computer (P12.9): signs in with the pass, if there is one, and takes
 * it out of the address. Call before the app mounts, so the first page already sees the sign-in.
 * @returns {Promise<string | null>} The name of the computer this page moved to, for the note.
 */
export async function arriveFromPartner() {
  const { pass, switched, clean } = arrival(window.location.href);
  if (clean) {
    window.history.replaceState(window.history.state, '', clean);
    // The router read the address when it was made, pass and all: start it on the clean one, so
    // installing it doesn't put the pass back.
    const url = new URL(clean);
    await router.replace(`${url.pathname}${url.search}${url.hash}`).catch(() => {});
  }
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
 * partner took over, or once this computer handed over. Call once, after the app mounts.
 * @param {string | null} switched From `arriveFromPartner`.
 */
export function startFollowing(switched) {
  const toasts = useToastsStore();
  if (switched) {
    toasts.push(`Switched to the backup computer (${switched}).`, { timeoutMs: 10_000 });
  }
  const auth = useAuthStore();
  const { status } = useConnectionStatus();
  const pairRole = usePairRole();
  /** @type {{ name: string, url: string, role: string }[]} */
  let peers = [];
  /** Whether this page was opened by an address rather than the shared name. */
  let byAddress = true;
  /** Whether this page's computer was the main computer while the page was open. */
  let wasMain = false;
  /** @type {string | null} */
  let pass = null;
  let lastPassAt = 0;
  /** Counts the asking loops started: an older loop stops at its next step. */
  let asking = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let askTimer;
  /** Whether an asking loop is running. */
  let askingNow = false;
  /** The partners as first heard, and whether they changed since (the page needs a reload). */
  /** @type {string | null} */
  let firstPeers = null;
  let staleCsp = false;

  async function refresh() {
    try {
      const lan = await fetchLan();
      peers = lan.peers ?? [];
      byAddress = followsByAddress(window.location.hostname, lan.mdnsUrl);
      const key = peerKey(peers);
      if (firstPeers === null) firstPeers = key;
      else if (key !== firstPeers) staleCsp = true;
      // The connection or the role may have changed while this ran.
      recheck();
      if (!auth.loggedIn) {
        pass = null;
      } else if (peers.length > 0 && Date.now() - lastPassAt >= PASS_EVERY_MS - PASS_SLACK_MS) {
        const issued = await get('/lan/handoff');
        // None after a hand-over (this computer isn't the main one now): keep the one we have.
        if (issued.pass) {
          pass = issued.pass;
          lastPassAt = Date.now();
        }
      }
    } catch {
      // Tried again later.
    }
  }

  /** Starts asking the partner if the page should be, and isn't yet. */
  function recheck() {
    if (askingNow || peers.length === 0) return;
    if (demoted()) startAsking(0);
    else if (status.value !== 'connected' && byAddress) startAsking(DOWN_BEFORE_ASKING_MS);
  }

  const demoted = () => wasMain && pairRole.value.role === 'standby';

  function stopAsking() {
    asking += 1;
    askingNow = false;
    clearTimeout(askTimer);
  }

  /** @param {number} delay */
  function startAsking(delay) {
    stopAsking();
    askingNow = true;
    const loop = asking;
    const ask = async () => {
      for (const peer of peers) {
        try {
          const res = await fetch(`${peer.url}/api/v1/connect`, {
            cache: 'no-store',
            signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
          });
          if (loop !== asking) return;
          if (!res.ok) continue;
          const answer = await res.json();
          if (loop !== asking) return;
          if (shouldMove(answer, { ...pairRole.value, wasMain })) {
            window.location.assign(moveUrl(window.location, peer, pass));
            return;
          }
        } catch {
          // Not reachable from here either: ask again.
        }
      }
      if (loop === asking) askTimer = setTimeout(ask, ASK_EVERY_MS);
    };
    askTimer = setTimeout(ask, delay);
  }

  watch(
    status,
    (now) => {
      if (now === 'connected') {
        if (!demoted()) stopAsking();
        refresh();
      } else if (peers.length > 0 && byAddress) {
        startAsking(DOWN_BEFORE_ASKING_MS);
      }
    },
    { immediate: true },
  );
  // This computer handed over (or someone took over anyway while it still ran): its sockets stay
  // up, so the page moves when it hears it is the backup computer now. A page opened on the backup
  // computer itself (its read-only screen) stays.
  watch(
    () => pairRole.value.role,
    (role) => {
      if (role === 'primary') wasMain = true;
      else if (demoted() && peers.length > 0) startAsking(0);
    },
    { immediate: true },
  );
  // A fresh pass before the last runs out, and the partner's address if it changed.
  setInterval(() => {
    if (status.value === 'connected') refresh();
  }, PASS_EVERY_MS);
  // Signing in, out or again (another role, a renewed PIN) changes the pass: the old one would
  // bring back the old sign-in.
  watch(
    () => JSON.stringify(auth.me ?? null),
    () => {
      pass = null;
      lastPassAt = 0;
      if (status.value === 'connected') refresh();
    },
  );
  // A page loaded before pairing (or before the partner's address changed) may not ask the
  // partner: its Content Security Policy names only the partners known then. It reloads at the
  // next quiet moment: the next change of page, or when it is hidden.
  router.beforeEach((to) => {
    if (!staleCsp) return true;
    window.location.assign(to.fullPath);
    return false;
  });
  document.addEventListener('visibilitychange', () => {
    if (staleCsp && document.visibilityState === 'hidden') window.location.reload();
  });
}
