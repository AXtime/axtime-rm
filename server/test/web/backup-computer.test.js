// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backupHealthLine, mainHealthLine } from '../../../web/src/backupComputer.js';
import { driversFromResults } from '../../../web/src/timeKeeper.js';

const base = { seq: 10, behindBy: 0, heardAt: Date.UTC(2026, 5, 13, 17, 41) };

test('mainHealthLine: one word and one line for each state', () => {
  /** @param {any} h */
  const line = (h) => mainHealthLine({ role: 'primary', ...base, ...h });
  assert.equal(mainHealthLine(null).text, 'No backup computer');
  assert.deepEqual(
    [line({ state: 'in-sync' }).tone, line({ state: 'in-sync' }).text],
    ['ok', 'Backup: in sync'],
  );
  assert.equal(line({ state: 'catching-up' }).tone, 'info');
  assert.equal(line({ state: 'behind', behindBy: 1 }).text, 'Backup: 1 change behind');
  assert.equal(line({ state: 'behind', behindBy: 12 }).text, 'Backup: 12 changes behind');
  const lost = line({ state: 'lost-contact' });
  assert.equal(lost.tone, 'danger');
  assert.match(lost.text, /^Backup: no contact since \S/);
  assert.equal(line({ state: 'not-connected' }).text, 'Backup not connected');
});

test('backupHealthLine: the backup computer’s view of its main computer', () => {
  /** @param {any} h */
  const line = (h) => backupHealthLine({ role: 'standby', ...base, ...h }, 'Pi-Timing');
  assert.equal(line({ state: 'in-sync' }).text, 'In sync with Pi-Timing');
  assert.equal(
    line({ state: 'catching-up', behindBy: 40 }).text,
    'Copying from Pi-Timing: 40 to go',
  );
  assert.equal(line({ state: 'catching-up' }).text, 'Copying from Pi-Timing');
  assert.equal(line({ state: 'waiting' }).text, 'Waiting for Pi-Timing');
  assert.match(line({ state: 'lost-contact' }).text, /^No contact with Pi-Timing since/);
  const problem = line({ state: 'problem', problem: 'Update this computer.' });
  assert.deepEqual([problem.tone, problem.text], ['danger', 'Update this computer.']);
  assert.equal(backupHealthLine(null, 'Pi-Timing').text, 'Backup for Pi-Timing');
});

test('driversFromResults: whole lines from an init, changed fields merged from an update', () => {
  const init = driversFromResults(
    [],
    [
      { id: 1, carNumber: '7', firstName: 'Ada', lastName: 'L', className: 'SS', bestMs: 45000 },
      { id: 2, carNumber: '9', firstName: 'Bea', lastName: 'K', className: 'STR' },
    ],
  );
  assert.deepEqual(init[0], {
    id: 1,
    carNumber: '7',
    firstName: 'Ada',
    lastName: 'L',
    className: 'SS',
  });
  // A place change carries no driver fields; a class change carries the class.
  const next = driversFromResults(init, [
    { id: 1, place: 2 },
    { id: 2, className: 'SS' },
    { id: 3, carNumber: '11', firstName: 'Cy', lastName: 'M', className: 'SS' },
  ]);
  assert.equal(next.length, 3);
  assert.equal(next.find((d) => d.id === 1)?.carNumber, '7');
  assert.equal(next.find((d) => d.id === 2)?.className, 'SS');
  assert.equal(next.find((d) => d.id === 3)?.firstName, 'Cy');
});
