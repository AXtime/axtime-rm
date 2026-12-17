// SPDX-License-Identifier: AGPL-3.0-only
import { del, download, get, post } from './client.js';

/**
 * @typedef {import('../../../server/src/domain/updates/steps.js').InstallInfo} InstallInfo
 * @typedef {import('../../../server/src/domain/updates/steps.js').UpgradeStep} UpgradeStep
 * @typedef {import('../../../server/src/services/updates.js').DownloadState} DownloadState
 */

/**
 * @typedef {object} ServerInfo
 * @property {string} version
 * @property {{ commit: string, target: string } | null} build
 * @property {string} dataDir Where this computer keeps AXti.me's data.
 * @property {string} node
 * @property {InstallInfo} install
 * @property {{ enabled: boolean, releasesUrl: string }} updates
 * @property {{ id: number, name: string, date: string, isLive: boolean }[]} eventsNow Events
 *   today, and the live one.
 * @property {{ photos: number, bytes: number, originalBytes: number, freeBytes: number, roomForEventPhotos: boolean }} photos
 *   Photo files on this computer and free space on the data folder's disk (phase-13).
 */

/**
 * @typedef {object} ReleaseInfo
 * @property {string} version
 * @property {string} name
 * @property {string} notes
 * @property {boolean} prerelease
 * @property {string | null} publishedAt
 * @property {string} url
 */

/**
 * @typedef {{ ok: false, problem: string } | {
 *   ok: true,
 *   checkedAt: number,
 *   current: string,
 *   includePrereleases: boolean,
 *   latest: ReleaseInfo | null,
 *   updateAvailable: boolean,
 *   newer: ReleaseInfo[],
 *   asset: { name: string, size: number } | null,
 *   sourceSteps: UpgradeStep[],
 * }} UpdateCheck
 */

/** @returns {Promise<ServerInfo>} */
export const fetchServerInfo = () => get('/server');

/** @param {boolean} includePrereleases @returns {Promise<UpdateCheck>} */
export const checkForUpdates = (includePrereleases) =>
  post('/server/updates/check', { includePrereleases });

/** @returns {Promise<{ download: DownloadState, steps: UpgradeStep[] }>} */
export const fetchDownload = () => get('/server/updates/download');

/** @param {string} version @returns {Promise<{ download: DownloadState }>} */
export const startDownload = (version) => post('/server/updates/download', { version });

/** @returns {Promise<{ download: DownloadState }>} */
export const removeDownload = () => del('/server/updates/download');

/**
 * @typedef {object} ActivityRow One line of the activity log (phase-17 P17.1).
 * @property {number} id
 * @property {number} at
 * @property {string} actor
 * @property {string | null} role
 * @property {number | null} clubId
 * @property {number | null} eventId
 * @property {string | null} session
 * @property {string | null} ip
 * @property {string} app
 * @property {string | null} appVersion
 * @property {string} action
 * @property {number | null} status
 * @property {string | null} errorCode
 * @property {number | null} ms
 * @property {number} count
 */

/**
 * @typedef {object} ActivityFilter
 * @property {number} [eventId]
 * @property {string} [who]
 * @property {string} [app]
 * @property {boolean} [errorsOnly]
 * @property {number} [from]
 * @property {number} [beforeAt]
 * @property {number} [beforeId]
 * @property {number} [limit]
 */

/** @param {Record<string, unknown>} filter */
function activityQuery(filter) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined || value === '' || value === false) continue;
    params.set(key, value === true ? '1' : String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/**
 * @param {ActivityFilter} filter
 * @returns {Promise<{ items: ActivityRow[], more: boolean }>}
 */
export const listActivity = (filter) => get(`/activity${activityQuery({ ...filter })}`);

/**
 * Downloads these lines as CSV; `truncated` is the line count when there were more.
 * @param {ActivityFilter & { ip?: boolean }} filter
 */
export const downloadActivityCsv = async ({
  beforeAt: _at,
  beforeId: _page,
  limit: _limit,
  ...filter
}) => {
  const file = await download(
    `/activity.csv${activityQuery({ ...filter })}`,
    'axtime-activity.csv',
  );
  const cut = Number(file.headers.get('x-axtime-truncated') ?? 0);
  return { blob: file.blob, fileName: file.fileName, truncated: cut > 0 ? cut : null };
};
