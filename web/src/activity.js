// SPDX-License-Identifier: AGPL-3.0-only

// The Activity page (phase-17 P17.1): how its lines and filters read.

const HOUR_MS = 60 * 60 * 1000;

/** The "When" choices, newest first. */
export const WHEN_OPTIONS = [
  { value: 'hour', label: 'Last hour' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Last 7 days' },
  { value: 'all', label: 'All (60 days)' },
];

export const APP_OPTIONS = [
  { value: '', label: 'Every app' },
  { value: 'web', label: 'Web' },
  { value: 'ios', label: 'iOS app' },
  { value: 'android', label: 'Android app' },
  { value: 'unknown', label: 'Unknown' },
];

/**
 * The start of a "When" choice, in epoch ms, or undefined for all.
 * @param {string} when
 * @param {number} now
 * @returns {number | undefined}
 */
export function whenFrom(when, now) {
  if (when === 'hour') return now - HOUR_MS;
  if (when === 'week') return now - 7 * 24 * HOUR_MS;
  if (when === 'today') {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  return undefined;
}

/**
 * Who, as a person reads it: `chris`, `Time Keeper (PIN)`, `visitor`.
 * @param {{ actor: string, role: string | null }} row
 * @param {Record<string, string>} roles Role keys to names (ROLES).
 */
export function whoText({ actor, role }, roles) {
  if (actor.startsWith('worker:')) return `${roles[role ?? ''] ?? role} (PIN)`;
  if (actor === 'visitor' || actor === 'staff') return actor === 'staff' ? 'Staff' : 'Visitor';
  return role && roles[role] ? `${actor} · ${roles[role]}` : actor;
}

/** @param {{ app: string, appVersion: string | null }} row */
export function appText({ app, appVersion }) {
  const name = APP_OPTIONS.find((o) => o.value === app)?.label ?? app;
  return appVersion ? `${name} ${appVersion}` : name;
}

/**
 * What happened: the route, or a socket or read count line in words.
 * @param {{ action: string, count: number, eventId: number | null }} row
 */
export function actionText({ action, count, eventId }) {
  if (action === 'reads') return `${count} reads`;
  const times = count > 1 ? ` (${count} times)` : '';
  return `${actionWords(action, eventId)}${times}`;
}

/** @param {string} action @param {number | null} eventId */
function actionWords(action, eventId) {
  if (action === 'socket.connect') return 'Connected (live updates)';
  if (action === 'socket.disconnect') return 'Disconnected (live updates)';
  if (action.startsWith('socket.resync '))
    return `Caught up after missing updates (${action.slice(14)})`;
  return eventId !== null
    ? action.replace(':eventId', String(eventId)).replace('/events/:id', `/events/${eventId}`)
    : action;
}

/**
 * The result, with the error code of a refusal: `200`, `409 conflict`, `transport close`.
 * @param {{ status: number | null, errorCode: string | null }} row
 */
export function resultText({ status, errorCode }) {
  if (status === null) return errorCode ?? '';
  return errorCode ? `${status} ${errorCode}` : String(status);
}

/** @param {{ status: number | null }} row */
export const isError = ({ status }) => status !== null && status >= 400;
