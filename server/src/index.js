// SPDX-License-Identifier: AGPL-3.0-only
import { once } from 'node:events';
import { existsSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { limitsOf } from './auth/rateLimit.js';
import { sessionStore } from './auth/sessions.js';
import { ConfigError, loadConfig } from './config.js';
import { defaultDataDir } from './dataDir.js';
import { ACTIVITY_DB_FILE_NAME, openActivityDatabase } from './db/activity.js';
import { replaceDatabase } from './db/backup.js';
import { changeLogOf, logCapFor, logLimitsFor } from './db/changeLog.js';
import { schemaVersion as currentSchema, listMigrations, MigrationError } from './db/migrate.js';
import { followAsCopy, migrateCopyAware, promoteInPlace, stopFollowing } from './db/replicaCopy.js';
import { clubsRepo } from './db/repos/clubs.js';
import { eventsRepo } from './db/repos/events.js';
import { replicaCopyRepo } from './db/repos/replicaCopy.js';
import { replicaLogRepo } from './db/repos/replicaLog.js';
import { machineSettingsRepo, settingsRepo } from './db/repos/settings.js';
import { usersRepo } from './db/repos/users.js';
import { DB_FILE_NAME, openDatabase } from './db/sqlite.js';
import {
  createHardwareManager,
  DEFAULT_SETTINGS as HARDWARE_DEFAULTS,
  SETTINGS_KEY as HARDWARE_KEY,
} from './hardware/manager.js';
import { createRecorder } from './hardware/recorder.js';
import { createCaptureSessions } from './hardware/session.js';
import { loadInstall } from './install.js';
import { msrClient } from './integrations/msr/client.js';
import { createMsrIntegration } from './integrations/msr/index.js';
import { loadSecretKey, secretBox } from './integrations/secretBox.js';
import { lanUrls } from './lan.js';
import { createLogger } from './log.js';
import { browseServices, serviceInstanceName, standbyMdnsName, startMdns } from './mdns.js';
import { GITHUB_REPO } from './project.js';
import { createHub } from './realtime/hub.js';
import { attachRealtime, connectStatusWatcher } from './realtime/index.js';
import { createActivityLog } from './services/activity.js';
import { BACKUP_EXT, createBackupService } from './services/backup.js';
import { createCaptureSender } from './services/captureSend.js';
import { createConnectInfo } from './services/connectInfo.js';
import { createCopiedPush } from './services/copiedPush.js';
import { createDemoService } from './services/demo.js';
import { createDemoTimer } from './services/demoTimer.js';
import { createHandoff } from './services/handoff.js';
import { createLiveLink } from './services/liveLink.js';
import { createPhotoCopier } from './services/photoCopy.js';
import { clearStalePhotos, createPhotoFiles } from './services/photos.js';
import { createPublicDemo } from './services/publicDemo.js';

import { createRecordingService } from './services/recording.js';
import { createReplicaFollower, createReplicaSource, emptyDatabase } from './services/replica.js';
import { createStandbyService, StandbyError } from './services/standby.js';
import { createStandingsSender } from './services/standingsSender.js';
import { createSync } from './services/sync.js';
import { createSyncSender, liveClient } from './services/syncSender.js';
import {
  changesAfter,
  HAND_OVER_WAIT_MS,
  TERM_CHECK_MS,
  takeOverOffer,
} from './services/takeover.js';
import { noteTimerGap } from './services/timerGap.js';
import { createTimingService } from './services/timing.js';
import { createUpdates, describeInstall } from './services/updates.js';
import { createUsbBackupService } from './services/usbBackup.js';
import { installTag } from './standby/crypto.js';
import { listDrives } from './usb/drives.js';
import { BUILD, VERSION } from './version.js';

/** Names the `before-replace` backup whose photos still need moving aside (P12.9c). */
const PHOTOS_ASIDE_FILE = 'photos-aside.txt';

/**
 * @typedef {object} RunningServer
 * @property {import('./config.js').Config} config
 * @property {import('./log.js').Logger} log
 * @property {import('./db/sqlite.js').Db} db
 * @property {ReturnType<typeof createTimingService>} timing The one timing service (P4B.2).
 * @property {ReturnType<typeof createHardwareManager>} hardware Timing hardware (P5.4).
 * @property {import('express').Express} app The Express app (tests list its routes).
 * @property {http.Server} server
 * @property {import('socket.io').Server} io
 * @property {number} port The port actually bound (useful when the config asks for 0).
 * @property {string | null} mdnsUrl `http://<mdnsName>.local:<port>` when it is answered (P8.4).
 * @property {ReturnType<typeof createBackupService>} backups
 * @property {ReturnType<typeof createSyncSender>} syncSender Live sync (phase 10).
 * @property {ReturnType<typeof createLiveLink>} liveLink Linking clubs to live.axti.me (P10.7a).
 * @property {import('./services/photos.js').PhotoFiles} photoFiles Photo files (phase-13).
 * @property {ReturnType<typeof createPhotoCopier>} photoCopier Photo files to the backup
 *   computer (phase 12, P12.9c).
 * @property {ReturnType<typeof createRecordingService>} recorder Event-day recordings (P17.3).
 * @property {ReturnType<typeof createActivityLog> | null} activity The activity log (P17.1); null
 *   when activity.db could not be opened.
 * @property {() => Promise<void>} stop Graceful shutdown.
 */

/**
 * Boot the server: config → logger → db + migrations → Express app → HTTP server → socket.io
 * → listen.
 *
 * @param {object} [options]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {string} [options.cwd]
 * @param {{ write: (line: string) => unknown } | null} [options.stdout]
 * @param {boolean} [options.mdns] Answer for `<mdnsName>.local` (P8.4). Off by default so tests
 *   don't all answer on the network; `main` turns it on.
 * @param {string} [options.capturesDir] Where recordings go, instead of the data folder's
 *   `captures` (`axtime timer-test --out`).
 * @param {(path: string, options?: { baudRate?: number }) => Promise<import('./hardware/ports.js').PortLike>} [options.openPort]
 *   Opens serial ports for the timer test; tests pass a fake.
 * @param {typeof import('./hardware/ports.js').listPorts} [options.listPorts]
 *   Lists serial ports; with a fake `openPort`, lists the fake (the backup demo video).
 * @param {{ liveUrl: string, enabled: boolean }} [options.captureSend] Where Send to AXti.me goes
 *   instead of this config's live.axti.me (`axtime timer-test` passes the real install's).
 * @returns {Promise<RunningServer>}
 */
export async function startServer({
  env = process.env,
  cwd = process.cwd(),
  stdout,
  mdns = false,
  capturesDir: capturesOverride,
  openPort,
  listPorts,
  captureSend,
} = {}) {
  const config = loadConfig({ env, cwd });
  const log = createLogger({
    level: config.logLevel,
    file: path.join(config.dataDir, 'logs', 'axtime.log'),
    stdout,
  });
  log.info(`AXti.me RM ${VERSION} starting on Node ${process.version}`, {
    dataDir: config.dataDir,
    ...(BUILD ? { commit: BUILD.commit, target: BUILD.target } : {}),
  });

  const dbPath = path.join(config.dataDir, DB_FILE_NAME);
  /** @type {import('./db/sqlite.js').Db | undefined} */
  let db;
  let schemaVersion;
  try {
    db = openDatabase(dbPath);
    // A backup before every upgrade of an existing database (P8.5), so a failed or unwanted
    // upgrade can be undone by restoring it with the older version.
    const current = currentSchema(db);
    const known = listMigrations().at(-1)?.version ?? 0;
    if (current > 0 && current < known) {
      createBackupService({ db, dataDir: config.dataDir, version: VERSION, log }).create(
        'before-upgrade',
      );
    }
    // A backup computer's database is a copy: migrations run with its triggers back in (P12.7).
    ({ version: schemaVersion } = migrateCopyAware(db, { log }));
  } catch (err) {
    log.error(`Cannot open the database ${dbPath}`, { err });
    db?.close();
    log.close();
    throw err;
  }
  const openDb = db;

  // The activity log (phase-17 P17.1) has its own file. RM runs without it if it can't be opened.
  /** @type {import('./db/sqlite.js').Db | null} */
  let activityDb = null;
  try {
    activityDb = openActivityDatabase(path.join(config.dataDir, ACTIVITY_DB_FILE_NAME));
  } catch (err) {
    log.warn('Cannot open the activity log; RM runs without it', { err });
  }
  const activity = activityDb ? createActivityLog({ db: activityDb, log }) : null;
  activity?.start();

  // Expired sessions are only removed on use; sweep the rest hourly, with the old change log.
  const sessions = sessionStore(openDb);
  const photoFiles = createPhotoFiles({ dataDir: config.dataDir });
  /** @type {ReturnType<typeof createUsbBackupService> | null} */
  let usbBackup = null;
  /** @type {ReturnType<typeof createReplicaSource> | null} */
  let replicaSource = null;
  // A backup computer (phase 12, P12.6): pairing, kept in node.json in the data folder. Made
  // first, because a backup computer starts differently (P12.7).
  const install = loadInstall(config.dataDir);
  /** @type {import('node:net').AddressInfo | null} */
  let listening = null;
  /** Answers for axtime.local; started once the server listens. */
  /** @type {import('./mdns.js').MdnsResponder | null} */
  let responder = null;
  const standby = createStandbyService({
    dataDir: config.dataDir,
    install,
    version: VERSION,
    log,
    browse: () => browseServices({ log }),
    // "Make this the backup computer" on a computer with data (P12.9c): kept before the copy.
    beforeReplace: () => {
      const kept = backups.create('before-replace');
      // Backups hold no photos (phase 13): this computer's own are moved aside under the backup's
      // name once it is the backup computer and takes no more uploads, before the copier makes
      // the folder match the main computer's (`movePhotosAside`). Noted in a file, so a restart
      // in between still moves them; a pairing that fails leaves them where they are.
      const stamp = path.basename(kept.name, BACKUP_EXT);
      writeFileSync(path.join(config.dataDir, PHOTOS_ASIDE_FILE), `${stamp}\n`);
      return stamp;
    },
    secretKey: () => loadSecretKey(config.dataDir),
    ownPort: () => listening?.port ?? config.port,
    // Only an install with no accounts may become a backup computer (its data is replaced).
    canStandby: () => usersRepo(openDb).count() === 0,
    describe: () => {
      const live = eventsRepo(openDb).getLive();
      return {
        clubs: clubsRepo(openDb)
          .list()
          .map((c) => c.name),
        liveEvent: live ? live.name : null,
      };
    },
    onRoleChange: (role, previous) => {
      // The name and Bonjour record follow at once (P12.9): only the main computer answers
      // axtime.local, so phones that use the name reach whichever computer is in charge.
      advertise();
      roleChanges = roleChanges
        .then(() => roleChanged(role, previous))
        .catch((err) => log.error('Could not switch this computer’s backup role', { err }));
    },
  });
  /** Role changes, one at a time. */
  let roleChanges = Promise.resolve();
  const startsAsBackup = standby.node().role === 'standby';
  // The data changes only by the copy stream from now on; nothing else may write.
  if (startsAsBackup) followAsCopy(openDb);
  // Still a copy on a computer that is no longer a backup computer: RM stopped half way through
  // unpairing it. Finish that before anything else uses the database.
  // Saved as the main computer with its data still a copy: RM stopped half way through taking
  // over (P12.8). Finish that, rather than empty it below.
  if (standby.node().role === 'primary' && replicaCopyRepo(openDb).isCopy()) {
    promoteInPlace(openDb, { term: standby.node().term });
    log.info('Finished taking over: this computer is the main computer');
  }
  if (!startsAsBackup && replicaCopyRepo(openDb).isCopy()) {
    followAsCopy(openDb);
    try {
      createBackupService({ db: openDb, dataDir: config.dataDir, version: VERSION, log }).create(
        'before-unpair',
      );
    } catch (err) {
      log.error('Could not keep the old backup computer copy as a backup', { err });
    }
    await emptyDatabase({ db: openDb, dataDir: config.dataDir });
    stopFollowing(openDb);
    log.info('Finished unpairing this computer: it is an empty install again');
  }
  /** Free bytes on the data folder's disk, or null when it can't be read. */
  const freeDisk = () => {
    try {
      const fs = statfsSync(config.dataDir);
      return fs.bavail * fs.bsize;
    } catch {
      return null;
    }
  };
  const purge = setInterval(
    () => {
      // A backup computer changes nothing of its own (P12.7); the main computer purges.
      if (openDb.readOnly) return;
      const removed = sessions.purgeExpired();
      if (removed > 0) log.debug(`Removed ${removed} expired sessions`);
      // The change log (phase 12) keeps a day, and what the USB drive still needs for a week;
      // only an hour when there is no USB drive or backup computer to copy it.
      const usbKeep = usbBackup?.keepFromSeq() ?? Number.POSITIVE_INFINITY;
      const copies = Number.isFinite(usbKeep) || standby.node().role !== 'single';
      const pruned =
        changeLogOf(openDb)?.prune({
          keepFromSeq: Math.min(usbKeep, replicaSource?.keepFromSeq() ?? Number.POSITIVE_INFINITY),
          limits: {
            ...logLimitsFor({ copies }),
            maxBytes: logCapFor({
              // A container's memory limit, where there is one, not the host's.
              totalMemBytes: Math.min(os.totalmem(), process.constrainedMemory() || Infinity),
              freeDiskBytes: freeDisk(),
              copies,
            }),
          },
        }) ?? 0;
      if (pruned > 0) log.debug(`Removed ${pruned} old change log entries`);
      // Rejected photos go after a week, uploads that never finished after a day (phase 13).
      try {
        const cleared = clearStalePhotos({ db: openDb, files: photoFiles });
        if (cleared > 0) log.debug(`Removed ${cleared} rejected or unfinished photos`);
      } catch (err) {
        log.warn(`Could not clear old photos: ${err instanceof Error ? err.message : err}`);
      }
    },
    60 * 60 * 1000,
  );
  purge.unref();

  const hub = createHub();
  // One timing service per process: it keeps the cars on course in memory (rebuilt from the
  // database on first use), so the API and the streams must share it.
  const timing = createTimingService({ db: openDb, hub });
  // Combined results of multi-day events (migration 015) are filled in for days stored before.
  // (A backup computer's copy has them from the main computer.)
  const recombined = startsAsBackup ? 0 : timing.recombineAll();
  if (recombined > 0) log.info(`Combined results updated for ${recombined} multi-day entries`);
  const demo = createDemoService({
    db: openDb,
    timing,
    uploadsDir: path.join(config.dataDir, 'uploads'),
    photoFiles,
    // A public demo has no owner: the demo club is its only club.
    requireSetup: !config.publicDemo,
  });
  const demoTimer = createDemoTimer({
    db: openDb,
    timing,
    demoClubId: () => demo.status()?.clubId ?? null,
    log,
  });
  // A public demo keeps its demo club fresh and running by itself (docs/public-demo.md).
  const publicDemo = config.publicDemo
    ? createPublicDemo({ db: openDb, demo, demoTimer, log })
    : null;
  const capturesDir = capturesOverride ?? path.join(config.dataDir, 'captures');
  // Live results sync (phase 10): sends only for clubs with a key and events someone published.
  const sync = createSync({ db: openDb });
  const live = liveClient({ baseUrl: config.liveUrl, installId: install.id });
  // "Check for updates" (Server settings): asks GitHub only when an admin presses the button.
  const machine = describeInstall({
    platform: process.platform,
    arch: process.arch,
    packaged: BUILD !== null,
    execPath: process.execPath,
    argv: process.argv,
    home: os.homedir(),
    env: process.env,
  });
  const usualDataDir = defaultDataDir({
    platform: process.platform,
    env: process.env,
    home: os.homedir(),
    cwd,
    packaged: machine.packaged,
    service: machine.service,
  });
  const updates = createUpdates({
    apiUrl: config.updatesUrl,
    repo: GITHUB_REPO,
    dataDir: config.dataDir,
    version: VERSION,
    install: machine,
    log,
    customDataDir: path.resolve(usualDataDir) === config.dataDir ? null : config.dataDir,
  });
  // The USB live backup (phase 12, P12.3): off until the owner chooses a drive.
  const usb = createUsbBackupService({
    db: openDb,
    dataDir: config.dataDir,
    install,
    log,
    // AXTIME_USB_ROOTS adds folders whose subfolders count as drives (tests, e2e, smoke test).
    listDrives: () => listDrives({ env }),
  });
  usbBackup = usb;
  const syncSender = createSyncSender({
    sync,
    client: live,
    log,
    // Photo files to live.axti.me (phase-13 P13.7).
    readPhotoFile: (file) => readFile(photoFiles.resolve(file)),
    // Originals live's photo backups hold go, with "Keep originals until they are on live".
    removePhotoFiles: (files) => photoFiles.remove(files),
  });
  // Season standings for live.axti.me (live L14): each season with a published event.
  const standingsSender = createStandingsSender({ db: openDb, sync, client: live, log });
  // Linking a club to live.axti.me (P10.7a): polls only while a pairing or code is under way.
  const liveLink = createLiveLink({
    db: openDb,
    sync,
    sender: syncSender,
    client: live,
    install,
    log,
  });
  // MotorsportReg (phase 11): only used once a club turns it on.
  const msr = createMsrIntegration({
    db: openDb,
    client: msrClient({ baseUrl: config.msrUrl }),
    // The key is read (or made) on first use, so a problem with it never stops RM starting.
    box: secretBox(() => loadSecretKey(config.dataDir)),
  });
  /** @type {import('socket.io').Server | undefined} */
  let realtime;
  /** Tells devices when the live event, its live sync or the timer changes (iOS plan A2). */
  /** @type {{ check: () => boolean } | undefined} */
  let statusWatcher;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timerCheck = null;
  const checkStatus = () => {
    try {
      statusWatcher?.check();
    } catch (err) {
      log.warn('Could not check the live event status', { err });
    }
  };
  const backups = createBackupService({
    db: openDb,
    dataDir: config.dataDir,
    version: VERSION,
    log,
    settings: machineSettingsRepo(openDb, install.id),
    dailyOverride: config.dailyBackups,
    // The timer must not feed the database while it is swapped.
    beforeSwap: async () => {
      demoTimer.stop();
      // A send under way would ack changes into the database being swapped.
      await syncSender.pause();
      await standingsSender.pause();
      await liveLink.pause();
      // The USB writer reads the database file; it starts again on what is there after.
      await usb.pause();
      // A recording's start no longer matches a swapped database, so it ends here (P17.3).
      await recorder.pause();
      return hardware.stop();
    },
    afterSwap: async (swapped) => {
      if (swapped) {
        // The restored data replaces what the timing service, the timer and every open screen
        // hold. Drop the first two; for screens, move every stream's seq on and close the
        // connections (not a server disconnect, which clients don't recover from): they
        // reconnect by themselves and get fresh snapshots.
        timing.forgetAll();
        timing.recombineAll();
        // Change ids in the restored outbox may be lower than ones already sent.
        sync.afterRestore();
        hardware.forgetTimer();
        hub.invalidate();
        for (const socket of realtime?.sockets.sockets.values() ?? []) socket.conn.close();
      }
      // Done or rolled back, sending goes on.
      syncSender.resume();
      standingsSender.resume();
      liveLink.resume();
      usb.resume();
      recorder.resume();
      // Reads the (restored) hardware settings again.
      await hardware.start();
    },
  });
  // A backup killed halfway (the server ran out of memory, the power went) leaves its working
  // copy behind; clear those now rather than at the next backup.
  try {
    backups.clearLeftovers();
  } catch (err) {
    log.warn('Could not clear leftover backup folders', { err });
  }
  // The daily backup: checked a minute after start and then every hour (P8.5).
  const daily = () => {
    // Also hourly: folders under an hour old at start are kept, and a public demo makes none.
    try {
      backups.clearLeftovers();
    } catch (err) {
      log.warn('Could not clear leftover backup folders', { err });
    }
    // A backup computer's copy is the main computer's data; the main computer keeps those.
    if (openDb.readOnly) return;
    if (usersRepo(openDb).count() > 0) backups.dailyIfDue();
  };
  const firstDaily = setTimeout(daily, 60 * 1000);
  const hourly = setInterval(daily, 60 * 60 * 1000);
  firstDaily.unref();
  hourly.unref();
  const events = eventsRepo(openDb);
  const machineSettings = machineSettingsRepo(openDb, install.id);
  // Timer settings saved before phase 12 become this computer's own (P12.1).
  if (!startsAsBackup) machineSettings.adoptShared();
  // Event-day recordings (phase-17 P17.3), on by default; keep limits per computer.
  const recorder = createRecordingService({
    db: openDb,
    dataDir: config.dataDir,
    version: VERSION,
    timing,
    log,
    limits: /** @type {Partial<{ keep: number, maxBytes: number }>} */ (
      machineSettings.get('recordings', {}) ?? {}
    ),
  });
  await recorder.start();
  const hardware = createHardwareManager({
    timing,
    getLiveEvent: () => events.getLive(),
    settings: machineSettings,
    log,
    tap: (info, chunk, handle) => recorder.timerBytes(info, chunk, handle),
    ...(openPort ? { openPort } : {}),
    ...(listPorts ? { listPorts } : {}),
    createRecorder: ({ device, splits, baud }) =>
      createRecorder({ dir: capturesDir, device, splits, baud }),
    // The header's timer icon hears a change at once instead of at the next status check
    // (gathered, since a fast replay changes the status many times a second).
    onStatus: () => {
      if (timerCheck) return;
      timerCheck = setTimeout(() => {
        timerCheck = null;
        checkStatus();
      }, 250);
      timerCheck.unref();
    },
  });
  // The timer test's live view and guided test (P5.9) borrow the timer's port when they need it.
  const captureSessions = createCaptureSessions({
    dir: capturesDir,
    version: VERSION,
    hardware,
    log,
    ...(openPort ? { openPort } : {}),
  });
  // Recordings zipped, or sent to live.axti.me when someone presses Send (P5.9, part 3).
  const captureSender = createCaptureSender({
    dir: capturesDir,
    liveUrl: captureSend?.liveUrl ?? config.liveUrl,
    enabled: captureSend?.enabled ?? config.liveEnabled,
    version: VERSION,
  });
  // Only when listening on every address: otherwise axtime.local would point phones at a server
  // that isn't listening for them.
  const allInterfaces = config.host === '0.0.0.0' || config.host === '::';
  const mdnsWanted = mdns && allInterfaces && config.mdnsName !== '';
  // Published only while something answers for the name, so pages and the log never offer a
  // name that doesn't work.
  const currentMdnsUrl = () =>
    responder?.active() ? `http://${responder.host()}:${address.port}` : null;
  /**
   * This computer's part in a pair and its partner, for `/connect`, `system:hello` and `/lan`
   * (P12.9). The partner's role is as this computer last knew it: a device asks the partner
   * itself before it moves.
   * @returns {import('./services/connectInfo.js').PairInfo}
   */
  const pairInfo = () => {
    const node = standby.node();
    /** @type {Record<string, 'primary' | 'standby'>} */
    const other = { primary: 'standby', standby: 'primary' };
    return {
      role: node.role,
      term: node.term ?? 0,
      peers:
        node.peer && other[node.role]
          ? [{ name: node.peer.name, url: node.peer.address, role: other[node.role] }]
          : [],
    };
  };
  /** Only the main computer (or a single one) answers the shared name (P12.9). */
  const mdnsNameNow = () =>
    standby.node().role === 'standby' ? standbyMdnsName(config.mdnsName) : config.mdnsName;
  /**
   * Also advertised as a Bonjour service, so the AXti.me app finds RM on the Wi-Fi (iOS plan A2).
   * `iid` lets a backup computer find its partner again after an address change (P12.6); `role`
   * lets an app label or hide a backup computer (P12.9). Paired computers keep the records short
   * (120 s), so a dead main computer drops out of app lists quickly.
   * @returns {import('./mdns.js').MdnsService}
   */
  const serviceNow = () => {
    const node = standby.node();
    return {
      instance: serviceInstanceName(os.hostname()),
      port: address.port,
      txt: [`v=${VERSION}`, 'api=/api/v1', `iid=${installTag(install.id)}`, `role=${node.role}`],
      ...(node.role === 'single' ? {} : { ttl: 120 }),
    };
  };
  function advertise() {
    responder?.update({ name: mdnsNameNow(), service: serviceNow() });
  }
  const connectInfo = createConnectInfo({
    db: openDb,
    pair: pairInfo,
    version: VERSION,
    sync,
    liveEnabled: config.liveEnabled,
    publicDemo: config.publicDemo,
    hardware,
  });
  const limits = limitsOf(config);
  // The copy stream (P12.7): the main computer answers its backup computer's requests, and a
  // backup computer follows its main computer.
  const source = createReplicaSource({ db: openDb, dataDir: config.dataDir });
  replicaSource = source;
  /** Every open screen gets fresh data: their connections close and they reconnect. */
  const refreshScreens = () => {
    timing.forgetAll();
    hub.invalidate();
    for (const socket of realtime?.sockets.sockets.values() ?? []) socket.conn.close();
  };
  const copiedPush = createCopiedPush({ db: openDb, timing, hub, refreshAll: refreshScreens, log });
  const follower = createReplicaFollower({
    db: openDb,
    dataDir: config.dataDir,
    knownSchema: listMigrations().at(-1)?.version ?? 0,
    post: (route, body) => standby.signedPost(route, body),
    pair: () => {
      const node = standby.node();
      return node.role === 'standby' && node.keys && node.peer
        ? { key: node.keys.enc, installId: node.peer.installId }
        : null;
    },
    swapIn: async (file) => {
      await replaceDatabase(openDb, file);
      copiedPush.reset();
      refreshScreens();
    },
    // The backup computer's screens follow each copied change (P12.7b).
    onApplied: (entries) => copiedPush.applied(entries),
    // The main computer stopped answering: it may have a new address (P12.9c).
    onUnreachable: () => void standby.findPartner(),
    heardMainClock: (time) => standby.heardMainClock(time),
    log,
  });
  // Photo files follow once the copy is in sync (P12.9c): they aren't in the change log.
  const photoCopier = createPhotoCopier({
    photoFiles,
    post: (route, body, options) => standby.signedPost(route, body, options),
    key: () => {
      const node = standby.node();
      return node.role === 'standby' ? (node.keys?.enc ?? null) : null;
    },
    inSync: () => follower.health().state === 'in-sync',
    log,
  });
  const replicaHealth = () => {
    const role = standby.node().role;
    if (role === 'primary') return { role, ...source.health() };
    if (role === 'standby') return { role, ...follower.health() };
    return null;
  };
  /** Starts again what a backup computer doesn't run (the timer, sending, the USB drive). */
  const startOwnWork = async () => {
    await hardware.start();
    usb.start();
    if (config.liveEnabled) {
      syncSender.start();
      standingsSender.start();
      liveLink.start();
    }
  };
  /**
   * Pairing or unpairing changed what this computer is. Becoming a backup computer: its own
   * work stops, its data is refused to everything but the copy stream, and it follows the main
   * computer. No longer one: its copy is kept as a backup, and it becomes an empty install
   * again (the club's data is on the main computer).
   * @param {'single' | 'primary' | 'standby'} role
   * @param {'single' | 'primary' | 'standby'} previous
   */
  /**
   * After "Make this the backup computer" (P12.9c): this computer's own photos move aside under the
   * `before-replace` backup's name, once writes (uploads included) are refused and before the
   * copier starts.
   */
  function movePhotosAside() {
    const marker = path.join(config.dataDir, PHOTOS_ASIDE_FILE);
    if (!existsSync(marker)) return;
    try {
      const stamp = readFileSync(marker, 'utf8').trim();
      if (/^[\w.-]+$/.test(stamp) && existsSync(photoFiles.root)) {
        renameSync(photoFiles.root, `${photoFiles.root}-${stamp}`);
      }
      rmSync(marker, { force: true });
    } catch (err) {
      log.error('Could not move this computer’s own photos aside', { err });
    }
  }

  async function roleChanged(role, previous) {
    if (role === 'standby') {
      // Writes are refused first, so nothing below can leave a backup computer writable.
      followAsCopy(openDb);
      demoTimer.stop();
      for (const quiet of [
        () => syncSender.stop(),
        () => standingsSender.stop(),
        () => liveLink.stop(),
        () => usb.stop(),
        () => recorder.pause(),
        () => hardware.stop(),
      ]) {
        await quiet().catch((err) =>
          log.warn('Could not stop a job on the backup computer', { err }),
        );
      }
      movePhotosAside();
      follower.start();
      photoCopier.start();
      log.info('This computer is now the backup computer: it copies the main computer');
      return;
    }
    if (previous === 'standby' && role === 'primary') {
      // Took over (P12.8): the copy becomes this computer's own data, and it does the main
      // computer's work from now on.
      await follower.stop();
      await photoCopier.stop();
      copiedPush.reset();
      // Already promoted by `becomeMain` (before the role was saved), unless that was cut short.
      if (replicaCopyRepo(openDb).isCopy()) promoteInPlace(openDb, { term: standby.node().term });
      // Change ids may differ from what live.axti.me last heard: a new epoch, events go whole.
      sync.afterRestore();
      refreshScreens();
      hardware.forgetTimer();
      recorder.resume();
      await startOwnWork();
      source.reset();
      log.info('This computer took over: it is now the main computer');
      return;
    }
    if (previous === 'standby') {
      await follower.stop();
      await photoCopier.stop();
      copiedPush.reset();
      await leaveCopy();
      refreshScreens();
      hardware.forgetTimer();
      recorder.resume();
      await startOwnWork();
      log.info('This computer is no longer a backup computer');
    }
    if (role !== 'primary') source.reset();
  }
  /** Waits for every role change asked for so far to finish. */
  const roleSettled = () => roleChanges;
  /**
   * Take over (P12.8): this backup computer becomes the main computer. The old main computer is
   * told at once if it still answers (take over anyway), and otherwise hears the higher term
   * when it next starts.
   * @param {'took-over' | 'handed-over'} [kind]
   */
  /**
   * @param {'took-over' | 'handed-over'} [kind]
   * @param {import('./api/standby.js').TakeOverTimer | null} [timer] The timer cable, moved here
   *   (null: none).
   */
  async function takeOver(kind = 'took-over', timer) {
    const term = await becomeMain(kind, timer);
    if (kind === 'took-over') {
      // The timer cable moved while nobody timed: the Time Keeper checks the cars that were on
      // course or next (P12.10). A planned hand-over happens at a break with the cars held.
      try {
        noteTimerGap(openDb, { reason: 'took-over', at: Date.now() });
      } catch (err) {
        log.warn('Could not note the cars on course for the Time Keeper', { err });
      }
    }
    // The old main computer hears at once, before this one's timer and senders start, so the
    // two are never both taking changes for long.
    if (kind === 'took-over') {
      standby.askTerm().catch(() => {
        // Off or unreachable: it learns when it starts again.
      });
    }
    await roleSettled();
    return { term };
  }
  /**
   * The first, quick part of a takeover: the copy becomes this computer's own data, then the new
   * role is saved. In that order, so a power cut in between leaves either a backup computer with
   * its copy or a main computer whose data needs nothing more (a copy saved as the main computer
   * is finished at the next start, never emptied).
   * @param {'took-over' | 'handed-over'} kind
   * @param {import('./api/standby.js').TakeOverTimer | null} [timer] Saved as this computer's
   *   timer settings before the role, so the timer starts with them; null turns its timer off
   *   (no timer cable).
   */
  async function becomeMain(kind, timer) {
    const node = standby.node();
    if (node.role !== 'standby') throw new Error('This computer is not the backup computer.');
    if (!replicaCopyRepo(openDb).getMeta()) {
      throw new Error('This computer has no copy of the main computer to take over with.');
    }
    await follower.stop();
    await photoCopier.stop();
    copiedPush.reset();
    const previousTimer = machineSettings.get(HARDWARE_KEY, null);
    /** @type {import('./db/repos/replicaCopy.js').CopyMeta} */
    let meta;
    try {
      // The timer settings are written in the promote's own transaction: if they can't be, the
      // database is still the copy and this computer follows again.
      meta = promoteInPlace(openDb, {
        term: node.term + 1,
        also: () => {
          if (timer === undefined) return;
          const current = /** @type {Partial<import('./hardware/manager.js').HardwareSettings>} */ (
            previousTimer ?? {}
          );
          machineSettings.set(
            HARDWARE_KEY,
            timer === null
              ? // No timer cable: times come from the Manual Timer, so no old port is opened.
                { ...HARDWARE_DEFAULTS, ...current, enabled: false }
              : {
                  ...HARDWARE_DEFAULTS,
                  ...current,
                  enabled: true,
                  port: timer.port,
                  interface: timer.interface,
                  baud: timer.baud,
                },
          );
        },
      });
    } catch (err) {
      // Still the backup computer: it follows again.
      followAsCopy(openDb);
      follower.start();
      photoCopier.start();
      throw err;
    }
    try {
      return standby.becomePrimary(kind, meta.seq);
    } catch (err) {
      // The role couldn't be saved (a full disk): still a backup computer on paper, so it must
      // take no changes, and its timer settings go back to what they were. Its data is kept; at
      // the next start it is the backup computer again.
      if (timer !== undefined) {
        try {
          machineSettings.set(HARDWARE_KEY, previousTimer ?? {});
        } catch {
          // Nothing more to do: the role says backup computer, which runs no timer.
        }
      }
      openDb.setReadOnly('standby');
      log.error('Could not save this computer as the main computer', { err });
      throw err;
    }
  }
  /**
   * The partner took over (its term is higher): stop being the main computer and become its
   * backup, keeping in a backup any changes made here that it never received.
   * @param {{ term: number, atSeq: number | null }} peer
   */
  async function rejoin(peer) {
    const node = standby.node();
    if (node.role !== 'primary' || !(peer.term > node.term)) return;
    // Nothing more may be written here while the backup is made.
    openDb.setReadOnly('standby');
    const extra = changesAfter(openDb, peer.atSeq);
    /** @type {string | null} */
    let kept = null;
    if (extra > 0) {
      try {
        kept = backups.create('before-rejoin').name;
      } catch (err) {
        // Rejoining would replace them with the new main computer's copy: stay read-only and
        // try again at the next term check, so they are never thrown away.
        log.error(
          `Could not keep the ${extra} changes the new main computer never received: this computer takes no changes until they are saved`,
          { err },
        );
        return;
      }
    }
    log.warn(
      `${node.peer?.name ?? 'The other computer'} took over: this computer is now its backup` +
        (extra > 0
          ? ` (${extra} changes it never received are kept in ${kept ?? 'no backup'})`
          : ''),
    );
    standby.rejoinAsBackup(peer.term, { extra, backup: kept });
    await roleSettled();
  }
  /** A whole copy is here (its marker table exists only once the copy stream made it). */
  function hasWholeCopy() {
    const copies = replicaCopyRepo(openDb);
    return copies.isCopy() && copies.getMeta() !== null;
  }
  /** A main computer asks its partner who is in charge; a higher term means it was replaced. */
  async function checkPeerTerm() {
    if (standby.node().role !== 'primary') return;
    try {
      const peer = await standby.askTerm();
      if (peer.role === 'primary' && peer.term > standby.node().term) await rejoin(peer);
    } catch (err) {
      // The partner is off or away: carry on as the main computer. It may only have a new
      // address: look for it (P12.9c).
      if (err instanceof StandbyError && err.reason === 'unreachable') void standby.findPartner();
    }
  }
  /**
   * The partner sent its term (signed): a main computer that hears a higher one from a main
   * computer stops at once.
   * @param {{ role: string, term: number, atSeq?: number | null }} peer
   */
  async function heardPeerTerm(peer) {
    const node = standby.node();
    if (node.role === 'primary' && peer.role === 'primary' && peer.term > node.term) {
      await rejoin({ term: peer.term, atSeq: peer.atSeq ?? null });
    }
  }
  /**
   * Hand over (P12.8, planned): stops taking changes, waits until the backup computer has every
   * one, and tells it to take over; this computer becomes its backup. Nothing is lost.
   */
  async function handOver() {
    const node = standby.node();
    if (node.role !== 'primary') throw new Error('This computer is not the main computer.');
    openDb.setReadOnly('handover');
    try {
      const last = replicaLogRepo(openDb).last()?.seq ?? 0;
      const deadline = Date.now() + HAND_OVER_WAIT_MS;
      while (source.health().seq < last) {
        if (Date.now() > deadline) {
          throw new Error(
            `${node.peer?.name ?? 'The backup computer'} hasn’t copied every change yet. Check it is in sync and try again.`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const answer = await standby.signedPost('/replica/take-over', { term: node.term, seq: last });
      const term = Number(answer.term);
      standby.rejoinAsBackup(term, {});
      await roleSettled();
      return { term };
    } catch (err) {
      if (standby.node().role === 'primary') {
        // The answer may have been lost after the backup computer took over: ask before taking
        // changes again, so there are never two main computers.
        const peer = await standby.askTerm().catch(() => null);
        if (peer && peer.role === 'primary' && peer.term > standby.node().term) {
          await rejoin(peer);
          return { term: peer.term };
        }
        openDb.setReadOnly(null);
      }
      throw err;
    }
  }
  const termCheck = setInterval(() => void checkPeerTerm(), TERM_CHECK_MS);
  termCheck.unref();
  /**
   * A backup computer that was unpaired keeps its copy as a backup and becomes an empty install.
   * The copy is the main computer's data, so a backup that can't be saved (a full disk) doesn't
   * stop it: a writable copy with the club's accounts and its triggers off would be worse.
   */
  async function leaveCopy() {
    if (usersRepo(openDb).count() > 0) {
      try {
        const kept = backups.create('before-unpair');
        log.info(`Unpaired: this computer's copy is kept as the backup ${kept.name}`);
      } catch (err) {
        log.error('Unpaired: could not keep this computer’s copy as a backup', { err });
      }
    }
    await emptyDatabase({ db: openDb, dataDir: config.dataDir });
    stopFollowing(openDb);
  }
  const app = createApp({
    connectInfo,
    log,
    hub,
    timing,
    hardware,
    captureSessions,
    captureSender,
    demo,
    demoTimer,
    capturesDir,
    version: VERSION,
    getDbInfo: () => ({ path: dbPath, schemaVersion }),
    db: openDb,
    getLanUrls: () => lanUrls(config.host, address.port),
    getMdnsUrl: () => currentMdnsUrl(),
    getPeers: () => pairInfo().peers,
    handoff: createHandoff({ db: openDb, standby }),
    uploadsDir: path.join(config.dataDir, 'uploads'),
    importsDir: path.join(config.dataDir, 'imports'),
    backups,
    liveUrl: config.liveUrl,
    sync,
    liveClient: live,
    syncSender,
    liveEnabled: config.liveEnabled,
    install,
    liveLink,
    msrUrl: config.msrUrl,
    msrEnabled: config.msrEnabled,
    msr,
    usbBackup: usb,
    standby,
    replicaSource: source,
    replicaHealth,
    takeOver: {
      offer: () => takeOverOffer(standby.node().role, follower.health(), hasWholeCopy()),
      takeOver: (timer) => takeOver('took-over', timer),
      ports: async () => {
        const listed = await hardware.listPorts();
        const peerId = standby.node().peer?.installId;
        const stored = peerId
          ? /** @type {Partial<import('./hardware/manager.js').HardwareSettings> | null} */ (
              settingsRepo(openDb).get(`${HARDWARE_KEY}@${peerId}`, null)
            )
          : null;
        return {
          ports: listed.ok
            ? listed.ports.map((p) => ({ path: p.path, manufacturer: p.manufacturer }))
            : [],
          error: 'error' in listed ? listed.error : null,
          mainTimer: stored
            ? {
                port: stored.port ?? '',
                interface: stored.interface ?? '',
                baud: stored.baud ?? HARDWARE_DEFAULTS.baud,
                enabled: stored.enabled === true,
              }
            : null,
        };
      },
      handOver,
      heardPeerTerm,
      /**
       * The main computer hands over (signed): this backup computer must have every change it
       * made before it takes over.
       * @param {{ term: number, seq: number }} asked
       */
      handedOver: async (asked) => {
        const node = standby.node();
        if (node.role !== 'standby' || asked.term !== node.term) {
          throw new Error('This computer is not the backup computer of that main computer.');
        }
        const have = replicaCopyRepo(openDb).getMeta()?.seq ?? 0;
        if (have < asked.seq) {
          throw new Error(
            `This computer has change ${have} of ${asked.seq}: not every change yet.`,
          );
        }
        // Answered once the role is saved; starting the timer and senders goes on after, so a
        // slow serial port can't make the main computer give up and carry on as well.
        return { term: await becomeMain('handed-over') };
      },
    },
    listenPort: () => listening?.port ?? config.port,
    limits,
    publicDemo: config.publicDemo,
    trustProxy: config.trustProxy,
    server: {
      dataDir: config.dataDir,
      install: machine,
      updates,
      updatesEnabled: config.updatesEnabled,
    },
    photoFiles,
    activity: activity ?? undefined,
    recorder,
  });
  const server = http.createServer(app);
  const io = attachRealtime(server, {
    limits,
    log,
    version: VERSION,
    db: openDb,
    hub,
    timing,
    connectInfo,
    activity: activity ?? undefined,
  });
  realtime = io;
  statusWatcher = connectStatusWatcher({ io, connectInfo });
  const statusTimer = setInterval(checkStatus, 5000);
  statusTimer.unref();
  server.listen(config.port, config.host);
  try {
    await once(server, 'listening');
  } catch (err) {
    log.error(`Cannot listen on ${config.host}:${config.port}`, { err });
    clearInterval(statusTimer);
    clearInterval(purge);
    clearInterval(termCheck);
    clearTimeout(firstDaily);
    clearInterval(hourly);
    await recorder.stop();
    activity?.stop();
    activityDb?.close();
    openDb.close();
    log.close();
    throw err;
  }
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  listening = address;

  // Hardware connects last in the boot order (after listening): the app works without it, so a
  // timer problem only shows up on the Hardware page and in the log.
  // A main computer asks its partner who is in charge before it takes the timer (P12.8): if the
  // partner took over while this one was off, this one becomes its backup instead.
  if (standby.node().role === 'primary') await checkPeerTerm();
  if (startsAsBackup) {
    movePhotosAside();
    follower.start();
    photoCopier.start();
    log.info('This is the backup computer: it copies the main computer');
  } else if (standby.node().role !== 'standby') {
    await hardware.start();
    usb.start();
  }
  if (publicDemo) {
    log.info('Public demo: password sign-in and setup are off, and photos are look-only');
    void publicDemo.start();
  }
  // With live.axti.me turned off in the config, nothing is sent (P10.7).
  if (config.liveEnabled && !startsAsBackup && standby.node().role !== 'standby') {
    syncSender.start();
    standingsSender.start();
    liveLink.start();
  }

  responder = mdnsWanted
    ? await startMdns({ name: mdnsNameNow(), log, service: serviceNow() })
    : null;

  let stopping;
  async function stop() {
    stopping ??= (async () => {
      log.info('Shutting down');
      clearInterval(purge);
      clearInterval(termCheck);
      clearTimeout(firstDaily);
      clearInterval(hourly);
      clearInterval(statusTimer);
      if (timerCheck) clearTimeout(timerCheck);
      responder?.stop();
      publicDemo?.stop();
      demoTimer.stop();
      updates.stop();
      await roleChanges;
      await follower.stop();
      await photoCopier.stop();
      await syncSender.stop();
      await standingsSender.stop();
      await liveLink.stop();
      await captureSessions.stop();
      await hardware.stop();
      await usb.stop();
      const closed = once(server, 'close');
      // Closes every socket.io connection, then the HTTP server.
      io.close();
      server.closeIdleConnections();
      // Give in-flight requests a moment, then drop whatever is left.
      const force = setTimeout(() => server.closeAllConnections(), 3000);
      force.unref();
      await closed;
      clearTimeout(force);
      // After the last request, so every input is in; a restart the same day starts part 2.
      await recorder.stop();
      activity?.stop();
      activityDb?.close();
      openDb.close();
      log.info('Stopped');
      log.close();
    })();
    return stopping;
  }

  return {
    config,
    log,
    db: openDb,
    timing,
    hardware,
    app,
    server,
    io,
    port: address.port,
    mdnsUrl: currentMdnsUrl(),
    backups,
    syncSender,
    liveLink,
    photoFiles,
    photoCopier,
    activity,
    recorder,
    stop,
  };
}

export { lanUrls };

/**
 * Starts the server for `npm start` and `axtime start`, reporting startup problems.
 * @param {{ env?: Record<string, string | undefined>, cwd?: string }} [options]
 */
export async function main({ env = process.env, cwd = process.cwd() } = {}) {
  let running;
  try {
    running = await startServer({ env, cwd, mdns: true });
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration problem: ${err.message}`);
    } else if (err instanceof MigrationError) {
      console.error(`Database problem: ${err.message}`);
    } else {
      console.error(err);
    }
    process.exitCode = 1;
    return;
  }
  const { config, log, port, stop } = running;
  log.info('Open AXti.me RM at:');
  for (const url of lanUrls(config.host, port)) log.info(`  ${url}`);
  if (running.mdnsUrl) log.info(`  ${running.mdnsUrl} (on phones and computers that support it)`);

  const onSignal = () => {
    stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
}

if (import.meta.main) {
  await main();
}
