// SPDX-License-Identifier: AGPL-3.0-only
import { HttpError } from './errors.js';

/**
 * What a public demo (`config.publicDemo`, docs/public-demo.md) refuses, and why. The demo is on
 * the internet with its PINs in the docs and the App Store review notes, so anyone may use the
 * event-day screens; what stays shut is anything that would let a stranger take the server over
 * (a password sign-in, the setup wizard), upload files (pictures on a public site), change the
 * demo's sample photos, or stop the demo running.
 * Each entry: the method, a pattern for the path under /api/v1, and the message.
 * @type {readonly { method: string, path: RegExp, message: string }[]}
 */
export const PUBLIC_DEMO_REFUSED = Object.freeze([
  {
    method: 'POST',
    path: /^\/auth\/login$/,
    message: 'Password sign-in is off on this public demo. Sign in with an event PIN.',
  },
  // A backup computer gets a copy of everything (P12.6): nobody pairs one with the public demo
  // (no write from either side; the reads say nothing private).
  {
    method: '*',
    path: /^\/(backup-computer|setup\/backup-computer)(\/.*)?$/,
    message: 'A backup computer can’t be paired with this public demo.',
  },
  {
    method: '*',
    path: /^\/replica(\/.*)?$/,
    message: 'A backup computer can’t be paired with this public demo.',
  },
  {
    method: 'POST',
    path: /^\/setup(\/.*)?$/,
    message: 'This public demo sets itself up.',
  },
  // The demo's sample photos are for looking at: nobody adds, approves, hides, tags, saves or
  // removes photos here (each refresh would put them back anyway).
  {
    method: '*',
    path: /^\/events\/[^/]+\/(photos|photo-sessions|photo-blocks)(\/.*)?$/,
    message: 'Photos can only be looked at on this public demo.',
  },
  {
    method: '*',
    path: /^\/photos(\/.*)?$/,
    message: 'Photos can only be looked at on this public demo.',
  },
  {
    method: '*',
    path: /^\/members\/[^/]+\/(car-photos|car-photo)(\/.*)?$/,
    message: 'Photos can only be looked at on this public demo.',
  },
  // Its Time Keeper PIN is public: nobody puts their own words on everyone's screens.
  {
    method: '*',
    path: /^\/(events\/[^/]+\/)?announcements(\/.*)?$/,
    message: 'Announcements are off on this public demo.',
  },
  {
    method: '*',
    path: /^\/demo(\/.*)?$/,
    message: 'The demo runs by itself on this public demo.',
  },
]);

/** Every file upload (photo copies, course maps, backups) sends this header (`api/validate.js`). */
const UPLOAD_HEADER = 'x-axtime-upload';

/**
 * Middleware for a public demo: refuses the routes above, and every file upload, with 403 before
 * their routers run, and
 * answers the setup check as done, so no visitor is ever shown the setup wizard (the demo club is
 * added without it). Reads go through, the demo status included.
 * @returns {import('express').RequestHandler}
 */
export function publicDemoGuard() {
  return (req, res, next) => {
    // Express matches routes in any case and with a trailing slash, so the rules see the path the
    // same way: `/AUTH/login/` must not get past them.
    const path = req.path.toLowerCase().replace(/\/+$/, '');
    if (req.method === 'GET' && path === '/setup/status') {
      res.json({ needsSetup: false });
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.get(UPLOAD_HEADER) !== undefined) {
      throw new HttpError('forbidden', 'Uploading files is off on this public demo.');
    }
    const refused = PUBLIC_DEMO_REFUSED.find(
      (rule) => (rule.method === '*' || rule.method === req.method) && rule.path.test(path),
    );
    if (refused) throw new HttpError('forbidden', refused.message);
    next();
  };
}
