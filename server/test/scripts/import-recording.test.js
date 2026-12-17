// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { FIXTURES, importRecording, parseCommand } from '../../../scripts/import-recording.js';
import { MARK_PLACEHOLDER, notAnonymized } from '../../src/domain/recording/anonymize.js';
import { tempDir } from '../helpers/tmp.js';

const demoDay = () => new Uint8Array(readFileSync(path.join(FIXTURES, 'demo-day.axtrec')));

/**
 * The demo day with its manifest or inputs changed.
 * @param {{ manifest?: (m: any) => void, inputs?: (list: any[]) => void }} change
 */
function edited({ manifest, inputs }) {
  const zip = unzipSync(demoDay());
  const m = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
  manifest?.(m);
  zip['manifest.json'] = strToU8(JSON.stringify(m));
  const list = new TextDecoder()
    .decode(zip['inputs.jsonl'])
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  inputs?.(list);
  zip['inputs.jsonl'] = strToU8(`${list.map((i) => JSON.stringify(i)).join('\n')}\n`);
  return zipSync(zip);
}

/** @param {import('node:test').TestContext} t @param {Uint8Array} bytes */
function inFolder(t, bytes) {
  const dir = tempDir(t);
  const input = path.join(dir, 'in.axtrec');
  writeFileSync(input, bytes);
  return { dir, input, out: path.join(dir, 'fixtures') };
}

test('parseCommand needs one recording and a plain name', () => {
  assert.deepEqual(parseCommand(['a.axtrec', '--name', 'demo-day']), {
    input: 'a.axtrec',
    name: 'demo-day',
    refresh: false,
    out: FIXTURES,
  });
  assert.throws(() => parseCommand(['--name', 'x']), /one recording/);
  assert.throws(() => parseCommand(['a.axtrec', '--name', '../x']), /--name/);
});

test('an anonymized recording that replays the same becomes a fixture; --refresh replaces it', async (t) => {
  const { input, out } = inFolder(t, demoDay());
  const done = await importRecording({ input, name: 'copy', refresh: false, out });
  assert.equal(done.file, path.join(out, 'copy.axtrec'));
  assert.ok(existsSync(done.file));
  await assert.rejects(importRecording({ input, name: 'copy', refresh: false, out }), /--refresh/);
  await importRecording({ input, name: 'copy', refresh: true, out });
});

test('a recording that is not anonymized is refused', async (t) => {
  const plain = edited({
    manifest: (m) => {
      m.anonymized = false;
    },
  });
  const { input, out } = inFolder(t, plain);
  await assert.rejects(
    importRecording({ input, name: 'x', refresh: false, out }),
    /not anonymized: use Download anonymized/,
  );
  assert.equal(existsSync(out), false);
});

test('a name, contact detail, raw body or note left in the inputs is refused, by path only', async (t) => {
  const leaky = edited({
    inputs: (list) => {
      const queue = list.find((i) => i.route === '/events/:id/queue');
      queue.body = { ...queue.body, firstName: 'Ada', email: 'ada@example.test' };
      list.push({ ...queue, seq: 9998, bodyBase64: 'AAAA' });
      list.push({ kind: 'mark', seq: 9999, at: queue.at, text: 'Ada spun' });
    },
  });
  const { input, out } = inFolder(t, leaky);
  await assert.rejects(importRecording({ input, name: 'x', refresh: false, out }), (err) => {
    const message = /** @type {Error} */ (err).message;
    assert.match(message, /body\.firstName/);
    assert.match(message, /body\.email/);
    assert.match(message, /bodyBase64/);
    assert.match(message, /seq 9999\]\.text/);
    assert.doesNotMatch(message, /Ada|example\.test/);
    return true;
  });
});

test('a recording that does not replay the same here is refused', async (t) => {
  const changed = edited({
    inputs: (list) => {
      const cones = list.find((i) => i.route === '/runs/:id/cones');
      cones.body.cones += 2;
    },
  });
  const { input, out } = inFolder(t, changed);
  await assert.rejects(
    importRecording({ input, name: 'x', refresh: false, out }),
    /doesn't replay the same/,
  );
});

test('notAnonymized: rows with real-looking names or contact details are found', () => {
  const problems = notAnonymized({
    rows: {
      members: [
        { id: 1, first_name: 'Member', last_name: '001', email: '', contact_json: '{}' },
        { id: 2, first_name: 'Ada', last_name: '002', email: 'a@b.test', contact_json: '{"x":1}' },
      ],
      worker_checkins: [
        { id: 1, name: 'Worker 001' },
        { id: 2, name: 'Cy Park' },
      ],
      season_classes: [{ id: 1, description: 'Super Street' }],
    },
    inputs: [{ kind: 'mark', seq: 1, text: MARK_PLACEHOLDER }],
    changes: [{ seq: 2, table: 'participants', row: { id: 3, last_name: 'Lane', notes: '' } }],
  });
  assert.deepEqual(problems.sort(), [
    'inputs[seq 2].participants.last_name',
    'startDb.members[1].contact_json',
    'startDb.members[1].email',
    'startDb.members[1].first_name',
    'startDb.worker_checkins[1].name',
  ]);
});

test('a file the check does not read, or a change to a table with no rule, is refused', async () => {
  const { checkAnonymized } = await import('../../src/services/recordingExport.js');
  const { DatabaseSync } = await import('node:sqlite');
  const zip = unzipSync(demoDay());
  zip['names.txt'] = strToU8('anyone');
  assert.deepEqual(checkAnonymized(zipSync(zip)), ['Unexpected file in the recording: names.txt.']);

  // A change made outside the anonymizer, to a table it has no rule for.
  const scratch = new DatabaseSync(':memory:');
  scratch.exec('CREATE TABLE secret_notes (id INTEGER PRIMARY KEY, text TEXT)');
  const session = scratch.createSession();
  scratch.prepare('INSERT INTO secret_notes (text) VALUES (?)').run('Ada Lane called');
  const changeset = Buffer.from(session.changeset()).toString('base64');
  scratch.close();
  const withChange = edited({
    inputs: (list) => {
      list.push({ kind: 'change', seq: 9999, at: list.at(-1).at, changeset, check: null });
    },
  });
  assert.deepEqual(checkAnonymized(withChange), [
    'No anonymizing rule for a change to secret_notes (input 9999).',
  ]);
});
