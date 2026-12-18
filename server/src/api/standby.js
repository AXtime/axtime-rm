// SPDX-License-Identifier: AGPL-3.0-only
import express, { Router } from 'express';
import { authOf, requireAuth, requirePermission } from '../auth/middleware.js';
import { auditRepo } from '../db/repos/audit.js';
import { eventsRepo } from '../db/repos/events.js';
import { usersRepo } from '../db/repos/users.js';
import { browseServices } from '../mdns.js';
import { peerBaseUrl, StandbyError } from '../services/standby.js';
import { HttpError } from './errors.js';
import {
  ChangesSchema,
  ConfirmSchema,
  HelloSchema,
  JoinSchema,
  MainConfirmSchema,
  PairStatusSchema,
  PeerConfirmSchema,
  RevealSchema,
  UnpairSchema,
} from './schemas/standby.js';
import { NoBodySchema } from './schemas/timing.js';
import { parseBody } from './validate.js';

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
 * @param {() => object | null} [deps.health] How the copy stream is doing (P12.7).
 * @returns {import('express').Router}
 */
export function standbyRouter({
  db,
  standby,
  defaultPort = () => 5181,
  browse = browseServices,
  health = () => null,
}) {
  const router = Router();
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
  router.get('/backup-computer/state', (_req, res) => {
    const { role, peer } = standby.status();
    res.set('Cache-Control', 'no-store');
    res.json({ role, peerName: peer?.name ?? null, health: role === 'single' ? null : health() });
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
    const found = await browse({ timeoutMs: 1500 });
    const candidates = await Promise.all(
      found.map(async (f) => {
        const address = `http://${f.address}:${f.port}`;
        const info = await standby.probe(address);
        return info ? { address, ...info } : null;
      }),
    );
    const own = standby.info().installId;
    res.json({ candidates: candidates.filter((c) => c && c.installId !== own) });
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
    emptyOnly();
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
    res.json(await answer(() => standby.hello(body, req.socket.remoteAddress ?? '')));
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

  router.post('/replica/pair/status', (req, res) => {
    const body = parseBody(PairStatusSchema, req.body);
    signed(req, standby.pairingKeys(body.id));
    res.json(standby.pairStatus(body));
  });

  // The copy stream answers signed requests before the rate limit (`replicaStreamRouter`);
  // anything that reaches these was not signed by the paired computer.
  const notSigned = () => {
    throw new HttpError('unauthorized', 'That request isn’t signed by the paired computer');
  };
  router.post('/replica/changes', notSigned);
  router.post('/replica/snapshot', notSigned);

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
 * @returns {import('express').Router}
 */
export function replicaStreamRouter({ standby, source }) {
  const router = Router();
  const json = express.json({ limit: '16kb' });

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

  router.post('/replica/changes', json, async (req, res, next) => {
    const keys = pairedRequest(req);
    if (!keys) return next();
    const body = parseBody(ChangesSchema, req.body);
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    res.json(await source.changes(body, { key: keys.enc, signal: gone.signal }));
  });

  router.post('/replica/snapshot', json, (req, res, next) => {
    const keys = pairedRequest(req);
    if (!keys) return next();
    parseBody(NoBodySchema, req.body);
    res.set('Cache-Control', 'no-store');
    res.json(source.snapshot({ key: keys.enc }));
  });

  return router;
}
