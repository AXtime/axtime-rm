// SPDX-License-Identifier: AGPL-3.0-only

// Pages follow the main computer (phase 12, P12.9): a page opened on the main computer's
// numbered address moves to the backup computer once that one took over, and stays signed in
// with a handoff pass kept in advance. A page opened by `axtime.local` needn't move when the main
// computer stops: only the main computer answers the name. Pure helpers here; `realtime/follow.js` runs them.

/** How long the connection must be down before the partner is asked. */
export const DOWN_BEFORE_ASKING_MS = 10_000;
/** How often the partner is asked while the connection stays down. */
export const ASK_EVERY_MS = 5_000;
/** How often a signed-in page fetches a fresh pass (each works 10 minutes). */
export const PASS_EVERY_MS = 4 * 60_000;
/** Slack for the pass timer, so a refresh a little early still fetches a new one. */
export const PASS_SLACK_MS = 30_000;

/**
 * Whether a page on this host moves when its connection drops: a page opened by the shared name
 * (`axtime.local`, from `/lan`'s `mdnsUrl`) reaches the new main computer by itself. A computer's
 * own Bonjour name (`timing-laptop.local`) doesn't move, so it follows like an address.
 * @param {string} hostname
 * @param {string | null | undefined} mdnsUrl
 */
export function followsByAddress(hostname, mdnsUrl) {
  if (!mdnsUrl) return true;
  try {
    return new URL(mdnsUrl).hostname.toLowerCase() !== hostname.toLowerCase();
  } catch {
    return true;
  }
}

/**
 * Whether to move to a partner: only one that says it is the main computer, never just because
 * this one stopped answering. Either it has a higher term than this page's computer (it took
 * over), or this page's computer was the main computer and is now the backup computer (handed
 * over, or someone took over anyway while it still ran).
 * @param {{ role?: string, term?: number } | null} peer The partner's `/connect` answer.
 * @param {{ role: string | null, term: number | null, wasMain: boolean }} own This page's computer
 *   as its socket last told it (role and term null before they were known).
 */
export function shouldMove(peer, own) {
  if (!peer || peer.role !== 'primary' || typeof peer.term !== 'number') return false;
  if (own.wasMain && own.role === 'standby') return true;
  return own.term !== null && peer.term > own.term;
}

/**
 * The same page on the partner, with the pass and the partner's name for the "Switched" note.
 * The pass goes even if it may have run out: the partner checks it by its own clock, which this
 * device's may not match (event computers often run offline).
 * @param {{ pathname: string, search: string, hash: string }} here
 * @param {{ url: string, name: string }} peer
 * @param {string | null} pass
 */
export function moveUrl(here, peer, pass) {
  const url = new URL(`${here.pathname}${here.search}${here.hash}`, peer.url);
  url.searchParams.delete('handoff');
  url.searchParams.delete('switched');
  if (pass) url.searchParams.set('handoff', pass);
  url.searchParams.set('switched', peer.name);
  return url.toString();
}

/**
 * Takes the pass and the note out of the address on arrival, so the pass doesn't stay in the
 * history.
 * @param {string} href
 * @returns {{ pass: string | null, switched: string | null, clean: string | null }} `clean` is
 *   the address without them, or null when there was nothing to take out.
 */
export function arrival(href) {
  const url = new URL(href);
  const pass = url.searchParams.get('handoff');
  const switched = url.searchParams.get('switched');
  if (pass === null && switched === null) return { pass: null, switched: null, clean: null };
  url.searchParams.delete('handoff');
  url.searchParams.delete('switched');
  return { pass, switched, clean: url.toString() };
}
