// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backupHealthLine,
  mainHealthLine,
  noticeLine,
  pickTimerPort,
} from '../../../web/src/backupComputer.js';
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

test("pickTimerPort: a port that appears wins, else the only one or the main computer's name", () => {
  const usb = { path: '/dev/ttyUSB0', manufacturer: 'FTDI' };
  const acm = { path: '/dev/ttyACM0' };
  // Not listed yet, nothing to choose.
  assert.equal(pickTimerPort([], null, ''), null);
  // The cable was moved before the checklist opened: the only port.
  assert.deepEqual(pickTimerPort([usb], null, ''), { path: '/dev/ttyUSB0', found: false });
  // Two present: the one named like the main computer's, or none.
  assert.deepEqual(pickTimerPort([acm, usb], ['/dev/ttyACM0', '/dev/ttyUSB0'], '/dev/ttyUSB0'), {
    path: '/dev/ttyUSB0',
    found: false,
  });
  assert.equal(pickTimerPort([acm, usb], ['/dev/ttyACM0', '/dev/ttyUSB0'], 'COM3'), null);
  // Plugged in while the checklist is open: found, even with another port present.
  assert.deepEqual(pickTimerPort([acm, usb], ['/dev/ttyACM0'], 'COM3'), {
    path: '/dev/ttyUSB0',
    found: true,
  });
});

test('noticeLine: took over, handed over, and rejoined with or without kept changes', () => {
  const at = Date.UTC(2026, 5, 13, 17, 43);
  assert.equal(noticeLine(null, 'Pi'), null);
  assert.match(
    noticeLine({ kind: 'took-over', at, extra: 0, backup: null }, 'Pi')?.text ?? '',
    /^This computer took over from Pi at /,
  );
  assert.match(
    noticeLine({ kind: 'handed-over', at, extra: 0, backup: null }, 'Pi')?.text ?? '',
    /^Pi handed over to this computer at /,
  );
  const clean = noticeLine({ kind: 'rejoined', at, extra: 0, backup: null }, 'Laptop-2');
  assert.equal(clean?.tone, 'ok');
  assert.equal(clean?.kept, null);
  assert.match(clean?.text ?? '', /This computer is now its backup\.$/);
  const two = noticeLine({ kind: 'rejoined', at, extra: 2, backup: 'b.zip' }, 'Laptop-2');
  assert.equal(two?.tone, 'warn');
  assert.match(
    two?.kept ?? '',
    /had 2 changes Laptop-2 never received\. They are kept in the backup b\.zip/,
  );
  assert.match(
    noticeLine({ kind: 'rejoined', at, extra: 1, backup: 'b.zip' }, 'X')?.kept ?? '',
    /1 change X never received\. It is kept/,
  );
});
