// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import {
  createdIds,
  NOT_RECORDED_ROUTES,
  RECORDED_ROUTES,
  recordedRoute,
} from '../../src/api/recordInputs.js';
import { hashPassword } from '../../src/auth/password.js';
import { clubsRepo } from '../../src/db/repos/clubs.js';
import { settingsRepo } from '../../src/db/repos/settings.js';
import { changesetTables } from '../../src/domain/recording/changeset.js';
import { checkpoint } from '../../src/domain/recording/digest.js';
import { createHub } from '../../src/realtime/hub.js';
import { createRecordingService, localDate } from '../../src/services/recording.js';
import { createTimingService } from '../../src/services/timing.js';
import {
  aClub,
  aMember,
  anEvent,
  aSeason,
  aUser,
  someClasses,
  TEST_HASH_PARAMS,
} from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { testDb } from '../helpers/db.js';
import { startTestServer } from '../helpers/server.js';
import { tempDir } from '../helpers/tmp.js';

const PASSWORD = 'a long test password';
const NEW_PASSWORD = 'another long test password';

/** @param {import('node:test').TestContext} t */
async function setup(t, { date = localDate(Date.now()) } = {}) {
  const { url, running, dataDir } = await startTestServer(t, { env: { AXTIME_RATE_LIMIT: '0' } });
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  const season = aSeason(db, club.id);
  someClasses(db, season.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id }, { name: 'Today', date });
  const other = aClub(db, { shortName: 'away' });
  const otherSeason = aSeason(db, other.id);
  someClasses(db, otherSeason.id);
  const otherEvent = anEvent(db, { clubId: other.id, seasonId: otherSeason.id }, { date });
  const ada = aMember(db, club.id, { firstName: 'Ada', lastName: 'Lane' });
  const walkup = aMember(db, club.id, { firstName: 'Walk', lastName: 'Up' });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: club.id, username: 'admin', role: 'club_admin', passwordHash });
  aUser(db, { clubId: other.id, username: 'awayadmin', role: 'club_admin', passwordHash });
  aUser(db, { clubId: club.id, username: 'keeper', role: 'time_keeper', passwordHash });
  aUser(db, { clubId: club.id, username: 'registrar', role: 'registrar', passwordHash });
  /** @param {string} username */
  const loginAs = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  return { url, running, dataDir, db, club, event, other, otherEvent, ada, walkup, loginAs };
}

/** Waits for the event's finished recording and reads it. */
async function readRecording(/** @type {any} */ running, /** @type {number} */ eventId) {
  for (let i = 0; i < 100; i++) {
    const file = running.recorder.list().find((/** @type {any} */ f) => f.eventId === eventId);
    if (file) {
      const zip = unzipSync(
        readFileSync(path.join(running.config.dataDir, 'recordings', file.name)),
      );
      const text = new TextDecoder().decode(zip['inputs.jsonl']);
      return {
        file,
        zip,
        text,
        manifest: JSON.parse(new TextDecoder().decode(zip['manifest.json'])),
        inputs: text
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
        end: zip['end.json'] ? JSON.parse(new TextDecoder().decode(zip['end.json'])) : null,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('no recording');
}

test('every write route is either recorded or listed as not recorded', async (t) => {
  const { running } = await startTestServer(t);
  /** @type {Set<string>} */
  const routes = new Set();
  /** @param {any[]} stack */
  const walk = (stack) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const m of Object.keys(layer.route.methods)) {
          if (['post', 'put', 'patch', 'delete'].includes(m)) {
            routes.add(`${m.toUpperCase()} ${layer.route.path}`);
          }
        }
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk(/** @type {any} */ (running.app).router.stack);
  const both = RECORDED_ROUTES.filter((r) => NOT_RECORDED_ROUTES.includes(r));
  assert.deepEqual(both, [], 'a route is in both lists');
  const unlisted = [...routes].filter(
    (r) => !RECORDED_ROUTES.includes(r) && !NOT_RECORDED_ROUTES.includes(r),
  );
  assert.deepEqual(unlisted, [], 'add new write routes to RECORDED_ROUTES or NOT_RECORDED_ROUTES');
  const stale = [...RECORDED_ROUTES, ...NOT_RECORDED_ROUTES].filter((r) => !routes.has(r));
  assert.deepEqual(stale, [], 'listed routes that no longer exist');
});

test('routes match as Express matches them, and created ids are read from responses', () => {
  assert.equal(recordedRoute('PUT', '/runs/42/cones'), '/runs/:id/cones');
  assert.equal(recordedRoute('PUT', '/Runs/42/Cones/'), '/runs/:id/cones');
  assert.equal(recordedRoute('POST', '/runs/42/cones'), null);
  assert.equal(recordedRoute('POST', '/auth/login'), null);
  assert.deepEqual(createdIds({ participant: { id: 5 }, id: 2, items: [{ id: 1 }], ok: true }), {
    participant: 5,
    id: 2,
  });
  assert.deepEqual(createdIds(null), {});
});

test('a scripted event day is recorded in commit order, with no secrets', async (t) => {
  const { url, running, db, event, otherEvent, ada, walkup, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  const keeper = await loginAs('keeper');
  const registrar = await loginAs('registrar');
  const away = await loginAs('awayadmin');

  // Registration: an entry, a walk-up from the member list, check-in.
  const one = await admin.post(`/events/${event.id}/participants`, {
    memberId: ada.id,
    carNumber: '1',
    className: 'SS',
  });
  assert.equal(one.status, 201, JSON.stringify(one.body));
  const two = await registrar.post(`/events/${event.id}/participants`, {
    memberId: walkup.id,
    carNumber: '2',
    className: 'STR',
  });
  assert.equal(two.status, 201);
  const oneId = one.body.participant.id;
  assert.equal(
    (await registrar.post(`/participants/${oneId}/check-in`, { value: true })).status,
    200,
  );
  // A refused write is kept too, so a replay can check it is still refused.
  assert.equal((await registrar.post(`/events/${event.id}/finish`, { rawMs: 1 })).status, 403);

  // Timing: two clean runs, cones, a DNF, a reset finish.
  const run = async (/** @type {string} */ car, /** @type {number} */ rawMs) => {
    assert.equal((await keeper.post(`/events/${event.id}/queue`, { carNumber: car })).status, 201);
    const done = await keeper.post(`/events/${event.id}/finish`, { rawMs });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return done.body.matchedRunId;
  };
  await run('1', 45000);
  const second = await run('2', 47000);
  assert.equal((await keeper.put(`/runs/${second}/cones`, { station: 1, cones: 1 })).status, 200);
  const third = await run('1', 44000);
  assert.equal((await keeper.patch(`/runs/${third}`, { penalty: 'dnf' })).status, 200);
  assert.equal((await keeper.post(`/events/${event.id}/reset-finish`, {})).status, 200);

  // Not recorded as themselves: a password change and a PIN sign-in.
  assert.equal(
    (await keeper.post('/auth/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }))
      .status,
    200,
  );
  const pins = await admin.post(`/events/${event.id}/worker-pins`, {
    roles: ['cone_counter'],
    expiresAt: Date.now() + 60 * 60 * 1000,
  });
  assert.equal(pins.status, 201);
  const pin = pins.body.items[0].pin;
  assert.equal(
    (await apiClient(url).post(`/events/${event.id}/worker-login`, { role: 'cone_counter', pin }))
      .status,
    200,
  );
  // Another club's event day is its own business.
  assert.equal(
    (await away.patch(`/events/${otherEvent.id}`, { locationName: 'Elsewhere' })).status,
    200,
  );
  // A background job's writes to this computer's settings never reach a recording.
  settingsRepo(db).set('sync.epoch', 'planted-epoch');
  // A write no request made (a background job, an MSR sync): a `change` input.
  assert.equal(
    running.timing.apply(event.id, 'queueAdd', { carNumber: '2', session: 1 }, { actor: null }).ok,
    true,
  );
  await running.recorder.flush();

  // Settling the results ends the recording.
  assert.equal((await admin.patch(`/events/${event.id}`, { resultsSettled: true })).status, 200);
  const rec = await readRecording(running, event.id);

  assert.equal(rec.manifest.stoppedBy, 'settled');
  assert.equal(rec.manifest.eventId, event.id);
  assert.equal(rec.manifest.anonymized, false);
  assert.ok(rec.zip['start.db'].length > 0);
  assert.deepEqual(
    rec.inputs.map((i) => i.seq),
    rec.inputs.map((_, i) => i + 1),
  );
  const summary = rec.inputs.map((i) =>
    i.kind === 'request' ? `${i.method} ${i.route} ${i.status}` : i.kind,
  );
  assert.deepEqual(summary, [
    'POST /events/:id/participants 201',
    'POST /events/:id/participants 201',
    'POST /participants/:id/check-in 200',
    'POST /events/:id/finish 403',
    'POST /events/:id/queue 201',
    'POST /events/:id/finish 200',
    'POST /events/:id/queue 201',
    'POST /events/:id/finish 200',
    'PUT /runs/:id/cones 200',
    'POST /events/:id/queue 201',
    'POST /events/:id/finish 200',
    'PATCH /runs/:id 200',
    'POST /events/:id/reset-finish 200',
    'change',
    'PATCH /events/:id 200',
  ]);
  const change = rec.inputs.find((i) => i.kind === 'change');
  assert.deepEqual(
    changesetTables(new Uint8Array(Buffer.from(change.changeset, 'base64'))).map((p) => p.table),
    // The queued run, and the event's data counter its trigger moved.
    ['runs', 'events'],
  );
  const first = rec.inputs[0];
  assert.equal(first.actor.kind, 'user');
  assert.deepEqual(first.params, { id: String(event.id) });
  assert.equal(first.body.carNumber, '1');
  assert.equal(first.created.participant, oneId);
  assert.equal(rec.inputs[3].actor.role, 'registrar');

  // Checkpoints: unchanged by a refusal, moved by a finish, the last one is end.json's.
  assert.equal(rec.inputs[3].check, rec.inputs[2].check);
  assert.notEqual(rec.inputs[5].check, rec.inputs[4].check);
  assert.equal(rec.inputs.at(-1).check, checkpoint(rec.end));
  assert.deepEqual(Object.keys(rec.end.entries).sort(), ['1 SS', '2 STR']);

  // Nothing secret, and nothing of the other club.
  for (const secret of [
    PASSWORD,
    NEW_PASSWORD,
    pin,
    admin.cookie,
    'Elsewhere',
    'axt_sid',
    'planted-epoch',
  ]) {
    assert.equal(rec.text.includes(String(secret)), false, `found ${secret}`);
  }
  assert.equal(running.recorder.isRecording(event.id), false);
  // The other club's event day is recorded on its own.
  assert.equal(running.recorder.isRecording(otherEvent.id), true);
  await running.recorder.stop();
  const otherRec = await readRecording(running, otherEvent.id);
  // The background write was the home club's: its rows never reach the other club's recording.
  assert.deepEqual(
    otherRec.inputs.map((i) => i.route ?? i.kind),
    ['/events/:id'],
  );
});

test('nothing is recorded when the club or event switch is off, or on another day', async (t) => {
  const { url, running, db, club, event, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  const keeper = await loginAs('keeper');

  // Nobody signed in can't start a recording.
  assert.equal((await apiClient(url).post(`/events/${event.id}/finish`, { rawMs: 1 })).status, 401);
  assert.equal(running.recorder.isRecording(event.id), false);
  assert.equal((await admin.patch(`/events/${event.id}`, { recording: 'bogus' })).status, 400);
  assert.equal((await keeper.patch(`/events/${event.id}`, { recording: 'off' })).status, 403);
  assert.equal((await admin.patch(`/events/${event.id}`, { recording: 'off' })).status, 200);
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.equal(running.recorder.isRecording(event.id), false);

  assert.equal((await admin.patch(`/events/${event.id}`, { recording: 'club' })).status, 200);
  assert.equal((await admin.patch(`/clubs/${club.id}`, { recordEventDays: false })).status, 200);
  assert.equal(clubsRepo(db).getById(club.id)?.settings.recordEventDays, false);
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.equal(running.recorder.isRecording(event.id), false);

  assert.equal((await admin.patch(`/clubs/${club.id}`, { recordEventDays: true })).status, 200);
  assert.equal((await admin.patch(`/events/${event.id}`, { date: '2001-01-01' })).status, 200);
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.equal(running.recorder.isRecording(event.id), false);
  assert.deepEqual(running.recorder.list(), []);
});

test('switching recording off mid-day throws it away, as does deleting the event', async (t) => {
  const { running, club, event, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  const keeper = await loginAs('keeper');
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.equal(running.recorder.isRecording(event.id), true);
  const off = await admin.patch(`/events/${event.id}`, { recording: 'off' });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.equal(running.recorder.isRecording(event.id), false);
  // The club switch does the same.
  assert.equal((await admin.patch(`/events/${event.id}`, { recording: 'club' })).status, 200);
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.equal(running.recorder.isRecording(event.id), true);
  assert.equal((await admin.patch(`/clubs/${club.id}`, { recordEventDays: false })).status, 200);
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.equal(running.recorder.isRecording(event.id), false);
  await running.recorder.stop();
  assert.deepEqual(running.recorder.list(), []);
  assert.equal(running.recorder.status().recording.length, 0);

  assert.equal((await admin.patch(`/clubs/${club.id}`, { recordEventDays: true })).status, 200);
  await running.recorder.start();
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  await running.recorder.stop();
  assert.equal(running.recorder.list().length, 1);
  assert.equal((await admin.del(`/events/${event.id}?confirm=Today`)).status, 204);
  assert.deepEqual(running.recorder.list(), []);
});

test('an import records the ids of the rows it added, for a replay to map', async (t) => {
  const { running, db, event, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  const csv = ['First Name,Last Name,Car Number,Class', 'Pat,Driver,8,SS', 'Sam,Driver,9,STR'].join(
    '\n',
  );
  const imported = await admin.post(`/events/${event.id}/participants/import?mode=apply`, { csv });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  await running.recorder.stop();
  const { inputs } = await readRecording(running, event.id);
  const input = inputs.find((i) => i.route === '/events/:id/participants/import');
  const ids = db
    .prepare('SELECT id FROM participants WHERE event_id = ? ORDER BY id')
    .all(event.id)
    .map((r) => Number(r.id));
  assert.deepEqual(input.inserted.participants, ids);
  assert.equal(input.inserted.participants.length, 2);
});

test('a request still on its way when the recording stops counts, checkpoint and all', async (t) => {
  const { running, event, ada, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  const entry = await admin.post(`/events/${event.id}/participants`, {
    memberId: ada.id,
    carNumber: '1',
    className: 'SS',
  });
  assert.equal(entry.status, 201);
  await running.recorder.runRequest({ eventId: event.id }, async (ctx) => {
    // Another write moves the event to another day, which stops the recording; this request
    // is still on its way, so the recording waits for it.
    assert.equal((await admin.patch(`/events/${event.id}`, { date: '2001-01-01' })).status, 200);
    assert.equal(running.recorder.isRecording(event.id), false);
    const queued = running.timing.apply(
      event.id,
      'queueAdd',
      { carNumber: '1', session: 1 },
      { actor: null },
    );
    assert.equal(queued.ok, true);
    await new Promise((resolve) => setImmediate(resolve));
    running.recorder.finishRequest(ctx, {
      at: Date.now(),
      actor: null,
      method: 'POST',
      route: '/events/:id/queue',
      params: { id: String(event.id) },
      body: { carNumber: '1' },
      status: 201,
      created: {},
    });
  });
  const { inputs, end } = await readRecording(running, event.id);
  const last = inputs.at(-1);
  assert.equal(last.route, '/events/:id/queue');
  assert.equal(last.check, checkpoint(end));
});

test('a disk problem stops the recording, never the timing', async (t) => {
  const { running, dataDir, event, loginAs } = await setup(t);
  const keeper = await loginAs('keeper');
  assert.equal((await keeper.post(`/events/${event.id}/queue`, { carNumber: '9' })).status, 404);
  const [{ name }] = running.recorder.status().recording;
  // The folder being written to disappears (a pulled drive, a full disk).
  rmSync(path.join(dataDir, 'recordings', `${name}.part`), { recursive: true, force: true });
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  await running.recorder.flush();
  assert.match(String(running.recorder.status().problem), /stopped/);
  assert.equal(running.recorder.isRecording(event.id), false);
  const finish = await keeper.post(`/events/${event.id}/finish`, { rawMs: 46000 });
  assert.equal(finish.status, 200);
  // Not started again the same day, so a broken disk isn't hammered.
  assert.equal(running.recorder.isRecording(event.id), false);
});

test('timer bytes are a timer input of the live event, with what they caused', async (t) => {
  const { running, event, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  assert.equal((await admin.post(`/events/${event.id}/live`, {})).status, 200);
  running.recorder.timerBytes(
    { device: 'jacircuits-chrono', baud: 9600, eventId: event.id },
    new Uint8Array([1, 2, 3]),
    () => {
      assert.equal(running.timing.start(event.id, { actor: null, source: 'hardware' }).ok, true);
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  await running.recorder.stop();
  const rec = await readRecording(running, event.id);
  const timer = rec.inputs.find((i) => i.kind === 'timer');
  assert.deepEqual(
    { device: timer.device, baud: timer.baud, bytes: timer.bytes },
    { device: 'jacircuits-chrono', baud: 9600, bytes: 'AQID' },
  );
  // Its start is part of it, not a separate change.
  assert.equal(rec.inputs.filter((i) => i.kind === 'change').length, 0);
  assert.equal(rec.end.onCourse, 0);
});

test("switching off also removes the day's earlier parts, with or without one going on", async (t) => {
  const { running, club, event, loginAs } = await setup(t);
  const admin = await loginAs('admin');
  const keeper = await loginAs('keeper');
  const dir = path.join(running.config.dataDir, 'recordings');
  // Another day's recording of the event stays.
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `event-${event.id}-2026-01-01.axtrec`), 'x');
  // A part packed before a restore, and the part going on now.
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  await running.recorder.pause();
  running.recorder.resume();
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 46000 });
  assert.equal(running.recorder.isRecording(event.id), true);
  assert.equal(running.recorder.list().length, 2);
  assert.equal((await admin.patch(`/events/${event.id}`, { recording: 'off' })).status, 200);
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.equal(running.recorder.isRecording(event.id), false);
  assert.deepEqual(
    running.recorder.list().map((/** @type {any} */ f) => f.date),
    ['2026-01-01'],
  );

  // Packed by a restart, nothing going on when the club switch goes off: removed at the next input.
  assert.equal((await admin.patch(`/events/${event.id}`, { recording: 'club' })).status, 200);
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  await running.recorder.stop();
  await running.recorder.start();
  assert.equal(running.recorder.list().length, 2);
  assert.equal((await admin.patch(`/clubs/${club.id}`, { recordEventDays: false })).status, 200);
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  assert.deepEqual(
    running.recorder.list().map((/** @type {any} */ f) => f.date),
    ['2026-01-01'],
  );
});

test('a restore ends the recording, and recording picks up again after it', async (t) => {
  const { running, event, loginAs } = await setup(t);
  const keeper = await loginAs('keeper');
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 45000 });
  await running.recorder.pause();
  const rec = await readRecording(running, event.id);
  assert.equal(rec.manifest.stoppedBy, 'restore');
  running.recorder.resume();
  await keeper.post(`/events/${event.id}/finish`, { rawMs: 46000 });
  assert.equal(running.recorder.isRecording(event.id), true);
  await running.recorder.stop();
  const parts = running.recorder
    .list()
    .map((/** @type {any} */ f) => f.name)
    .sort();
  assert.equal(parts.length, 2);
  const second = /** @type {string} */ (parts.find((n) => n.endsWith('-2.axtrec')));
  assert.ok(second);
  // The second part's finish commits and counts towards its own input.
  const zip = unzipSync(readFileSync(path.join(running.config.dataDir, 'recordings', second)));
  const inputs = new TextDecoder()
    .decode(zip['inputs.jsonl'])
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    inputs.map((i) => i.kind),
    ['request'],
  );
});

test('old recordings beyond the keep limit go, and unfinished ones are packed on start', async (t) => {
  const db = testDb(t);
  const dataDir = tempDir(t);
  const dir = path.join(dataDir, 'recordings');
  mkdirSync(dir);
  for (const n of [1, 2, 3]) {
    writeFileSync(path.join(dir, `event-${n}-2026-05-0${n}.axtrec`), 'x');
  }
  mkdirSync(path.join(dir, 'event-4-2026-05-04.part'));
  writeFileSync(path.join(dir, 'event-4-2026-05-04.part', 'inputs.jsonl'), '{"seq":1}\n');
  const timing = createTimingService({ db, hub: createHub({ clock: () => 0 }) });
  const recorder = createRecordingService({
    db,
    dataDir,
    version: 'test',
    timing,
    limits: { keep: 2 },
  });
  await recorder.start();
  t.after(() => recorder.stop());
  const names = recorder.list().map((f) => f.name);
  assert.equal(names.length, 2);
  assert.ok(names.includes('event-4-2026-05-04.axtrec'));
  assert.equal(existsSync(path.join(dir, 'event-4-2026-05-04.part')), false);
  const zip = unzipSync(readFileSync(path.join(dir, 'event-4-2026-05-04.axtrec')));
  assert.equal(JSON.parse(new TextDecoder().decode(zip['manifest.json'])).stoppedBy, 'interrupted');
});
