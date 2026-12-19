// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statsRepo } from '../../../src/db/repos/stats.js';
import { aClub, aMember, anEvent, aParticipant, aSeason } from '../../builders.js';
import { testDb } from '../../helpers/db.js';

test('earlier: members and names seen at the club before this event', (t) => {
  const db = testDb(t);
  const club = aClub(db);
  const other = aClub(db);
  const season = aSeason(db, club.id);
  const otherSeason = aSeason(db, other.id);
  const [m1, m2, m3] = [aMember(db, club.id), aMember(db, club.id), aMember(db, club.id)];
  const at = (/** @type {string} */ date) =>
    anEvent(db, { clubId: club.id, seasonId: season.id }, { date });

  const before = at('2026-04-04');
  aParticipant(db, before.id, { memberId: m1.id, firstName: 'One', lastName: 'Member' });
  aParticipant(db, before.id, { firstName: ' Walk ', lastName: 'UP' });
  aParticipant(db, before.id, { firstName: 'Ghost', lastName: 'Car', isPlaceholder: true });
  // Same day, made earlier: counts as before.
  const sameDayFirst = at('2026-05-02');
  aParticipant(db, sameDayFirst.id, { memberId: m2.id, firstName: 'Linked', lastName: 'Later' });
  const event = at('2026-05-02');
  // After: doesn't count.
  const after = at('2026-06-06');
  aParticipant(db, after.id, { memberId: m3.id });
  aParticipant(db, after.id, { firstName: 'Future', lastName: 'Walkup' });
  // Another club's entry: doesn't count.
  const away = anEvent(db, { clubId: other.id, seasonId: otherSeason.id }, { date: '2026-01-01' });
  aParticipant(db, away.id, { firstName: 'Away', lastName: 'Driver' });

  const seen = statsRepo(db).earlier(
    { clubId: club.id, eventId: event.id, date: event.date },
    {
      memberIds: [m1.id, m2.id, m3.id],
      names: ['walk|up', 'linked|later', 'ghost|car', 'future|walkup', 'away|driver'],
    },
  );
  assert.deepEqual(seen.memberIds, [m1.id, m2.id]);
  assert.deepEqual(seen.names, ['walk|up', 'linked|later']);
  assert.deepEqual(seen.unlinkedNames, ['walk|up']);
  assert.deepEqual(
    statsRepo(db).earlier(
      { clubId: club.id, eventId: event.id, date: event.date },
      { memberIds: [], names: [] },
    ),
    { memberIds: [], names: [], unlinkedNames: [] },
  );
});

test('entries leave placeholders out; membership by the event date', (t) => {
  const db = testDb(t);
  const club = aClub(db);
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: '2026-05-02' });
  const current = aMember(db, club.id, { isMember: true, membershipExpiresOn: '2026-12-31' });
  const lapsed = aMember(db, club.id, { isMember: true, membershipExpiresOn: '2026-04-30' });
  const open = aMember(db, club.id, { isMember: true });
  const notMember = aMember(db, club.id, { isMember: false });
  for (const m of [current, lapsed, open, notMember])
    aParticipant(db, event.id, { memberId: m.id });
  aParticipant(db, event.id, { isPlaceholder: true });
  const entries = statsRepo(db).entries(event.id);
  assert.deepEqual(
    entries.map((e) => e.isMember),
    [true, false, true, false],
  );
});
