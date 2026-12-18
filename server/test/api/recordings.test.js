// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { hashPassword } from '../../src/auth/password.js';
import { syncRepo } from '../../src/db/repos/sync.js';
import { startServer } from '../../src/index.js';
import { localDate } from '../../src/services/recording.js';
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
import { keepIdleConnections } from '../helpers/http.js';
import { removeWhenFree } from '../helpers/tmp.js';

const PASSWORD = 'a long test password';

/**
 * A fake live.axti.me that takes captures and keeps what it got.
 * @param {import('node:test').TestContext} t
 */
async function fakeLive(t) {
  /** @type {{ headers: import('node:http').IncomingHttpHeaders, body: Buffer }[]} */
  const received = [];
  const live = createServer((req, res) => {
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ receipt: 'CAP-REC0-0001', receivedAt: 'now', size: 1 }));
    });
  });
  await new Promise((resolve) => live.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => live.close());
  const address = /** @type {import('node:net').AddressInfo} */ (live.address());
  return { url: `http://127.0.0.1:${address.port}`, received };
}

/** @param {import('node:test').TestContext} t */
async function start(t) {
  const live = await fakeLive(t);
  const dataDir = mkdtempSync(path.join(tmpdir(), 'axtime-recordings-api-'));
  const running = await startServer({
    env: {
      AXTIME_DATA_DIR: dataDir,
      AXTIME_PORT: '0',
      AXTIME_HOST: '127.0.0.1',
      AXTIME_RATE_LIMIT: '0',
      AXTIME_LIVE_URL: live.url,
    },
    stdout: null,
  });
  keepIdleConnections(running.server);
  t.after(async () => {
    await running.stop();
    removeWhenFree(dataDir);
  });
  const url = `http://127.0.0.1:${running.port}`;
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  const other = aClub(db, { shortName: 'away' });
  const season = aSeason(db, club.id);
  someClasses(db, season.id);
  const event = anEvent(
    db,
    { clubId: club.id, seasonId: season.id },
    { date: localDate(Date.now()), name: 'Today' },
  );
  const ada = aMember(db, club.id, {
    firstName: 'Ada',
    lastName: 'Lane',
    email: 'ada@example.test',
  });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: null, username: 'owner', role: 'owner', passwordHash });
  aUser(db, { clubId: club.id, username: 'keeper', role: 'time_keeper', passwordHash });
  aUser(db, { clubId: other.id, username: 'away', role: 'club_admin', passwordHash });
  /** @param {string} username */
  const login = async (username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  return { running, url, db, event, ada, live, login };
}

test('the event page lists, notes, downloads and sends a recording, for the club’s admins only', async (t) => {
  const { running, url, db, event, ada, live, login } = await start(t);
  const owner = await login('owner');
  const keeper = await login('keeper');
  const away = await login('away');
  const base = `/events/${event.id}/recordings`;

  // Nothing yet: no recording until the day's first write.
  const empty = await owner.get(base);
  assert.equal(empty.status, 200);
  assert.equal(empty.body.recording, null);
  assert.deepEqual(empty.body.files, []);
  assert.equal(empty.body.clubRecords, true);
  assert.equal(empty.body.eventRecords, true);
  // Not paired with live.axti.me yet: Download and email instead.
  assert.equal(empty.body.canSend, false);
  assert.equal(empty.body.cannotSend, 'not-paired');
  assert.match(empty.body.consentText, /anonymized/);
  assert.equal((await owner.post(`${base}/marks`, { text: 'Start' })).status, 409);

  assert.equal(
    (
      await owner.post(`/events/${event.id}/participants`, {
        memberId: ada.id,
        carNumber: '1',
        className: 'SS',
        notes: 'pays later',
      })
    ).status,
    201,
  );
  const listed = await owner.get(base);
  assert.ok(listed.body.recording, JSON.stringify(listed.body));
  const name = listed.body.recording.name;
  assert.match(name, new RegExp(`^event-${event.id}-\\d{4}-\\d{2}-\\d{2}\\.axtrec$`));

  // Who may: the club's admins (events.manage), not a Time Keeper or another club's admin.
  assert.equal((await keeper.get(base)).status, 403);
  assert.equal((await away.get(base)).status, 403);
  assert.equal((await keeper.post(`${base}/marks`, { text: 'x' })).status, 403);
  assert.equal((await owner.post(`${base}/marks`, { text: '' })).status, 400);
  assert.equal((await owner.post(`${base}/marks`, { text: 'Red flag at 10:14' })).status, 200);

  /** @param {ReturnType<typeof apiClient>} api @param {string} p */
  const get = (api, p) =>
    fetch(`${url}/api/v1${p}`, { headers: api.cookie ? { cookie: String(api.cookie) } : {} });
  // Today's recording while it goes on: the full copy, with the people and the note.
  const full = await get(owner, `${base}/${name}`);
  assert.equal(full.status, 200);
  const fullZip = unzipSync(new Uint8Array(await full.arrayBuffer()));
  const fullManifest = JSON.parse(new TextDecoder().decode(fullZip['manifest.json']));
  assert.equal(fullManifest.stoppedBy, 'in progress');
  assert.equal(fullManifest.anonymized, false);
  assert.match(new TextDecoder().decode(fullZip['inputs.jsonl']), /Red flag at 10:14/);
  assert.equal((await get(keeper, `${base}/${name}`)).status, 403);
  assert.equal((await get(owner, `${base}/event-999-2026-01-01.axtrec`)).status, 404);
  assert.equal((await get(owner, `${base}/..%2Fsecret.axtrec`)).status, 404);

  // The anonymized copy: no names, emails or notes.
  const anon = await get(owner, `${base}/${name}/anonymized`);
  assert.equal(anon.status, 200);
  const anonBytes = new Uint8Array(await anon.arrayBuffer());
  const anonZip = unzipSync(anonBytes);
  assert.equal(JSON.parse(new TextDecoder().decode(anonZip['manifest.json'])).anonymized, true);
  const anonText = [
    Buffer.from(anonZip['start.db']).toString('latin1'),
    new TextDecoder().decode(anonZip['inputs.jsonl']),
  ].join('\n');
  for (const secret of ['Ada', 'Lane', 'ada@example.test', 'pays later', 'Red flag']) {
    assert.ok(!anonText.includes(secret), secret);
  }

  // Send to AXti.me: the anonymized copy only, with the box ticked.
  assert.equal((await owner.post(`${base}/${name}/send`, {})).status, 400);
  assert.equal((await owner.post(`${base}/${name}/send`, { consent: false })).status, 400);
  assert.equal((await keeper.post(`${base}/${name}/send`, { consent: true })).status, 403);
  // Not today's while it goes on: the developers would miss the rest of the day.
  assert.equal((await owner.post(`${base}/${name}/send`, { consent: true })).status, 409);
  assert.equal(live.received.length, 0);
  await running.recorder.stop();
  const unpaired = await owner.post(`${base}/${name}/send`, { consent: true });
  assert.equal(unpaired.status, 409);
  assert.match(unpaired.body.error.message, /captures@axti\.me/);
  const draft = (await owner.get(base)).body.files[0].email;
  assert.equal(draft.to, 'captures@axti.me');
  assert.match(draft.subject, /-anonymized\.axtrec$/);
  assert.equal(live.received.length, 0);
  syncRepo(db).setClubKey(event.clubId, 'club-key-1');
  assert.equal((await owner.get(base)).body.canSend, true);
  const sent = await owner.post(`${base}/${name}/send`, { consent: true, club: 'Home club' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.id, 'CAP-REC0-0001');
  const got = live.received[0];
  assert.equal(got.headers['x-capture-mode'], 'recording');
  assert.equal(got.headers.authorization, 'Bearer club-key-1');
  assert.equal(got.headers['x-capture-consent'], 'test-data');
  assert.equal(got.headers['x-capture-club'], 'Home%20club');
  const outer = unzipSync(new Uint8Array(got.body));
  assert.deepEqual(Object.keys(outer), [name]);
  const inner = unzipSync(outer[name]);
  assert.equal(JSON.parse(new TextDecoder().decode(inner['manifest.json'])).anonymized, true);
  const after = await owner.get(base);
  assert.equal(after.body.recording, null);
  assert.equal(after.body.files[0].name, name);
  assert.equal(after.body.files[0].sent.id, 'CAP-REC0-0001');
});

test('Server settings: how many recordings this computer keeps', async (t) => {
  const { login } = await start(t);
  const owner = await login('owner');
  const keeper = await login('keeper');
  const now = await owner.get('/server/recordings');
  assert.equal(now.status, 200);
  assert.deepEqual(now.body, { keep: 20, maxMb: 500, count: 0, bytes: 0 });
  assert.equal((await keeper.get('/server/recordings')).status, 403);
  assert.equal((await keeper.put('/server/recordings', { keep: 5, maxMb: 100 })).status, 403);
  assert.equal((await owner.put('/server/recordings', { keep: 0, maxMb: 100 })).status, 400);
  assert.equal((await owner.put('/server/recordings', { keep: 5 })).status, 400);
  const set = await owner.put('/server/recordings', { keep: 5, maxMb: 100 });
  assert.equal(set.status, 200);
  assert.deepEqual((await owner.get('/server/recordings')).body, {
    keep: 5,
    maxMb: 100,
    count: 0,
    bytes: 0,
  });
});

test('the club and event switches show on the card, and a new event can start with recording off', async (t) => {
  const { event, login } = await start(t);
  const owner = await login('owner');
  const club = await owner.get(`/clubs/${event.clubId}`);
  assert.equal(club.body.club.recordEventDays, true);
  assert.equal(
    (await owner.patch(`/clubs/${event.clubId}`, { recordEventDays: false })).status,
    200,
  );
  assert.equal((await owner.get(`/clubs/${event.clubId}`)).body.club.recordEventDays, false);
  assert.equal((await owner.get(`/events/${event.id}/recordings`)).body.clubRecords, false);
  const made = await owner.post(`/clubs/${event.clubId}/events`, {
    seasonId: event.seasonId,
    name: 'Not recorded',
    date: event.date,
    recording: 'off',
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.event.recording, 'off');
  assert.equal(
    (await owner.get(`/events/${made.body.event.id}/recordings`)).body.eventRecords,
    false,
  );
});
