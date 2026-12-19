// SPDX-License-Identifier: AGPL-3.0-only

// Words for the live sync status on the event home page (phase-10 P10.3) and for linking a club
// to live.axti.me (P10.7b).

/** @param {number} n @param {string} one @param {string} many */
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The status line: what is happening and, where it helps, what to do.
 * @param {import('./api/sync.js').EventSync} sync
 * @param {number} now Epoch ms.
 */
export function syncStatusText(sync, now) {
  switch (sync.status) {
    case 'off':
      return 'Not on live.axti.me. Publish it so people away from the event can follow the results.';
    case 'paused':
      return 'Paused: changes are not being sent.';
    case 'no_key':
      return 'This club isn’t connected to live.axti.me yet: a club admin connects it in the club settings.';
    case 'up_to_date':
      return sync.lastSentAt === null
        ? 'Up to date.'
        : `Up to date, last sent ${agoText(now - sync.lastSentAt)}.`;
    case 'waiting':
      return sync.needsFull && sync.pending === 0
        ? 'Sending the whole event…'
        : `${count(sync.pending, 'change', 'changes')} waiting to send…`;
    case 'offline':
      return `Offline: ${count(sync.pending, 'change', 'changes')} waiting. They go out by themselves when the internet is back.`;
    default:
      return sync.error ?? 'The live server refused the changes.';
  }
}

/** @param {number} ms */
export function agoText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

/**
 * Time left on a code, in words ("12 minutes left").
 * @param {number | null} expiresAt
 * @param {number} now
 */
export function timeLeftText(expiresAt, now) {
  if (expiresAt === null) return '';
  const left = expiresAt - now;
  if (left <= 0) return 'The code has run out.';
  const minutes = Math.ceil(left / 60_000);
  if (minutes < 60) return `${count(minutes, 'minute', 'minutes')} left`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${count(hours, 'hour', 'hours')} left`;
  return `${count(Math.round(hours / 24), 'day', 'days')} left`;
}

/**
 * What a link under way is doing, in words.
 * @param {import('./api/sync.js').LiveLink} link
 * @param {number} now
 */
export function linkStatusText(link, now) {
  if (link.kind === 'code') {
    if (link.status === 'refused') return link.message ?? 'live.axti.me refused the code.';
    return (
      link.message ??
      'RM uses the code as soon as it can reach live.axti.me, now or the next time this computer has internet.'
    );
  }
  switch (link.status) {
    case 'waiting': {
      // RM keeps asking after the code's 30 minutes: once approved, live keeps the key for RM
      // for a day, so "ran out" alone would be wrong for a code approved in time.
      const ranOut = link.expiresAt !== null && link.expiresAt <= now;
      const base = ranOut
        ? 'The code’s time is up. If you approved it on live.axti.me in time, RM picks up the key by itself; if not, press Cancel and connect again.'
        : `Waiting for you to approve it on live.axti.me.${link.expiresAt === null ? '' : ` ${timeLeftText(link.expiresAt, now)}.`}`;
      // Why the last question to live failed (offline, or live refused it), so a stuck pairing
      // says so instead of waiting quietly.
      return link.message ? `${base} ${link.message}` : base;
    }
    case 'review':
      return 'Approved. The new club is waiting for live.axti.me’s review; the key comes by itself once it is approved (RM checks every 10 minutes).';
    case 'expired':
      return link.message ?? 'The pairing code ran out. Start again.';
    case 'cancelled':
      return link.message ?? 'The pairing was turned down on live.axti.me.';
    default:
      return link.message ?? '';
  }
}

/**
 * Whether a link is still going (the page keeps checking on it).
 * @param {import('./api/sync.js').LiveLink | null} link
 */
export const linkActive = (link) =>
  link !== null && (link.status === 'waiting' || link.status === 'review');

/**
 * The address of an event's embeddable results on live.axti.me, from its page's address
 * (`https://<club>.axti.me/e/<event>` → `…/embed/e/<event>`, the only live pages any site may
 * put in a frame). Null for an address that isn't an event page.
 * @param {string | null | undefined} liveUrl
 * @returns {string | null}
 */
export function embedUrl(liveUrl) {
  let url;
  try {
    url = new URL(String(liveUrl ?? ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const m = /^\/e\/([^/]+)\/?$/.exec(url.pathname);
  if (!m) return null;
  return `${url.origin}/embed/e/${m[1]}`;
}

/** @param {string} text */
const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The code a club pastes into its website to show an event's live results (in place of the HTML
 * results file RM 3 used to make: results stay on live.axti.me, where drivers' choices about how
 * their names show apply). Empty when the address isn't an event page.
 * @param {string | null | undefined} liveUrl
 * @param {string} title What the frame shows, for screen readers.
 */
export function embedCode(liveUrl, title) {
  const src = embedUrl(liveUrl);
  if (!src) return '';
  return `<iframe src="${escapeHtml(src)}" title="${escapeHtml(title)}" width="100%" height="480" style="border:0" loading="lazy"></iframe>`;
}
