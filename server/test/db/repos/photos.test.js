// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventsRepo } from '../../../src/db/repos/events.js';
import { photosRepo } from '../../../src/db/repos/photos.js';
import { aClub, anEvent, aSeason } from '../../builders.js';
import { testDb } from '../../helpers/db.js';

/** @param {import('node:test').TestContext} t */
function setup(t) {
  let now = 1_000_000;
  const db = testDb(t, { clock: () => now });
  const club = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  return {
    db,
    club,
    event,
    photos: photosRepo(db),
    tick: (/** @type {number} */ ms) => (now += ms),
  };
}

test('create starts an upload with defaults, update changes only what it names', (t) => {
  const { club, event, photos } = setup(t);
  const photo = photos.create({ clubId: club.id, eventId: event.id, kind: 'event' });
  assert.equal(photo.status, 'uploading');
  assert.equal(photo.caption, '');
  assert.equal(photo.displayFile, null);
  assert.equal(photo.createdAt, 1_000_000);

  const changed = photos.update(photo.id, {
    status: 'waiting',
    displayFile: `${event.id}/x-d.jpg`,
    width: 2048,
    // Ignored: the owner and kind never change.
    clubId: 999,
    kind: 'vehicle',
  });
  assert.equal(changed?.status, 'waiting');
  assert.equal(changed?.width, 2048);
  assert.equal(changed?.clubId, club.id);
  assert.equal(changed?.kind, 'event');
});

test('listByEvent filters by kind and status, newest first', (t) => {
  const { club, event, photos, tick } = setup(t);
  const a = photos.create({
    clubId: club.id,
    eventId: event.id,
    kind: 'event',
    status: 'approved',
  });
  tick(10);
  const b = photos.create({ clubId: club.id, eventId: event.id, kind: 'event', status: 'waiting' });
  tick(10);
  const c = photos.create({
    clubId: club.id,
    eventId: event.id,
    kind: 'vehicle',
    status: 'approved',
  });
  assert.deepEqual(
    photos.listByEvent(event.id).map((p) => p.id),
    [c.id, b.id, a.id],
  );
  assert.deepEqual(
    photos.listByEvent(event.id, { kind: 'event', statuses: ['approved'] }).map((p) => p.id),
    [a.id],
  );
});

test('stale rows by status, file list and totals', (t) => {
  const { club, event, photos, tick } = setup(t);
  const rejected = photos.create({ clubId: club.id, eventId: event.id, kind: 'event' });
  photos.update(rejected.id, {
    status: 'rejected',
    reviewedAt: 1_000_000,
    displayFile: 'd',
    displayBytes: 500,
    thumbFile: 't',
    thumbBytes: 40,
    originalFile: 'o',
    originalBytes: 4000,
  });
  tick(100);
  assert.deepEqual(
    photos.listStaleWithStatus('rejected', 1_000_050).map((p) => p.id),
    [rejected.id],
  );
  assert.deepEqual(photos.listStaleWithStatus('rejected', 999_999), []);
  assert.deepEqual([...photos.allFiles()].sort(), ['d', 'o', 't']);
  assert.deepEqual(photos.storageTotals(), { photos: 1, display: 500, thumb: 40, original: 4000 });
  // An original cleared after reaching live no longer counts.
  photos.update(rejected.id, { originalFile: null });
  assert.equal(photos.storageTotals().original, 0);
});

test('deleting an event deletes its photos', (t) => {
  const { db, club, event, photos } = setup(t);
  photos.create({ clubId: club.id, eventId: event.id, kind: 'event' });
  eventsRepo(db).remove(event.id);
  assert.deepEqual(photos.listByEvent(event.id), []);
});
