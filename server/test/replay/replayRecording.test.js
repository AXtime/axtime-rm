// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { hashPassword } from '../../src/auth/password.js';
import { parseSpeed, parseUntil } from '../../src/cli/replay.js';
import { runCli } from '../../src/cli.js';
import { membersRepo } from '../../src/db/repos/members.js';
import { startServer } from '../../src/index.js';
import {
  formatReport,
  kindOf,
  mapBodyIds,
  replayRecording,
} from '../../src/replay/replayRecording.js';
import { localDate } from '../../src/services/recording.js';
import { anonymizeRecording, LeakError } from '../../src/services/recordingExport.js';
import {
  aClub,
  aMember,
  anEvent,
  aParticipant,
  aSeason,
  aUser,
  someClasses,
  TEST_HASH_PARAMS,
} from '../builders.js';
import { apiClient } from '../helpers/client.js';
import { keepIdleConnections } from '../helpers/http.js';
import { removeWhenFree } from '../helpers/tmp.js';

const PASSWORD = 'a long test password';
const ja = (/** @type {string} */ s) =>
  Buffer.concat([Buffer.from(s, 'latin1'), Buffer.from([13, 10])]);

/**
 * Records one short event day with the real server: registration, a walk-up, timer starts and
 * finishes through a (fake) serial port, cones, a DNF, a reset finish and a background write.
 * @param {import('node:test').TestContext} t
 * @returns {Promise<Uint8Array>} The recording's bytes.
 */
async function recordADay(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'axtime-replay-test-'));
  const port = /** @type {any} */ (new EventEmitter());
  port.close = async () => port.emit('close');
  port.write = async () => {};
  const running = await startServer({
    env: {
      AXTIME_DATA_DIR: dataDir,
      AXTIME_PORT: '0',
      AXTIME_HOST: '127.0.0.1',
      AXTIME_RATE_LIMIT: '0',
    },
    stdout: null,
    openPort: async () => port,
  });
  keepIdleConnections(running.server);
  t.after(async () => {
    await running.stop();
    removeWhenFree(dataDir);
  });
  const url = `http://127.0.0.1:${running.port}`;
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  const season = aSeason(db, club.id);
  someClasses(db, season.id);
  const event = anEvent(
    db,
    { clubId: club.id, seasonId: season.id },
    { date: localDate(Date.now()), name: 'Today' },
  );
  // Made-up people, with the kinds of personal data the anonymized export must remove.
  const ada = aMember(db, club.id, {
    firstName: 'Ada',
    lastName: 'Lane',
    email: 'ada@example.test',
    clubMemberNo: 'M-1042',
    contact: { addresses: [], phones: [{ label: 'cell', number: '555 010 4477' }], notes: '' },
  });
  const bea = aMember(db, club.id, { firstName: 'Bea', lastName: 'Moss' });
  const cy = aMember(db, club.id, { firstName: 'Cy', lastName: 'Park' });
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: null, username: 'owner', role: 'owner', passwordHash });
  aUser(db, { clubId: club.id, username: 'keeper', role: 'time_keeper', passwordHash });
  const login = async (/** @type {string} */ username) => {
    const api = apiClient(url);
    assert.equal((await api.post('/auth/login', { username, password: PASSWORD })).status, 200);
    return api;
  };
  const owner = await login('owner');
  const keeper = await login('keeper');
  // The timer first (not recorded: hardware settings), then the event goes live.
  assert.equal(
    (
      await owner.put('/hardware', {
        enabled: true,
        port: 'COM9',
        interface: 'jacircuits-chrono',
        recordRaw: false,
      })
    ).status,
    200,
  );
  assert.equal((await owner.post(`/events/${event.id}/live`, {})).status, 200);
  for (const [memberId, car, cls] of [
    [ada.id, '1', 'SS'],
    [bea.id, '2', 'STR'],
    [cy.id, '3', 'SS'],
  ]) {
    assert.equal(
      (
        await owner.post(`/events/${event.id}/participants`, {
          memberId,
          carNumber: car,
          className: cls,
        })
      ).status,
      201,
    );
  }
  const wait = () => new Promise((resolve) => setImmediate(resolve));
  // A walk-up, with notes, registered as a new member during the day.
  assert.equal(
    (
      await owner.post(`/events/${event.id}/participants`, {
        createMember: true,
        firstName: 'Dee',
        lastName: 'Quill',
        carNumber: '4',
        className: 'SS',
        notes: 'Dee pays at the gate',
      })
    ).status,
    201,
  );
  // Car 3 runs once and is removed: that needs `?force=1`, which the replay must send too.
  assert.equal((await keeper.post(`/events/${event.id}/queue`, { carNumber: '3' })).status, 201);
  assert.equal((await keeper.post(`/events/${event.id}/finish`, { rawMs: 50000 })).status, 200);
  const entries = await owner.get(`/events/${event.id}/participants`);
  const three = entries.body.items.find((/** @type {any} */ p) => p.carNumber === '3');
  assert.equal((await owner.del(`/participants/${three.id}?force=1`)).status, 200);
  // Car 1 starts and finishes on the timer.
  assert.equal((await keeper.post(`/events/${event.id}/queue`, { carNumber: '1' })).status, 201);
  // Two chunks in one tick: each timer input's checkpoint must show only its own bytes.
  port.emit('data', ja('A100000'));
  port.emit('data', ja('B145000'));
  // Car 2: by hand, then cones and a DNF on car 1's second run, then a reset finish.
  assert.equal((await keeper.post(`/events/${event.id}/queue`, { carNumber: '2' })).status, 201);
  const two = await keeper.post(`/events/${event.id}/finish`, { rawMs: 47000 });
  assert.equal(
    (await keeper.put(`/runs/${two.body.matchedRunId}/cones`, { station: 1, cones: 2 })).status,
    200,
  );
  assert.equal((await keeper.post(`/events/${event.id}/queue`, { carNumber: '1' })).status, 201);
  port.emit('data', ja('A200000'));
  port.emit('data', ja('B244000'));
  await wait();
  const runs = await keeper.get(`/events/${event.id}/runs`);
  const last = runs.body.items.find(
    (/** @type {any} */ r) => r.status === 'F' && r.rawMs === 44000,
  );
  assert.ok(last, JSON.stringify(runs.body));
  assert.equal((await keeper.patch(`/runs/${last.id}`, { penalty: 'dnf' })).status, 200);
  assert.equal((await keeper.post(`/events/${event.id}/reset-finish`, {})).status, 200);
  // Writes with no request behind them: `change` inputs (one names a person).
  membersRepo(db).update(bea.id, { email: 'bea@example.test', lastName: 'Moss-Hart' });
  assert.equal(
    running.timing.apply(event.id, 'queueAdd', { carNumber: '2', session: 1 }, { actor: null }).ok,
    true,
  );
  await wait();
  await running.recorder.stop();
  const [file] = running.recorder.list();
  const recorded = readFileSync(path.join(dataDir, 'recordings', file.name));
  assert.match(unzipText(recorded, 'inputs.jsonl'), /"query":\{"force":"1"\}/);
  return new Uint8Array(readFileSync(path.join(dataDir, 'recordings', file.name)));
}

/** @param {Uint8Array} bytes @param {string} name */
function unzipText(bytes, name) {
  return new TextDecoder().decode(unzipSync(new Uint8Array(bytes))[name]);
}

/** @param {Uint8Array} bytes @param {(inputs: any[]) => void} change */
function edited(bytes, change) {
  const zip = unzipSync(bytes);
  const inputs = new TextDecoder()
    .decode(zip['inputs.jsonl'])
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  change(inputs);
  zip['inputs.jsonl'] = strToU8(`${inputs.map((i) => JSON.stringify(i)).join('\n')}\n`);
  return { bytes: zipSync(zip), inputs };
}

test('a recorded day replays the same, a change is found at its input, a lost route is reported', async (t) => {
  const bytes = await recordADay(t);
  const { inputs } = edited(bytes, () => {});
  const kinds = new Set(inputs.map((i) => i.kind));
  assert.deepEqual([...kinds].sort(), ['change', 'request', 'timer']);
  // Two timer chunks in one tick: the first has no checkpoint rather than the second's.
  assert.ok(inputs.some((i) => i.kind === 'timer' && i.check === null));

  const same = await replayRecording(bytes);
  assert.equal(same.result, 'same', formatReport(same));
  assert.equal(same.replayed, inputs.length);
  assert.match(formatReport(same), /^Same: all \d+ inputs/);

  // Two cones become three on the replayed day: found at that input, with the driver named.
  const cones = edited(bytes, (list) => {
    const input = list.find((i) => i.route === '/runs/:id/cones');
    input.body.cones = 3;
  });
  const conesAt = cones.inputs.find((i) => i.route === '/runs/:id/cones').seq;
  const differs = await replayRecording(cones.bytes);
  assert.equal(differs.result, 'differs');
  assert.equal(differs.firstDifference?.seq, conesAt);
  assert.equal(differs.firstDifference?.what, 'results');
  assert.ok(
    differs.endDiff.some((d) => d.path === 'entries.2 STR.runs'),
    JSON.stringify(differs.endDiff),
  );
  assert.match(formatReport(differs), new RegExp(`first at input ${conesAt} `));
  // The per-driver change that input made in the replay, and who sent it.
  assert.ok(
    differs.firstDifference?.changed.some((d) => d.path.startsWith('entries.2 STR.')),
    JSON.stringify(differs.firstDifference?.changed),
  );
  assert.match(formatReport(differs), /PUT \/runs\/:id\/cones/);

  // A route this RM no longer has: can't replay, at that input.
  const gone = edited(bytes, (list) => {
    list[2].route = '/events/:id/no-such-thing';
  });
  const cant = await replayRecording(gone.bytes);
  assert.equal(cant.result, 'cant-replay');
  assert.equal(cant.cantReplay?.seq, 3);
  assert.match(formatReport(cant), /no longer exists/);

  // A file upload left out when anonymizing: can't replay, at that input.
  const removed = edited(bytes, (list) => {
    list[2].bodyRemoved = 'anonymized';
  });
  const noBody = await replayRecording(removed.bytes);
  assert.equal(noBody.result, 'cant-replay');
  assert.match(formatReport(noBody), /left out when the recording was anonymized/);

  // --until stops at that input, without comparing the end.
  const part = await replayRecording(bytes, { until: 4 });
  assert.equal(part.replayed, 4);
  assert.equal(part.result, 'same');
  assert.deepEqual(part.endDiff, []);

  // --until a time stops before the first input after it.
  const fifth = inputs[4];
  const byTime = await replayRecording(bytes, { untilAt: fifth.at - 1 });
  assert.equal(byTime.replayed, inputs.filter((i) => i.at < fifth.at).length);
  assert.equal(byTime.result, 'same');
});

test("rows an import adds are mapped to the replay's ids, so a later check-in finds them", async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'axtime-replay-test-'));
  const running = await startServer({
    env: {
      AXTIME_DATA_DIR: dataDir,
      AXTIME_PORT: '0',
      AXTIME_HOST: '127.0.0.1',
      AXTIME_RATE_LIMIT: '0',
    },
    stdout: null,
  });
  keepIdleConnections(running.server);
  t.after(async () => {
    await running.stop();
    removeWhenFree(dataDir);
  });
  const { db } = running;
  const club = aClub(db, { shortName: 'home' });
  const season = aSeason(db, club.id);
  someClasses(db, season.id);
  // Another day's drivers take the first participant ids; the recording leaves that day out, so
  // the replay's import hands out different ids than the recorded one did.
  const other = anEvent(db, { clubId: club.id, seasonId: season.id }, { date: '2026-01-01' });
  for (let i = 0; i < 5; i++) aParticipant(db, other.id);
  const event = anEvent(
    db,
    { clubId: club.id, seasonId: season.id },
    { date: localDate(Date.now()), name: 'Today' },
  );
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: null, username: 'owner', role: 'owner', passwordHash });
  const owner = apiClient(`http://127.0.0.1:${running.port}`);
  assert.equal(
    (await owner.post('/auth/login', { username: 'owner', password: PASSWORD })).status,
    200,
  );
  assert.equal((await owner.post(`/events/${event.id}/live`, {})).status, 200);
  const csv = 'First Name,Last Name,Car Number,Class\nDee,Ray,11,SS\nEve,Shaw,12,STR\n';
  const imported = await owner.post(`/events/${event.id}/participants/import?mode=apply`, { csv });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const entries = await owner.get(`/events/${event.id}/participants`);
  const eve = entries.body.items.find((/** @type {any} */ p) => p.carNumber === '12');
  assert.ok(eve.id > 5);
  assert.equal((await owner.post(`/participants/${eve.id}/check-in`, { value: true })).status, 200);
  await running.recorder.stop();
  const [file] = running.recorder.list();
  const bytes = new Uint8Array(readFileSync(path.join(dataDir, 'recordings', file.name)));
  const { inputs } = edited(bytes, () => {});
  const importInput = inputs.find((i) => i.route === '/events/:id/participants/import');
  assert.equal(importInput.inserted.participants.length, 2);

  const replay = await replayRecording(bytes);
  assert.equal(replay.result, 'same', formatReport(replay));
  // Without the mapping the check-in would land on nobody (404) or on the wrong driver.
  const unmapped = edited(bytes, (list) => {
    for (const input of list) delete input.inserted;
  });
  assert.notEqual((await replayRecording(unmapped.bytes)).result, 'same');
});

test('--serve leaves the replayed day running for a look', async (t) => {
  const bytes = await recordADay(t);
  const served = await replayRecording(bytes, { serve: true });
  t.after(() => served.close());
  assert.equal(served.result, 'same');
  const health = await fetch(`${served.url}/api/v1/health`);
  assert.equal(health.status, 200);
  // Screens get live data over socket.io.
  const socket = await fetch(`${served.url}/socket.io/?EIO=4&transport=polling`);
  assert.equal(socket.status, 200);
  // The printed account signs in, and sees the replayed event.
  assert.ok(served.signIn);
  const login = await fetch(`${served.url}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(served.signIn),
  });
  assert.equal(login.status, 200);
});

test('axtime replay prints the outcome, writes a report and reads --until and --speed', async (t) => {
  const bytes = await recordADay(t);
  const dir = mkdtempSync(path.join(tmpdir(), 'axtime-replay-cli-'));
  t.after(() => removeWhenFree(dir));
  const file = path.join(dir, 'day.axtrec');
  writeFileSync(file, bytes);
  /** @param {string[]} argv */
  const run = async (argv) => {
    let out = '';
    let err = '';
    const code = await runCli(argv, {
      env: { AXTIME_DATA_DIR: path.join(dir, 'data') },
      cwd: dir,
      out: (text) => {
        out += `${text}\n`;
      },
      err: (text) => {
        err += `${text}\n`;
      },
    });
    return { code, out, err };
  };

  const same = await run(['replay', 'day.axtrec', '--report', 'report.json']);
  assert.equal(same.code, 0, same.err);
  assert.match(same.out, /Same: all \d+ inputs/);
  const report = JSON.parse(readFileSync(path.join(dir, 'report.json'), 'utf8'));
  assert.equal(report.result, 'same');

  const cones = edited(bytes, (list) => {
    list.find((i) => i.route === '/runs/:id/cones').body.cones = 3;
  });
  writeFileSync(path.join(dir, 'changed.axtrec'), cones.bytes);
  const differs = await run(['replay', 'changed.axtrec']);
  assert.equal(differs.code, 1);
  assert.match(differs.err, /Differs, first at input/);

  assert.equal((await run(['replay', 'day.axtrec', '--until', 'soon'])).code, 1);
  assert.equal((await run(['replay'])).code, 2);
  assert.match((await run(['replay', 'nothing.axtrec'])).err, /Could not read/);
});

test('--until and --speed', () => {
  assert.deepEqual(parseUntil(undefined, '2026-12-17'), {});
  assert.deepEqual(parseUntil('57', '2026-12-17'), { until: 57 });
  const at = new Date('2026-12-17T10:14:00').getTime();
  assert.deepEqual(parseUntil('10:14', '2026-12-17'), { untilAt: at + 59_999 });
  assert.deepEqual(parseUntil('10:14:30', '2026-12-17'), { untilAt: at + 30_999 });
  assert.equal(parseUntil('25:00', '2026-12-17'), null);
  assert.equal(parseUntil('soon', '2026-12-17'), null);
  assert.equal(parseSpeed(undefined), 0);
  assert.equal(parseSpeed('instant'), 0);
  assert.equal(parseSpeed('5'), 5);
  assert.equal(parseSpeed('0'), null);
  assert.equal(parseSpeed('fast'), null);
});

test("ids are moved to the replay's, by kind, in routes and bodies", () => {
  assert.equal(kindOf('worker-checkins'), 'checkin');
  assert.equal(kindOf('checkin'), 'checkin');
  assert.equal(kindOf('participantId'), 'participant');
  assert.equal(kindOf('runIds'), 'run');
  assert.equal(kindOf('events'), 'event');
  const idMap = new Map([
    ['run', new Map([[5, 7]])],
    ['participant', new Map([[1, 9]])],
  ]);
  assert.deepEqual(
    mapBodyIds(
      { runIds: [5, 6], participantId: 1, nested: { runId: 5 }, list: [{ runId: 5 }], n: 5 },
      idMap,
    ),
    { runIds: [7, 6], participantId: 9, nested: { runId: 7 }, list: [{ runId: 7 }], n: 5 },
  );
});

test('the anonymized recording has no personal data, passes the leak check and replays the same', async (t) => {
  const bytes = await recordADay(t);
  const anonymized = anonymizeRecording(bytes);
  const zip = unzipSync(anonymized);
  assert.equal(JSON.parse(new TextDecoder().decode(zip['manifest.json'])).anonymized, true);
  // Nothing of the people is left anywhere: database file, inputs, changesets.
  const inputs = new TextDecoder().decode(zip['inputs.jsonl']);
  const changes = inputs
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((i) => i.kind === 'change')
    .map((i) => Buffer.from(i.changeset, 'base64').toString('latin1'));
  // The member's change made outside a request is in there, renamed.
  assert.ok(
    changes.some((c) => c.includes('members')),
    'member change',
  );
  const everything = [Buffer.from(zip['start.db']).toString('latin1'), inputs, ...changes].join(
    '\n',
  );
  for (const secret of [
    'Ada',
    'Lane',
    'Moss',
    'Quill',
    'ada@example.test',
    'bea@example.test',
    'M-1042',
    '555 010 4477',
    'pays at the gate',
  ]) {
    assert.ok(!everything.includes(secret), `${secret} is still in the export`);
  }
  assert.match(inputs, /"firstName":"Member","lastName":"\d{3}"/);

  const same = await replayRecording(anonymized);
  assert.equal(same.result, 'same', formatReport(same));
  // Anonymizing again changes nothing.
  assert.equal(anonymizeRecording(anonymized), anonymized);
});

test("a CSV import's body and a typed note are left out of the anonymized copy", async (t) => {
  const bytes = await recordADay(t);
  const changed = edited(bytes, (list) => {
    list[1].body = { csv: 'first,last\nZed,Ultra\n', mode: 'add' };
    list.push({ ...list.at(-1), seq: list.length + 1, kind: 'mark', text: 'Zed Ultra spun' });
  });
  const zip = unzipSync(anonymizeRecording(changed.bytes));
  const text = new TextDecoder().decode(zip['inputs.jsonl']);
  assert.ok(!text.includes('Zed'), text);
  const lines = text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(lines[1].bodyRemoved, 'anonymized');
  assert.equal(lines[1].body, undefined);
  assert.equal(lines.at(-1).text, '(note left out when anonymized)');
});

test('the leak check refuses an export with a name left in a field it keeps', async (t) => {
  const bytes = await recordADay(t);
  const planted = edited(bytes, (list) => {
    const input = list.find((i) => i.kind === 'request' && i.body?.carNumber === '4');
    input.body.carModel = 'Ada Lane special';
  });
  assert.throws(
    () => anonymizeRecording(planted.bytes),
    (err) => err instanceof LeakError && /carModel/.test(err.message) && !/Ada/.test(err.message),
  );
});
