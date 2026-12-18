// SPDX-License-Identifier: AGPL-3.0-only

// Pages follow the main computer (phase 12, P12.9): a page opened on the main computer's
// numbered address moves to the backup computer once that one took over, and stays signed in
// with a handoff pass kept in advance. A page opened by `axtime.local` needn't move: only the main
// computer answers the name. Pure helpers here; `realtime/follow.js` runs them.

/** How long the connection must be down before the partner is asked. */
export const DOWN_BEFORE_ASKING_MS = 10_000;
/** How often the partner is asked while the connection stays down. */
export const ASK_EVERY_MS = 5_000;
/** How often a signed-in page fetches a fresh pass (each works 10 minutes). */
export const PASS_EVERY_MS = 4 * 60_000;

/**
 * Whether a page on this host moves at all: the shared name already follows the main computer.
 * @param {string} hostname
 */
export const followsByAddress = (hostname) => !/\.local$/i.test(hostname);

/**
 * Whether to move to a partner: only one that says it is the main computer, with a higher term
 * than the computer this page is on. Never just because this one stopped answering.
 * @param {{ role?: string, term?: number } | null} peer The partner's `/connect` answer.
 * @param {number | null} ownTerm This page's computer's term (null before it was known).
 */
export function shouldMove(peer, ownTerm) {
  if (!peer || peer.role !== 'primary' || typeof peer.term !== 'number') return false;
  return ownTerm !== null && peer.term > ownTerm;
}

/**
 * The same page on the partner, with the pass (while it works) and the partner's name for the
 * "Switched" note.
 * @param {{ pathname: string, search: string, hash: string }} here
 * @param {{ url: string, name: string }} peer
 * @param {{ pass: string, expiresAt: number } | null} pass
 * @param {number} now
 */
export function moveUrl(here, peer, pass, now) {
  const url = new URL(`${here.pathname}${here.search}${here.hash}`, peer.url);
  url.searchParams.delete('handoff');
  url.searchParams.delete('switched');
  if (pass && pass.expiresAt > now) url.searchParams.set('handoff', pass.pass);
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
