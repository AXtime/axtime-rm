// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';

/**
 * `GET /connect` (public, iOS plan A2): the first thing the AXti.me app asks after finding RM.
 * The same object comes with `system:hello` on every socket, and `system:status` when it
 * changes.
 *
 * @param {object} deps
 * @param {() => import('../services/connectInfo.js').ConnectInfo} deps.connectInfo
 * @param {() => string[]} [deps.peerOrigins] The other computer of a pair (phase 12, P12.9).
 * @returns {import('express').Router}
 */
export function connectRouter({ connectInfo, peerOrigins = () => [] }) {
  const router = Router();
  router.get('/connect', (req, res) => {
    // The live event and its sync status change during the day: never cache.
    res.set('Cache-Control', 'no-store');
    // A page on the other computer of a pair asks this one whether it took over (phase 12,
    // P12.9): only that computer's pages may read the answer from a browser; the apps don't
    // need CORS.
    const origin = req.get('origin');
    res.vary('Origin');
    if (origin && peerOrigins().includes(origin)) res.set('Access-Control-Allow-Origin', origin);
    res.json(connectInfo());
  });
  return router;
}
