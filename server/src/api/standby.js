// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import express, { Router } from 'express';
import { authOf, requireAuth, requirePermission } from '../auth/middleware.js';
import { limitsOf, replicaFileRateLimit } from '../auth/rateLimit.js';
import { sessionCookie, sessionStore } from '../auth/sessions.js';
import { auditRepo } from '../db/repos/audit.js';
import { clubsRepo } from '../db/repos/clubs.js';
import { eventsRepo } from '../db/repos/events.js';
import { usersRepo } from '../db/repos/users.js';
import { lanAddresses, onNetwork } from '../lan.js';
import { browseServices } from '../mdns.js';
import { listPhotoFiles } from '../services/photoCopy.js';
import { isStoredPhotoName } from '../services/photos.js';
import { peerBaseUrl, StandbyError } from '../services/standby.js';
import { createTakeOverCheck } from '../services/takeover.js';
import { proofOf, seal } from '../standby/crypto.js';
import { HttpError } from './errors.js';
import { meFor } from './me.js';
import {
  ChangesSchema,
  ConfirmSchema,
  HandOverSchema,
  HelloSchema,
  JoinSchema,
  MainConfirmSchema,
  PairStatusSchema,
  PeerConfirmSchema,
  PhotoFileSchema,
  ProveSchema,
  ReplaceJoinSchema,
  RevealSchema,
  SnapshotSchema,
  TakeOverSchema,
  TermSchema,
  UnpairSchema,
} from './schemas/standby.js';
import { NoBodySchema } from './schemas/timing.js';
import { parseBody } from './validate.js';

/**
 * The AXti.me computers found on the network, each once, leaving out this one. A computer on two
 * of this computer's networks (a cable to the home router and the event Wi-Fi) answers on both:
 * it is listed at the address on this computer's best network (`lanAddresses` puts the likely
 * Wi-Fi first), so the pair doesn't hang on a cable that stays at home. A backup computer finds
 * its partner again anyway if the address stops working (P12.9c).
 * @template {{ address: string, installId: string }} C
 * @param {(C | null)[]} candidates
 * @param {string} own This computer's install id.
 * @param {{ address: string, netmask: string }[]} networks This computer's addresses, best first.
 * @returns {C[]}
 */
export function oneEachComputer(candidates, own, networks) {
  /** @param {string} address */
  const closeness = (address) => {
    const at = networks.findIndex((m) => onNetwork(new URL(address).hostname, m));
    return at === -1 ? networks.length : at;
  };
  /** @type {Map<string, C>} */
  const byInstall = new Map();
  for (const c of candidates) {
    if (!c || c.installId === own) continue;
    const kept = byInstall.get(c.installId);
    if (!kept || closeness(c.address) < closeness(kept.address)) byInstall.set(c.installId, c);
  }
  return [...byInstall.values()];
}

/** Why Take over isn't offered, in words. */
const NOT_OFFERED = {
  'not-backup': 'This computer is not the backup computer.',
  'no-copy': 'This computer has no copy of the main computer yet.',
  'never-heard':
    'This computer hasn’t heard from the main computer since it started. If the main computer can’t time, take over anyway.',
  talking:
    'The main computer is still running. Take over only if it has stopped, or take over anyway if it can’t time.',
  problem: 'The copy has a problem. If the main computer can’t time, take over anyway.',
};

/**
 * @typedef {object} TakeOverDeps
 * @property {() => import('../services/takeover.js').Offer} offer
 * @property {(timer?: TakeOverTimer | null) => Promise<{ term: number }>} takeOver
 * @property {() => Promise<TakeOverPorts>} ports The serial ports here, and the main computer's
 *   timer settings as the defaults (P12.8b).
 * @property {() => Promise<{ term: number }>} handOver
 * @property {(peer: { role: string, term: number, atSeq?: number | null }) => Promise<void>} heardPeerTerm
 * @property {(asked: { term: number, seq: number }) => Promise<{ term: number }>} handedOver
 */

/**
 * @typedef {{ port: string, interface: import('../hardware/framing.js').Device, baud: number }} TakeOverTimer
 * @typedef {object} TakeOverPorts
 * @property {{ path: string, manufacturer?: string }[]} ports
 * @property {string | null} error Why the ports can't be listed.
 * @property {{ port: string, interface: string, baud: number, enabled: boolean } | null} mainTimer
 *   The main computer's timer settings, copied with its data.
 */

/**
 * Pairing a backup computer (phase 12, P12.6).
 *
 * - `/backup-computer…` on the main computer: status for anyone signed in (the health chip is
 *   for every event screen); opening the window, confirming and unpairing for the club admin,
 *   event admin or Time Keeper of the live event (Chris, 2026-12-18), or the owner.
 * - `/setup/backup-computer…` on the spare, only while it has no users (like the setup wizard
 *   and USB restore: there is nothing on it to lose).
 * - `/replica/pair/…` and `/replica/unpair` between the two computers: no sign-in; the open
 *   window, the check number and the pair's signatures are the guard.
 *
 * @param {object} deps
 * @param {import('../db/sqlite.js').Db} deps.db
 * @param {ReturnType<typeof import('../services/standby.js').createStandbyService>} deps.standby
 * @param {() => number} [deps.defaultPort]
 * @param {typeof browseServices} [deps.browse]
 * @param {() => { address: string, netmask: string }[]} [deps.networks] This computer's network
 *   addresses, best first (tests replace them).
 * @param {() => object | null} [deps.health] How the copy stream is doing (P12.7).
 * @param {() => boolean} [deps.unpairedByMain] The main computer says it isn't paired with this
 *   backup computer any more (it was unpaired while this one was off): it may unpair here.
 * @param {TakeOverDeps} [deps.takeOver] Take over, hand over and terms (P12.8).
 * @returns {import('express').Router}
 */
export function standbyRouter({
  db,
  standby,
  defaultPort = () => 5181,
  browse = browseServices,
  networks = () => lanAddresses(),
  health = () => null,
  unpairedByMain = () => false,
  takeOver,
}) {
  const router = Router();
  const takeOverCheck = createTakeOverCheck({ db, clock: db.clock });
  const audit = auditRepo(db);
  const events = eventsRepo(db);
  const users = usersRepo(db);

  /** The live event's staff, or anyone with the role when nothing is live. */
  const manage = requirePermission('standby.manage', {
    resolve: () => {
      const live = events.getLive();
      return live ? { eventId: live.id, clubId: live.clubId } : {};
    },
  });

  /** @param {import('express').Request} req */
  const actorOf = (req) => authOf(req)?.user?.username ?? authOf(req)?.role ?? null;

  /** @param {() => unknown} fn */
  const answer = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof StandbyError)
        throw new HttpError(err.code, err.message, { reason: err.reason });
      throw err;
    }
  };

  // --- On the main computer -------------------------------------------------------------
  router.get('/backup-computer', requireAuth, (_req, res) => {
    res.json({ status: { ...standby.status(), health: health() } });
  });

  // For the backup computer's own screen, which opens without sign-in (P12.7): its role, the
  // partner's name and how the copy is doing; no addresses.
  // For the backup computer's own screens, which open without sign-in. The main computer
  // answers only its role here: how its backup is doing is for signed-in staff.
  router.get('/backup-computer/state', (_req, res) => {
    const { role, peer } = standby.status();
    res.set('Cache-Control', 'no-store');
    const notice = standby.node().notice ?? null;
    if (role !== 'standby')
      return res.json({
        role,
        peerName: null,
        health: null,
        liveEvent: null,
        notice,
        takeOver: null,
      });
    // The live event, so the backup computer's screen opens its Time Keeper or announcer.
    const live = events.getLive();
    const club = live ? clubsRepo(db).getById(live.clubId) : null;
    res.json({
      role,
      peerName: peer?.name ?? null,
      health: health(),
      liveEvent: live && club ? { id: live.id, name: live.name, clubShort: club.shortName } : null,
      notice,
      takeOver: takeOver?.offer() ?? null,
    });
  });

  // ---- Take over and hand over (P12.8) ---------------------------------------------------

  // On the backup computer, confirmed by today's Time Keeper PIN or a sign-in with
  // timing.manage. Nothing is written until the switch: the check reads the copied hashes and
  // counts wrong tries in memory; the session is made once this is the main computer.
  // The Take over checklist's timer step (P12.8b), before anyone signs in: which serial ports
  // this backup computer has (polled, so a cable plugged in shows up), with the main computer's
  // timer type and speed as the defaults. Only on a backup computer, which has no other use for
  // its ports.
  router.get('/backup-computer/take-over/ports', async (_req, res) => {
    if (!takeOver || standby.node().role !== 'standby') {
      throw new HttpError('conflict', 'This computer is not the backup computer.');
    }
    res.json(await takeOver.ports());
  });

  router.post('/backup-computer/take-over', async (req, res) => {
    const body = parseBody(TakeOverSchema, req.body);
    if (!takeOver || standby.node().role !== 'standby') {
      throw new HttpError('conflict', 'This computer is not the backup computer.');
    }
    const offer = takeOver.offer();
    if (!offer.offered && !(body.anyway && offer.reason !== 'no-copy')) {
      throw new HttpError('conflict', NOT_OFFERED[offer.reason ?? 'talking'], {
        reason: offer.reason ?? 'talking',
      });
    }
    const checked = await takeOverCheck.check(body, req.ip ?? '');
    if (!('who' in checked)) {
      throw new HttpError('unauthorized', checked.problem, checked.tooMany ? { status: 429 } : {});
    }
    const { term } = await takeOver.takeOver(body.timer);
    const { who } = checked;
    const { session, token } = db.transaction(() => {
      const created = sessionStore(db).create({
        userId: who.userId,
        role: who.role,
        clubId: who.clubId,
        eventId: who.eventId,
        workerPinId: who.workerPinId,
        expiresAt: who.expiresAt ?? undefined,
        userAgent: req.get('user-agent') ?? null,
      });
      audit.record({
        actor: who.actor,
        clubId: who.clubId,
        eventId: who.eventId,
        action: body.anyway ? 'standby.take_over.anyway' : 'standby.take_over',
        detail: { term },
      });
      return created;
    });
    res.setHeader('Set-Cookie', sessionCookie(token, session.expiresAt - db.clock()));
    res.json({
      term,
      me: meFor(
        {
          session,
          user: who.userId === null ? null : users.getById(who.userId),
          role: who.role,
          clubId: who.clubId,
          eventId: who.eventId,
        },
        db.clock(),
      ),
    });
  });

  // On the main computer: a planned switch to the backup computer, losing nothing.
  router.post('/backup-computer/hand-over', manage, async (req, res) => {
    parseBody(NoBodySchema, req.body);
    if (!takeOver) throw new HttpError('conflict', 'This computer has no backup computer.');
    // Recorded first, so the backup computer copies it before it takes over.
    audit.record({ actor: actorOf(req), action: 'standby.hand_over' });
    try {
      res.json(await takeOver.handOver());
    } catch (err) {
      if (err instanceof StandbyError) throw new HttpError(err.code, err.message);
      throw new HttpError('conflict', err instanceof Error ? err.message : String(err));
    }
  });

  router.post('/backup-computer/window', manage, async (req, res) => {
    parseBody(NoBodySchema, req.body);
    const status = await answer(() => standby.openWindow());
    audit.record({ actor: actorOf(req), action: 'standby.window.open' });
    res.json({ status });
  });

  router.delete('/backup-computer/window', manage, (req, res) => {
    parseBody(NoBodySchema, req.body ?? {});
    res.json({ status: standby.closeWindow() });
  });

  router.post('/backup-computer/confirm', manage, async (req, res) => {
    const { match, check } = parseBody(MainConfirmSchema, req.body);
    const before = standby.status().window?.request ?? null;
    const status = await answer(() => standby.confirmHere(match, check));
    audit.record({
      actor: actorOf(req),
      action: match ? 'standby.pair.confirm' : 'standby.pair.refuse',
      detail: before ? { name: before.name, address: before.address } : undefined,
    });
    res.json({ status });
  });

  router.delete('/backup-computer', manage, async (req, res) => {
    parseBody(NoBodySchema, req.body ?? {});
    const peer = standby.status().peer;
    const status = await standby.unpair();
    audit.record({
      actor: actorOf(req),
      action: 'standby.unpair',
      detail: peer ? { name: peer.name } : undefined,
    });
    res.json({ status });
  });

  /** The other AXti.me computers on the Wi-Fi, with what each says it is. */
  const candidatesOnNetwork = async () => {
    const found = await browse({ timeoutMs: 1500 });
    const candidates = await Promise.all(
      found.map(async (f) => {
        const address = `http://${f.address}:${f.port}`;
        const info = await standby.probe(address);
        return info ? { address, ...info } : null;
      }),
    );
    return oneEachComputer(candidates, standby.info().installId, networks());
  };

  // --- A computer with data of its own becomes the backup computer anyway (P12.9c) -----------
  // Its data is replaced by the main computer's copy (kept in a `before-replace` backup first),
  // so only someone who may restore backups may do it, after typing REPLACE.
  const owner = requirePermission('backups.manage');
  const singleOnly = () => {
    const role = standby.node().role;
    if (role !== 'single') {
      throw new HttpError(
        'conflict',
        role === 'primary'
          ? 'This is the main computer of a pair. Unpair it first.'
          : 'This is already the backup computer.',
      );
    }
  };

  router.get('/backup-computer/replace/candidates', owner, async (_req, res) => {
    singleOnly();
    res.json({ candidates: await candidatesOnNetwork() });
  });

  router.post('/backup-computer/replace', owner, async (req, res) => {
    singleOnly();
    const { address } = parseBody(ReplaceJoinSchema, req.body);
    const baseUrl = peerBaseUrl(address, defaultPort());
    if (!baseUrl) {
      throw new HttpError('validation', 'That isn’t an address', {
        fields: { address: 'Type an address like 192.168.8.20 or pi-timing.local:5181' },
      });
    }
    const status = await answer(() => standby.join(baseUrl, { replace: true }));
    audit.record({
      actor: actorOf(req),
      action: 'standby.replace.start',
      detail: { address: baseUrl },
    });
    res.json({ status });
  });

  router.post('/backup-computer/replace/confirm', owner, async (req, res) => {
    const { match } = parseBody(ConfirmSchema, req.body);
    if (!standby.status().joining) throw new HttpError('not_found', 'Not pairing right now');
    // Recorded before the data is replaced, so the `before-replace` backup holds it.
    audit.record({
      actor: actorOf(req),
      action: match ? 'standby.replace.confirm' : 'standby.replace.refuse',
    });
    res.json({ status: await answer(() => standby.confirmJoin(match)) });
  });

  router.delete('/backup-computer/replace', owner, async (req, res) => {
    parseBody(NoBodySchema, req.body ?? {});
    res.json({ status: await standby.cancelJoin() });
  });

  // --- On the spare, while it has no users ------------------------------------------------
  const emptyOnly = () => {
    if (users.count() === 0) return;
    // Once the copy has arrived the backup computer has the club's accounts too; until taking
    // over can check a PIN or password here (P12.8), it is unpaired from the main computer.
    if (standby.node().role === 'standby') {
      throw new HttpError(
        'conflict',
        'This is the backup computer. Unpair it on the main computer (Server settings → Backup computer).',
      );
    }
    throw new HttpError('conflict', 'This computer already has its own data and accounts');
  };

  router.get('/setup/backup-computer', (_req, res) => {
    emptyOnly();
    res.json({ status: standby.status() });
  });

  router.get('/setup/backup-computer/candidates', async (_req, res) => {
    emptyOnly();
    res.json({ candidates: await candidatesOnNetwork() });
  });

  router.post('/setup/backup-computer', async (req, res) => {
    emptyOnly();
    const { address } = parseBody(JoinSchema, req.body);
    const baseUrl = peerBaseUrl(address, defaultPort());
    if (!baseUrl) {
      throw new HttpError('validation', 'That isn’t an address', {
        fields: { address: 'Type an address like 192.168.8.20 or pi-timing.local:5181' },
      });
    }
    res.json({ status: await answer(() => standby.join(baseUrl)) });
  });

  router.post('/setup/backup-computer/confirm', async (req, res) => {
    emptyOnly();
    const { match } = parseBody(ConfirmSchema, req.body);
    res.json({ status: await answer(() => standby.confirmJoin(match)) });
  });

  router.delete('/setup/backup-computer', async (req, res) => {
    emptyOnly();
    parseBody(NoBodySchema, req.body ?? {});
    res.json({ status: await standby.cancelJoin() });
  });

  // The spare has no accounts until the copy arrives (P12.7), so until then it unpairs from
  // here; the main computer is told when it can be reached.
  router.delete('/setup/backup-computer/pair', async (req, res) => {
    if (!(standby.node().role === 'standby' && unpairedByMain())) emptyOnly();
    parseBody(NoBodySchema, req.body ?? {});
    res.json({ status: await standby.unpair() });
  });

  // --- Between the two computers ----------------------------------------------------------
  router.get('/replica/pair/info', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(standby.info());
  });

  router.post('/replica/pair/hello', async (req, res) => {
    const body = parseBody(HelloSchema, req.body);
    const hi = await answer(() => standby.hello(body, req.socket.remoteAddress ?? ''));
    // This computer's own address as the spare reached it (P12.9): a spare that typed or found
    // `axtime.local` saves this instead, since the name moves to whichever computer is in charge.
    res.json({ .../** @type {object} */ (hi), seenAt: req.socket.localAddress ?? null });
  });

  router.post('/replica/pair/reveal', async (req, res) => {
    const body = parseBody(RevealSchema, req.body);
    res.json(await answer(() => standby.reveal(body)));
  });

  /**
   * @param {import('express').Request} req
   * @param {import('../standby/crypto.js').PeerKeys | null} keys
   */
  const signed = (req, keys) => {
    const ok = standby.verify(keys, {
      method: req.method,
      path: req.baseUrl + req.path,
      body: JSON.stringify(req.body ?? {}),
      headers: req.headers,
    });
    if (!ok)
      throw new HttpError('unauthorized', 'That request isn’t signed by the paired computer');
  };

  router.post('/replica/pair/confirm', async (req, res) => {
    const body = parseBody(PeerConfirmSchema, req.body);
    signed(req, standby.pairingKeys(body.id));
    res.json(await answer(() => standby.spareConfirmed(body)));
  });

  // A partner that looked for this computer at a new address asks it to prove it holds the pair's
  // key before saving the address (P12.9c). Signed both ways: the question by the asker, the
  // answer by this one.
  router.post('/replica/prove', (req, res) => {
    const { challenge } = parseBody(ProveSchema, req.body);
    const keys = standby.node().keys;
    signed(req, keys);
    res.json({ proof: proofOf(/** @type {{ mac: string }} */ (keys).mac, challenge) });
  });

  router.post('/replica/pair/status', (req, res) => {
    const body = parseBody(PairStatusSchema, req.body);
    signed(req, standby.pairingKeys(body.id));
    res.json(standby.pairStatus(body));
  });

  // The copy stream answers signed requests before the rate limit (`replicaStreamRouter`);
  // anything that reaches these was not signed by the paired computer.
  // The main computer's clock goes with the refusal, so a backup computer whose clock jumped
  // can sign with the right time again; and a backup the main computer was unpaired from
  // (while it was off) learns that it can unpair itself.
  /** @type {import('express').RequestHandler} */
  const notSigned = (_req, res) => {
    res.set('X-AXTime-Time', String(standby.mainClock()));
    if (standby.node().role !== 'primary') {
      throw new HttpError('unauthorized', 'This computer isn’t paired with a backup computer', {
        reason: 'not_paired',
      });
    }
    throw new HttpError('unauthorized', 'That request isn’t signed by the paired computer', {
      reason: 'not_signed',
    });
  };
  router.post('/replica/changes', notSigned);
  router.post('/replica/snapshot', notSigned);
  router.post('/replica/photos', notSigned);
  router.post('/replica/photo', notSigned);

  // Who is in charge (P12.8), between the two computers, signed: a main computer asks every few
  // seconds, and a computer that took over tells the old one at once.
  router.post('/replica/term', async (req, res) => {
    const body = parseBody(TermSchema, req.body);
    signed(req, standby.node().keys);
    await takeOver?.heardPeerTerm(body);
    const node = standby.node();
    res.json({
      role: node.role,
      term: node.term,
      atSeq: node.role === 'primary' ? (node.notice?.atSeq ?? null) : null,
    });
  });

  // The main computer hands over (P12.8), signed: this backup computer takes over once it has
  // every change.
  router.post('/replica/take-over', async (req, res) => {
    const body = parseBody(HandOverSchema, req.body);
    signed(req, standby.node().keys);
    if (!takeOver) throw new HttpError('conflict', 'This computer can’t take over.');
    try {
      res.json(await takeOver.handedOver(body));
    } catch (err) {
      throw new HttpError('conflict', err instanceof Error ? err.message : String(err));
    }
  });

  router.post('/replica/unpair', (req, res) => {
    const body = parseBody(UnpairSchema, req.body);
    signed(req, standby.node().keys);
    res.json(standby.peerUnpaired(body));
  });

  return router;
}

/**
 * The copy stream on the main computer (phase 12, P12.7), mounted before the rate limit: a
 * request whose signature checks out is answered here and never counted (every one comes from
 * the backup computer's one address); any other goes on to the limit and is refused by
 * `standbyRouter`. The exemption is decided after the signature check, never by path.
 * @param {object} deps
 * @param {ReturnType<typeof import('../services/standby.js').createStandbyService>} deps.standby
 * @param {ReturnType<typeof import('../services/replica.js').createReplicaSource>} deps.source
 * @param {import('../services/photos.js').PhotoFiles} [deps.photoFiles] Photo files the backup
 *   computer copies (P12.9c).
 * @param {import('express').RequestHandler} [deps.fileLimit] Limit on photo files read
 *   (`replicaFileRateLimit`); the default limit when not given.
 * @returns {import('express').Router}
 */
export function replicaStreamRouter({
  standby,
  source,
  photoFiles,
  fileLimit = replicaFileRateLimit(limitsOf()),
}) {
  const router = Router();
  const json = express.json({ limit: '16kb' });

  /** Bodies are parsed only for requests that carry a signature at all. */
  /** @type {import('express').RequestHandler} */
  const signedOnly = (req, _res, next) => {
    if (!req.headers['x-axtime-signature'] || standby.node().role !== 'primary') {
      return next('route');
    }
    json(req, _res, next);
  };

  /** @param {import('express').Request} req */
  const pairedRequest = (req) => {
    const node = standby.node();
    if (node.role !== 'primary' || !node.keys) return null;
    const ok = standby.verify(node.keys, {
      method: req.method,
      path: req.baseUrl + req.path,
      body: JSON.stringify(req.body ?? {}),
      headers: req.headers,
    });
    return ok ? node.keys : null;
  };

  router.post('/replica/changes', signedOnly, async (req, res, next) => {
    const keys = pairedRequest(req);
    if (!keys) return next();
    const body = parseBody(ChangesSchema, req.body);
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    res.json(await source.changes(body, { key: keys.enc, signal: gone.signal }));
  });

  router.post('/replica/snapshot', signedOnly, (req, res, next) => {
    const keys = pairedRequest(req);
    if (!keys) return next();
    const { schema } = parseBody(SnapshotSchema, req.body);
    // Checked before the copy is made: a backup on another version keeps asking, and each
    // copy costs the main computer a moment of timing.
    const own = source.schemaVersion();
    if (schema !== own) {
      throw new HttpError(
        'conflict',
        schema < own
          ? 'The main computer runs a newer version of AXti.me. Update the backup computer to the same version.'
          : 'The backup computer runs a newer version of AXti.me. Update the main computer to the same version.',
        { reason: 'version' },
      );
    }
    res.set('Cache-Control', 'no-store');
    res.json(source.snapshot({ key: keys.enc }));
  });

  // Photo files (P12.9c): the list, then one file at a time, sealed with the pair's key.
  router.post('/replica/photos', signedOnly, fileLimit, (req, res, next) => {
    if (!pairedRequest(req)) return next();
    parseBody(NoBodySchema, req.body);
    res.set('Cache-Control', 'no-store');
    // Without photos here, say nothing rather than "none": the backup computer keeps its files.
    res.json({ files: photoFiles ? listPhotoFiles(photoFiles.root) : null });
  });

  router.post('/replica/photo', signedOnly, fileLimit, (req, res, next) => {
    const keys = pairedRequest(req);
    if (!keys) return next();
    const { file } = parseBody(PhotoFileSchema, req.body);
    if (!isStoredPhotoName(file)) {
      throw new HttpError('validation', 'Not a photo file name', {
        fields: { file: 'Not a photo file name' },
      });
    }
    let bytes;
    try {
      bytes = photoFiles ? readFileSync(photoFiles.resolve(file)) : null;
    } catch {
      bytes = null;
    }
    res.set('Cache-Control', 'no-store');
    res.json({ sealed: bytes ? seal(keys.enc, bytes).toString('base64') : null });
  });

  return router;
}
