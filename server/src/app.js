// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express from 'express';
import { activityRouter, activityUnavailable, captureActivity } from './api/activity.js';
import { announcementsRouter } from './api/announcements.js';
import { authRouter } from './api/auth.js';
import { backupsRouter } from './api/backups.js';
import { classRunGroupsRouter } from './api/classRunGroups.js';
import { cloudBackupsRouter } from './api/cloudBackups.js';
import { clubsRouter } from './api/clubs.js';
import { connectRouter } from './api/connect.js';
import { demoRouter } from './api/demo.js';
import { errorBody, HttpError } from './api/errors.js';
import { eventsRouter } from './api/events.js';
import { exportsRouter } from './api/exports.js';
import { handoffRouter } from './api/handoff.js';
import { hardwareRouter } from './api/hardware.js';
import { healthRouter } from './api/health.js';
import { lanRouter } from './api/lan.js';
import { membersRouter } from './api/members.js';
import { msrRouter } from './api/msr.js';
import { multiDayRouter } from './api/multiDay.js';
import { participantsRouter } from './api/participants.js';
import { photosRouter } from './api/photos.js';
import { publicDemoGuard } from './api/publicDemo.js';
import { recordInputs } from './api/recordInputs.js';
import { recordingsRouter } from './api/recordings.js';
import { rmImportRouter } from './api/rmImport.js';
import { seasonsRouter } from './api/seasons.js';
import { serverRouter } from './api/server.js';
import { setupRouter } from './api/setup.js';
import { replicaStreamRouter, standbyRouter } from './api/standby.js';
import { standingsRouter } from './api/standings.js';
import { statsRouter } from './api/stats.js';
import { syncRouter } from './api/sync.js';
import { timerTestRouter } from './api/timerTest.js';
import { timingRouter } from './api/timing.js';
import { usbBackupRouter } from './api/usbBackup.js';
import { usersRouter } from './api/users.js';
import { requireJsonWrites } from './api/validate.js';
import { workersRouter } from './api/workers.js';
import { authResolver, loadSession } from './auth/middleware.js';
import { apiRateLimit, limitsOf, loginRateLimit, replicaFileRateLimit } from './auth/rateLimit.js';
import { createLoginThrottle } from './auth/throttle.js';
import { DEFAULT_LIVE_URL, DEFAULT_MSR_URL } from './config.js';
import { eventsRepo } from './db/repos/events.js';
import { recordingsRepo } from './db/repos/recordings.js';
import { machineSettingsRepo } from './db/repos/settings.js';
import { ReadOnlyDatabaseError } from './db/sqlite.js';
import { listPorts as listSerialPorts } from './hardware/ports.js';
import { msrClient } from './integrations/msr/client.js';
import { createMsrIntegration } from './integrations/msr/index.js';
import { secretBox } from './integrations/secretBox.js';
import { createHub } from './realtime/hub.js';
import { createCloudBackups } from './services/cloudBackup.js';
import { createConnectInfo } from './services/connectInfo.js';
import { createDemoService } from './services/demo.js';
import { createDemoTimer } from './services/demoTimer.js';
import { createLiveLink } from './services/liveLink.js';
import { createPhotoFetch } from './services/photoFetch.js';
import { createSync } from './services/sync.js';
import { createSyncSender, liveClient } from './services/syncSender.js';
import { createTimingService } from './services/timing.js';
import { BUILD } from './version.js';

// On a backup computer (P12.7): the main computer's pairing requests, and unpairing this one.
const STANDBY_ALLOWED =
  /^\/(?:replica\/|setup\/backup-computer\/pair\/?$|backup-computer\/take-over\/?$)/i;
const STANDBY_REFUSAL =
  'This is the backup computer. Make changes on the main computer; this one copies them.';
const HANDOVER_REFUSAL =
  'Handing over to the backup computer: changes wait a few seconds, then go to the backup computer.';

// The restore requests themselves (local and cloud, P10.6): the restore waits for every other
// request. Matched the way the router matches (any case, an optional trailing slash), or a
// restore would wait for itself.
export const RESTORE_ROUTE =
  /^\/(?:backups\/(?:[^/]+\/)?|clubs\/\d+\/cloud-backups\/[^/]+\/|usb-backup\/|setup\/usb-)restore\/?$/i;
/** @type {string | null} */
let testTempDir = null;

/**
 * A folder for the test-only defaults below. They share one private folder per process, made on
 * first use (`mkdtemp`: a new name only this account can open), rather than a fixed name in the
 * shared temp folder that another account on the machine could create first.
 * @param {string} name
 */
function testTempFolder(name) {
  testTempDir ??= mkdtempSync(path.join(tmpdir(), 'axtime-app-'));
  return path.join(testTempDir, name);
}

/** Where `npm run build` puts the web app. */
export const DEFAULT_WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));

// Only our own origin. 'self' covers same-origin WebSocket connections for socket.io. data: images
// cover small inline SVG/PNG assets that Vite inlines. No outside host is ever allowed (offline rule).
// A paired computer's pages may also ask its partner, always on the local network (pairing
// refuses anything else), whether it took over (phase 12, P12.9).
/** @param {string[]} [peerOrigins] */
export function contentSecurityPolicy(peerOrigins = []) {
  return [
    "default-src 'self'",
    "img-src 'self' data:",
    ["connect-src 'self'", ...peerOrigins].join(' '),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

/**
 * The partners' origins (`http://host:port`), for the CSP and CORS.
 * @param {() => { url: string }[]} [getPeers]
 * @returns {string[]}
 */
export function peerOrigins(getPeers) {
  if (!getPeers) return [];
  /** @type {string[]} */
  const origins = [];
  for (const peer of getPeers()) {
    try {
      origins.push(new URL(peer.url).origin);
    } catch {
      // Not a URL: never added to a header.
    }
  }
  return origins;
}

/**
 * Build the Express app. It does not listen; `index.js` (or a test) does that.
 *
 * @param {object} deps
 * @param {import('./log.js').Logger} deps.log
 * @param {string} deps.version
 * @param {() => number} [deps.clock] Epoch ms.
 * @param {() => import('./api/health.js').DbInfo | null} [deps.getDbInfo]
 * @param {import('./db/sqlite.js').Db} [deps.db] Without it, only health and static files are
 *   served (handy for tests of the HTTP plumbing).
 * @param {() => string[]} [deps.getLanUrls] Addresses shown at the end of setup.
 * @param {() => string | null} [deps.getMdnsUrl] `http://axtime.local:<port>` when it is answered.
 * @param {() => { name: string, url: string, role: string }[]} [deps.getPeers] The other computer of
 *   a pair (P12.9).
 * @param {ReturnType<typeof import('./services/handoff.js').createHandoff>} [deps.handoff] Handoff
 *   passes (P12.9).
 * @param {string} [deps.webDist] Folder with the built web app.
 * @param {string} [deps.uploadsDir] Folder for uploaded files (course maps). `startServer`
 *   passes `<dataDir>/uploads`; the temp-folder default is only for tests of the HTTP plumbing.
 * @param {import('./realtime/hub.js').Hub} [deps.hub] Where routes publish realtime updates.
 * @param {ReturnType<typeof createTimingService>} [deps.timing] The process's one timing service
 *   (`index.js` shares it with the streams); made here when not given, for tests.
 * @param {ReturnType<typeof import('./hardware/manager.js').createHardwareManager>} [deps.hardware]
 *   Timing hardware (P5.4); the hardware API is only mounted with it.
 * @param {string} [deps.capturesDir] Hardware recordings and files to replay.
 * @param {ReturnType<typeof import('./hardware/session.js').createCaptureSessions>} [deps.captureSessions]
 * @param {ReturnType<typeof import('./services/captureSend.js').createCaptureSender>} [deps.captureSender]
 *   The timer test's recordings (P5.9); its API is only mounted with it.
 * @param {string} [deps.importsDir] RM 2 backups waiting to be imported, and import reports (P9.4).
 * @param {ReturnType<typeof import('./services/backup.js').createBackupService>} [deps.backups]
 * @param {ReturnType<typeof import('./services/usbBackup.js').createUsbBackupService>} [deps.usbBackup]
 *   The USB live backup (phase 12); `index.js` makes and starts it.
 *   Backups (P8.5); the backup API is only mounted with it.
 * @param {ReturnType<typeof import('./services/standby.js').createStandbyService>} [deps.standby]
 *   Pairing a backup computer (P12.6).
 * @param {ReturnType<typeof import('./services/replica.js').createReplicaSource>} [deps.replicaSource]
 *   The copy stream the backup computer pulls (P12.7).
 * @param {() => object | null} [deps.replicaHealth] How the copy stream is doing, on either
 *   computer (P12.7).
 * @param {import('./api/standby.js').TakeOverDeps} [deps.takeOver] Take over, hand over and the
 *   partner's term (P12.8).
 * @param {() => number} [deps.listenPort] The port this server listens on.
 * @param {ReturnType<typeof createDemoService>} [deps.demo] The demo club; made here when not given.
 * @param {ReturnType<typeof createDemoTimer>} [deps.demoTimer] The demo timer; made here when not
 *   given.
 * @param {string} [deps.liveUrl] The live results server (phase 10).
 * @param {ReturnType<typeof createSync>} [deps.sync] Live sync (P10.1); made here when not given.
 * @param {ReturnType<typeof liveClient>} [deps.liveClient] Talks to the live server.
 * @param {ReturnType<typeof createSyncSender>} [deps.syncSender] Sends to it; `index.js` starts
 *   it. Made here (not started) when not given.
 * @param {boolean} [deps.liveEnabled] False turns live.axti.me off on this computer (P10.7).
 * @param {() => import('./services/connectInfo.js').ConnectInfo} [deps.connectInfo] What
 *   `GET /connect` answers (iOS plan A2); made here from `db` when not given.
 * @param {import('./install.js').Install} [deps.install] This computer, as live.axti.me lists it.
 * @param {ReturnType<typeof createLiveLink>} [deps.liveLink] Linking clubs to live (P10.7a);
 *   `index.js` starts it. Made here (not started) when not given.
 * @param {string} [deps.msrUrl] MotorsportReg's API (phase 11).
 * @param {boolean} [deps.msrEnabled] Whether the MotorsportReg routes work; off by default until
 *   the integration is checked against MSR's current API.
 * @param {import('./integrations/msr/index.js').MsrIntegration} [deps.msr] The MotorsportReg
 *   integration; made here when not given, with a key that lasts only while the app runs.
 * @param {{ dataDir: string, install: import('./services/updates.js').InstallInfo, updates: ReturnType<typeof import('./services/updates.js').createUpdates>, updatesEnabled: boolean }} [deps.server]
 *   Server settings and the update check; `index.js` passes them.
 * @param {import('./auth/rateLimit.js').Limits} [deps.limits] Rate limits; the defaults when
 *   not given (`auth/rateLimit.js`).
 * @param {import('./services/photos.js').PhotoFiles} [deps.photoFiles] Where photos are kept
 *   (phase-13); `index.js` passes the data folder's. Without it the photo routes aren't mounted.
 * @param {boolean} [deps.publicDemo] A public demo on the internet (`config.publicDemo`): password
 *   sign-in, setup, photo uploads and the demo controls are refused (`api/publicDemo.js`).
 * @param {boolean} [deps.trustProxy] Behind a reverse proxy on this computer (`config.trustProxy`):
 *   `req.ip` is the visitor's address from X-Forwarded-For.
 * @param {ReturnType<typeof import('./services/activity.js').createActivityLog>} [deps.activity]
 * @param {ReturnType<typeof import('./services/recording.js').createRecordingService>} [deps.recorder]
 *   Event-day recordings (phase-17 P17.3).
 *   The activity log (phase-17 P17.1); without it nothing is logged and the Activity page isn't
 *   mounted.
 * @param {(api: import('express').Router) => void} [deps.mountApi] Hook for later chunks and tests
 *   to add routes under `/api/v1`.
 * @returns {import('express').Express}
 */
export function createApp({
  log,
  version,
  clock = Date.now,
  getDbInfo = () => null,
  db,
  getLanUrls = () => [],
  getMdnsUrl = () => null,
  getPeers,
  handoff,
  webDist = DEFAULT_WEB_DIST,
  uploadsDir = testTempFolder('uploads'),
  photoFiles,
  hub = createHub({ clock }),
  timing = db ? createTimingService({ db, hub, clock }) : undefined,
  hardware,
  captureSessions,
  captureSender,
  capturesDir = testTempFolder('captures'),
  importsDir = testTempFolder('imports'),
  backups,
  usbBackup,
  standby,
  replicaSource,
  replicaHealth,
  takeOver,
  listenPort,
  demo = db && timing
    ? createDemoService({ db, timing, clock, uploadsDir, photoFiles })
    : undefined,
  demoTimer = db && timing && demo
    ? createDemoTimer({ db, timing, demoClubId: () => demo.status()?.clubId ?? null, log })
    : undefined,
  liveUrl = DEFAULT_LIVE_URL,
  sync = db ? createSync({ db, clock }) : undefined,
  liveClient: live = liveClient({ baseUrl: liveUrl, clock }),
  syncSender = sync
    ? createSyncSender({
        sync,
        client: live,
        clock,
        log,
        readPhotoFile: photoFiles ? (file) => readFile(photoFiles.resolve(file)) : undefined,
        removePhotoFiles: photoFiles ? (files) => photoFiles.remove(files) : undefined,
      })
    : undefined,
  liveEnabled = true,
  install = { id: randomUUID(), name: 'AXti.me RM' },
  liveLink = db && sync && syncSender
    ? createLiveLink({ db, sync, sender: syncSender, client: live, install, clock, log })
    : undefined,
  msrUrl = DEFAULT_MSR_URL,
  msrEnabled = false,
  msr = db
    ? createMsrIntegration({
        db,
        client: msrClient({ baseUrl: msrUrl }),
        box: secretBox(randomBytes(32)),
        clock,
      })
    : undefined,
  server,
  limits = limitsOf(),
  mountApi,
  connectInfo,
  publicDemo = false,
  trustProxy = false,
  activity,
  recorder,
}) {
  const startedAt = clock();
  const app = express();
  app.disable('x-powered-by');
  // Only a proxy on this computer is believed (Caddy in front of a public demo).
  app.set('trust proxy', trustProxy ? 'loopback' : false);

  app.use(securityHeaders(getPeers));
  app.use(compression());
  app.use((req, res, next) => {
    const start = performance.now();
    res.on('finish', () => {
      const ms = Math.round(performance.now() - start);
      log.debug(`${req.method} ${logPath(req)} ${res.statusCode} ${ms}ms`);
    });
    next();
  });

  const api = express.Router();
  // Health, LAN addresses and connect are cheap reads, answered before any limit (monitoring and
  // the restore wait use health). Bodies are parsed only after the rate limit below, so requests
  // over the limit cost no parsing, and bad bodies count against it too.
  api.use(healthRouter({ version, clock, startedAt, getDbInfo }));
  api.use(lanRouter({ getLanUrls, getMdnsUrl, getPeers }));
  const connect =
    connectInfo ??
    (db ? createConnectInfo({ db, version, sync, liveEnabled, publicDemo, hardware }) : null);
  if (connect)
    api.use(connectRouter({ connectInfo: connect, peerOrigins: () => peerOrigins(getPeers) }));
  // While a restore swaps the database, everything else waits (health still answers). Requests
  // that change data are counted, so a restore waits for those already running instead of
  // letting them write into the restored database.
  api.use((req, res, next) => {
    if (!backups) return next();
    if (backups.restoring) {
      throw new HttpError('conflict', 'A backup is being restored. Try again in a moment.', {
        status: 503,
      });
    }
    if (req.method === 'GET' || req.method === 'HEAD' || RESTORE_ROUTE.test(req.path)) {
      return next();
    }
    res.once('close', backups.holdRequest());
    next();
  });
  // A backup computer's data changes only by the copy stream (P12.7): every other write is
  // refused here, before it costs anything, with a message the screens can show. Pairing
  // requests from the main computer and unpairing this one still go through.
  api.use((req, _res, next) => {
    if (!db?.readOnly || req.method === 'GET' || req.method === 'HEAD') return next();
    if (STANDBY_ALLOWED.test(req.path)) return next();
    if (db.readOnly === 'handover') {
      throw new HttpError('conflict', HANDOVER_REFUSAL, { status: 503, reason: 'handover' });
    }
    throw new HttpError('conflict', STANDBY_REFUSAL, { status: 503, reason: 'standby' });
  });
  // The copy stream answers the paired computer's signed requests before sessions, the activity
  // log and the rate limit: one request every 2 s from one address, all day.
  if (standby && replicaSource) {
    api.use(
      replicaStreamRouter({
        standby,
        source: replicaSource,
        photoFiles,
        fileLimit: replicaFileRateLimit(limits),
      }),
    );
  }
  if (db) {
    api.use(loadSession(db));
    // Who did what, from which app (phase-17 P17.1): before the rate limit, so a 429 is logged.
    if (activity) {
      const events = eventsRepo(db);
      const resolveAuth = authResolver(db);
      api.use(
        captureActivity({
          activity,
          clubOfEvent: (id) => events.getById(id)?.clubId ?? null,
          resolveAuth: (cookie) => resolveAuth(cookie, { touch: false }),
          clock,
        }),
      );
    }
    // After the session is known: volunteers are counted per session, others per address.
    api.use(apiRateLimit(limits));
  }
  api.use(express.json({ limit: '1mb' }));
  api.use(requireJsonWrites);
  // Event-day recordings (phase-17 P17.3): every write, once the session and body are known.
  if (db && recorder) {
    const recordings = recordingsRepo(db);
    api.use(recordInputs({ recorder, scopeOf: (kind, id) => recordings.scopeOf(kind, id), clock }));
  }
  if (publicDemo) api.use(publicDemoGuard());
  if (db) {
    // One budget for both kinds of login, so switching between them doesn't double it.
    const loginLimit = loginRateLimit(limits);
    api.use(setupRouter({ db, getLanUrls, backups, usb: usbBackup }));
    api.use(authRouter({ db, throttle: createLoginThrottle({ clock }), loginLimit, log }));
    api.use(clubsRouter({ db }));
    api.use(usersRouter({ db }));
    api.use(seasonsRouter({ db, timing }));
    api.use(standingsRouter({ db }));
    api.use(statsRouter({ db }));
    api.use(membersRouter({ db }));
    api.use(eventsRouter({ db, hub, uploadsDir, timing, photoFiles }));
    api.use(multiDayRouter({ db, timing, photoFiles }));
    api.use(exportsRouter({ db, clock }));
    api.use(participantsRouter({ db, hub, timing, photoFiles }));
    if (photoFiles) api.use(photosRouter({ db, hub, files: photoFiles, loginLimit }));
    api.use(announcementsRouter({ db, hub }));
    api.use(classRunGroupsRouter({ db, hub, timing }));
    api.use(
      workersRouter({
        db,
        hub,
        throttle: createLoginThrottle({ clock }),
        loginLimit,
        log,
        getLanUrls,
      }),
    );
    if (timing) api.use(timingRouter({ db, timing }));
    if (hardware) {
      api.use(
        hardwareRouter({
          db,
          hardware,
          capturesDir,
          installId: install.id,
          portBusy: () => captureSessions?.active ?? false,
        }),
      );
    }
    if (captureSessions) {
      api.use(
        timerTestRouter({
          db,
          sessions: captureSessions,
          sender: captureSender,
          listPorts: hardware ? () => hardware.listPorts() : listSerialPorts,
          capturesDir,
          trustProxy,
        }),
      );
    }
    if (recorder) {
      api.use(
        recordingsRouter({
          db,
          recorder,
          sender: captureSender,
          machineSettings: machineSettingsRepo(db, install.id),
        }),
      );
    }
    if (backups) api.use(backupsRouter({ db, backups }));
    if (activity) api.use(activityRouter({ activity }));
    else api.use(activityUnavailable());
    if (server) api.use(serverRouter({ db, version, build: BUILD, clock, photoFiles, ...server }));
    if (usbBackup) api.use(usbBackupRouter({ db, usb: usbBackup, backups }));
    if (handoff) api.use(handoffRouter({ db, handoff }));
    if (standby) {
      api.use(
        standbyRouter({
          db,
          standby,
          defaultPort: listenPort,
          health: replicaHealth,
          unpairedByMain: () =>
            Boolean(/** @type {{ unpaired?: boolean } | null} */ (replicaHealth?.())?.unpaired),
          takeOver,
        }),
      );
    }
    if (sync && syncSender) {
      api.use(
        syncRouter({
          db,
          sync,
          sender: syncSender,
          client: live,
          liveUrl,
          link: liveLink,
          install,
          enabled: liveEnabled,
          demoClubId: () => demo?.status()?.clubId ?? null,
        }),
      );
    }
    if (msr) api.use(msrRouter({ db, msr, enabled: msrEnabled }));
    if (backups && sync) {
      const cloud = createCloudBackups({
        db,
        backups,
        sync,
        client: live,
        demoClubId: () => demo?.status()?.clubId ?? null,
      });
      const photoFetch = photoFiles
        ? createPhotoFetch({ db, files: photoFiles, sync, client: live, log })
        : undefined;
      api.use(cloudBackupsRouter({ db, cloud, photoFetch, enabled: liveEnabled }));
    }
    if (timing) api.use(rmImportRouter({ db, timing, importsDir, backups, clock }));
    if (demo && demoTimer) {
      api.use(
        demoRouter({
          demo,
          demoTimer,
          clock,
          hold: backups ? () => backups.holdRequest() : undefined,
          publicDemo,
        }),
      );
    }
  }
  mountApi?.(api);
  app.use('/api/v1', api);

  // Anything else under /api is an unknown endpoint, never the SPA.
  app.use('/api', (_req, _res, next) => {
    next(new HttpError('not_found', 'No such API endpoint'));
  });

  mountWebApp(app, webDist);

  app.use(
    /**
     * @param {unknown} err
     * @param {import('express').Request} req
     * @param {import('express').Response} res
     * @param {import('express').NextFunction} next
     */
    (err, req, res, next) => {
      const { status, body } = toErrorResponse(err);
      if (status >= 500) {
        log.error(`${req.method} ${logPath(req)} failed`, { err });
      }
      if (res.headersSent) {
        // Part of the body is already out. Express's default handler then destroys the socket,
        // so the client sees a broken response instead of a truncated one that looks complete.
        next(err);
        return;
      }
      res.status(status).json(body);
    },
  );

  return app;
}

/**
 * Serve the built SPA: hashed files under /assets are cached for a year, everything else is
 * revalidated, and unknown GET paths fall back to index.html so Vue Router can handle them.
 *
 * @param {import('express').Express} app
 * @param {string} webDist
 */
function mountWebApp(app, webDist) {
  const indexHtml = path.join(webDist, 'index.html');
  app.use(
    express.static(webDist, {
      index: false,
      setHeaders(res, filePath) {
        const relative = path.relative(webDist, filePath).split(path.sep).join('/');
        res.setHeader(
          'Cache-Control',
          relative.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (!existsSync(indexHtml)) {
      res
        .status(503)
        .type('text/plain')
        .send('The web app is not built. Run "npm run build", or use "npm run dev".\n');
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });
}

/**
 * @param {() => { url: string }[]} [getPeers]
 * @returns {import('express').RequestHandler}
 */
function securityHeaders(getPeers) {
  return (
    /** @type {import('express').Request} */ _req,
    /** @type {import('express').Response} */ res,
    /** @type {import('express').NextFunction} */ next,
  ) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', contentSecurityPolicy(peerOrigins(getPeers)));
    next();
  };
}

/**
 * Map any thrown value to a status and the API error body.
 * @param {any} err
 * @returns {{ status: number, body: ReturnType<typeof errorBody> }}
 */
export function toErrorResponse(err) {
  if (err instanceof HttpError) {
    return { status: err.status, body: errorBody(err.code, err.message, err.fields, err.reason) };
  }
  // A write that got past the backup computer's guard (a route that writes on a GET).
  if (err instanceof ReadOnlyDatabaseError) {
    return { status: 503, body: errorBody('conflict', STANDBY_REFUSAL, undefined, 'standby') };
  }
  // Errors raised by express.json() carry a `type`.
  if (err?.type === 'entity.parse.failed') {
    return { status: 400, body: errorBody('validation', 'Request body is not valid JSON') };
  }
  if (err?.type === 'entity.too.large') {
    return { status: 413, body: errorBody('validation', 'Request body is too large') };
  }
  if (typeof err?.status === 'number' && err.status >= 400 && err.status < 500) {
    return { status: err.status, body: errorBody('validation', 'Bad request') };
  }
  return { status: 500, body: errorBody('internal', 'Something went wrong on the server') };
}

/**
 * The request path for logs, without its query string: searches put names and emails there, and
 * logs must not hold personal data (AGENTS.md §10).
 * @param {import('express').Request} req
 * @returns {string}
 */
export function logPath(req) {
  const [path, query] = req.originalUrl.split('?', 2);
  return query === undefined ? path : `${path}?…`;
}
