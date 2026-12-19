// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COMBINED_FIELDS,
  NUMBERS_MAX_CLASSES,
  NUMBERS_MAX_HEATS,
  numbersData,
  participantData,
  photoData,
  RESULT_FIELDS,
  runData,
  sharesStats,
} from '../../../src/domain/sync/wire.js';

test('an entry goes out with results-sheet fields only, whatever else it holds', () => {
  const entry = {
    id: 7,
    eventId: 1,
    memberId: 3,
    firstName: 'Ada',
    lastName: 'Lovelace',
    carNumber: '12',
    carYear: 1999,
    carMake: 'Mazda',
    carModel: 'Miata',
    carColor: 'red',
    className: 'ES',
    paxClass: '',
    paxIndexE4: 8170,
    isLadies: true,
    isFun: false,
    isRookie: false,
    runGroupId: 2,
    paid: true,
    notes: 'owes $40',
    externalId: 'msr-1',
    techNote: 'loose battery',
  };
  const data = participantData(entry, { bestMs: 45_123, rankClass: 1 });
  assert.deepEqual(
    Object.keys(data).sort(),
    [
      'firstName',
      'lastName',
      'carNumber',
      'carYear',
      'carMake',
      'carModel',
      'carColor',
      'className',
      'paxClass',
      'paxIndexE4',
      'isLadies',
      'isFun',
      'isRookie',
      'runGroupId',
      ...RESULT_FIELDS,
    ].sort(),
  );
  assert.equal(data.bestMs, 45_123);
  assert.equal(data.rankPax, 0, 'missing results are 0, as stored');
});

test('a run copies its splits and cone hits instead of sharing them', () => {
  const run = {
    id: 1,
    eventId: 1,
    participantId: 7,
    runNumber: 3,
    driverRunNumber: 2,
    session: 1,
    runGroupId: null,
    status: /** @type {const} */ ('F'),
    rawMs: 45_000,
    cones: 1,
    penalty: '',
    totalMs: 47_000,
    paxMs: 40_279,
    splits: [12_000],
    coneHits: [{ station: 3, cones: 1 }],
    finishedAt: 5,
    rankOverall: 1,
    rankClass: 1,
    rankPax: 1,
    rankOverallChange: 0,
    rankClassChange: 0,
    rankPaxChange: 0,
    timeOffBestMs: 0,
    timeOffPaxMs: 0,
  };
  const data = runData(run);
  assert.equal('eventId' in data, false);
  assert.equal('id' in data, false);
  assert.notEqual(data.splits, run.splits);
  assert.notEqual(data.coneHits[0], run.coneHits[0]);
  assert.deepEqual(data.coneHits, run.coneHits);
});

test('a day 2 entry adds only the listed combined fields and its day bests (P14.7)', () => {
  const entry = {
    firstName: 'Ada',
    lastName: 'L',
    carNumber: '1',
    carYear: null,
    carMake: '',
    carModel: '',
    carColor: '',
    className: 'SS',
    paxClass: '',
    paxIndexE4: 8000,
    isLadies: false,
    isFun: false,
    isRookie: false,
    runGroupId: null,
  };
  const combined = /** @type {any} */ ({
    combinedMs: 95_000,
    rankCombinedOverall: 1,
    dayBestsMs: [50_000, 45_000],
    dayBestsPaxMs: [40_000, 36_000],
    memberId: 3,
    previousDayParticipantId: 9,
  });
  const data = participantData({ ...entry, previousDayParticipantId: 7 }, {}, combined);
  const keys = Object.keys(data);
  for (const f of COMBINED_FIELDS) assert.ok(keys.includes(f), f);
  assert.equal(data.combinedMs, 95_000);
  assert.equal(data.combinedPaxMs, 0);
  assert.deepEqual(data.dayBestMs, [50_000, 45_000]);
  assert.deepEqual(data.dayBestPaxMs, [40_000, 36_000]);
  assert.equal(
    data.previousDayId,
    7,
    "the entry's own link to the day before, not the combined one",
  );
  assert.equal(participantData(entry, {}, {}).previousDayId, null, 'null when not linked');
  for (const leak of ['memberId', 'previousDayParticipantId', 'dayBestsMs']) {
    assert.equal(leak in data, false, leak);
  }
  assert.equal('combinedMs' in participantData(entry, {}), false, 'no combined fields off day 2+');
  assert.equal(
    'previousDayId' in participantData({ ...entry, previousDayParticipantId: 7 }, {}),
    false,
    'no day link off day 2+',
  );
});

test('a photo goes to live only when the club shows it there (P13.7)', () => {
  const settings = { enabled: true, liveEvent: true, liveVehicle: false, sendToLive: 'idle' };
  const photo = {
    id: 7,
    kind: /** @type {const} */ ('event'),
    status: 'approved',
    participantId: null,
    sha256: 'a'.repeat(64),
    thumbSha256: 'b'.repeat(64),
    width: 2048,
    height: 1365,
    caption: 'Turn 3',
    credit: 'Sam',
    takenAt: 1000,
    uploadSession: 'secret',
  };
  const tags = [
    { id: 1, photoOptOut: false },
    { id: 2, photoOptOut: true },
  ];
  assert.deepEqual(photoData(photo, { settings, tags, entry: null }), {
    photoKind: 'event',
    sha256: 'a'.repeat(64),
    thumbSha256: 'b'.repeat(64),
    width: 2048,
    height: 1365,
    caption: 'Turn 3',
    credit: 'Sam',
    takenAt: 1000,
    participantIds: [1],
  });
  const none = { settings, tags, entry: null };
  for (const status of ['waiting', 'hidden', 'rejected', 'uploading']) {
    assert.equal(photoData({ ...photo, status }, none), null, status);
  }
  assert.equal(photoData({ ...photo, thumbSha256: null }, none), null);
  for (const change of [{ enabled: false }, { liveEvent: false }, { sendToLive: 'never' }]) {
    assert.equal(photoData(photo, { ...none, settings: { ...settings, ...change } }), null);
  }

  const car = { ...photo, id: 8, kind: /** @type {const} */ ('vehicle'), participantId: 3 };
  const entry = { id: 3, photoOptOut: false, vehiclePhotoId: 8 };
  const withCars = { ...settings, liveVehicle: true };
  assert.equal(photoData(car, { settings, tags: [], entry }), null, 'car photos off live');
  const sent = photoData(car, { settings: withCars, tags: [], entry });
  assert.deepEqual(sent?.participantIds, [3]);
  assert.equal(sent?.caption, '');
  assert.equal(sent?.credit, '');
  const ctx = { settings: withCars, tags: [] };
  assert.equal(photoData(car, { ...ctx, entry: { ...entry, photoOptOut: true } }), null);
  assert.equal(photoData(car, { ...ctx, entry: { ...entry, vehiclePhotoId: 9 } }), null);
  assert.equal(photoData(car, { ...ctx, entry: null }), null);
  assert.equal(photoData({ ...car, status: 'hidden' }, { ...ctx, entry }), null);
});

test('numbersData keeps counts only, capped, and does not change its input (phase-18 P18.7)', () => {
  const report = {
    people: {
      entries: 3,
      drivers: 3,
      firstTimers: 1,
      paid: 2,
      checkedIn: 3,
      classes: Array.from({ length: 120 }, (_, i) => ({ name: `C${i}`, count: 1 })),
      noRunsList: [{ id: 1, name: 'Ada Lovelace', carNumber: '1', className: 'SS' }],
      firstTimerList: [{ id: 2, name: 'Bea Smith', carNumber: '2', className: 'SS' }],
    },
    runs: {
      runs: 9,
      cones: 4,
      dnfs: 1,
      reruns: 2,
      coneKiller: { entry: { name: 'Ada' }, count: 3 },
    },
    flow: {
      runsPerHour: 120,
      heats: Array.from({ length: 25 }, (_, i) => ({
        session: i + 1,
        runs: 3,
        runsPerHour: 100,
        gaps: [{ before: { name: 'Ada' } }],
        finishes: [1, 2],
      })),
    },
  };
  const before = structuredClone(report);
  const out = numbersData(report);
  assert.deepEqual(report, before);
  assert.deepEqual(Object.keys(out).sort(), [
    'classes',
    'cones',
    'dnfs',
    'drivers',
    'entries',
    'firstTimers',
    'heats',
    'reruns',
    'runs',
    'runsPerHour',
  ]);
  assert.equal(out.classes.length, NUMBERS_MAX_CLASSES);
  assert.equal(out.heats.length, NUMBERS_MAX_HEATS);
  assert.deepEqual(out.heats[0], { session: 1, runs: 3, runsPerHour: 100 });
  assert.ok(!JSON.stringify(out).includes('Ada'));
  assert.equal(sharesStats({ settings: {} }), false);
  assert.equal(sharesStats({ settings: { shareStatsOnLive: true } }), true);
});
