// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { isLocalAddress } from '../services/standby.js';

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
  /** @param {string} origin */
  const allowed = (origin) => {
    const partners = peerOrigins();
    // The partner's own address as this computer saw it at pairing, or, once paired, any other
    // origin on the local network: a phone may have opened the partner by another address (its
    // Wi-Fi rather than its cable) or by a `.local` name. The answer is public anyway.
    return partners.includes(origin) || (partners.length > 0 && isLanOrigin(origin));
  };
  const router = Router();
  // A page that sends the AXti.me client header makes the browser ask first (preflight); the
  // same origins may.
  router.options('/connect', (req, res) => {
    const origin = req.get('origin');
    res.vary('Origin');
    if (origin && allowed(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Methods', 'GET');
      res.set('Access-Control-Allow-Headers', 'X-AXTime-Client');
      res.set('Access-Control-Max-Age', '600');
    }
    res.status(204).end();
  });
  router.get('/connect', (req, res) => {
    // The live event and its sync status change during the day: never cache.
    res.set('Cache-Control', 'no-store');
    // A page on the other computer of a pair asks this one whether it took over (phase 12,
    // P12.9): only pages on the local network may read the answer from a browser, and only once
    // paired; the apps don't need CORS.
    const origin = req.get('origin');
    res.vary('Origin');
    if (origin && allowed(origin)) res.set('Access-Control-Allow-Origin', origin);
    res.json(connectInfo());
  });
  return router;
}

/**
 * Whether a page's origin is on the local network: a local IP address or a `.local` name.
 * @param {string} origin
 */
export function isLanOrigin(origin) {
  let host;
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  if (/\.local$/i.test(host)) return true;
  return isLocalAddress(host.replace(/^\[|\]$/g, ''));
}
