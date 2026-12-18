// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backupComputerTile,
  backupTile,
  clubsTile,
  diskTile,
  serverNav,
  timerTile,
  updatesTile,
  usbTile,
} from '../../../web/src/serverOverview.js';

/**
 * @param {object} status
 * @param {object | null} [live]
 * @returns {import('../../../web/src/api/hardware.js').HardwareReply}
 */
const reply = (status, live = null) =>
  /** @type {any} */ ({
    status: {
      settings: {
        enabled: true,
        port: '/dev/ttyUSB0',
        interface: 'jacircuits-normal',
        recordRaw: true,
        display: '',
        baud: 9600,
      },
      state: 'connected',
      error: null,
      battery: null,
      onCourse: 0,
      replay: null,
      log: [],
      ...status,
    },
    live,
  });

test('the menu shows club admins the computer pages, and the owner Backups and Clubs too', () => {
  const owner = serverNav(() => true);
  assert.deepEqual(
    owner.main.map((i) => i.label),
    ['Overview', 'Timer', 'Backups', 'Updates', 'Clubs', 'Activity', 'This computer'],
  );
  assert.deepEqual(
    owner.more.map((i) => i.label),
    ['Timer test', 'Import from RM 2', 'Demo club'],
  );
  const clubAdmin = serverNav((p) => p === 'server.manage');
  assert.deepEqual(
    clubAdmin.main.map((i) => i.label),
    ['Overview', 'Timer', 'Updates', 'Activity', 'This computer'],
  );
  assert.deepEqual(
    clubAdmin.more.map((i) => i.label),
    ['Timer test'],
  );
});

test('the timer tile says off, connected (with what and where), or what is wrong', () => {
  assert.deepEqual(timerTile(null, { locked: true }).value, 'With the live event');
  assert.equal(timerTile(null).value, 'Can’t be read');
  const off = timerTile(reply({ state: 'disabled' }));
  assert.equal(off.value, 'Off');
  assert.equal(off.tone, 'muted');
  const on = timerTile(
    reply({}, { id: 8, name: 'Points Event #8', numberOfSplits: 0, clubShort: 'demo' }),
  );
  assert.equal(on.tone, 'ok');
  assert.equal(on.value, 'Connected');
  assert.match(
    on.detail,
    /JaCircuits Normal .* on \/dev\/ttyUSB0, 9600 baud\. Feeding Points Event #8\./,
  );
  assert.match(timerTile(reply({})).detail, /No event is live/);
  const garbled = timerTile(reply({ garbled: true }));
  assert.equal(garbled.tone, 'bad');
  assert.equal(garbled.value, 'Unreadable data');
  const lost = timerTile(reply({ state: 'reconnecting', error: 'Port /dev/ttyUSB0 not found' }));
  assert.equal(lost.tone, 'bad');
  assert.equal(lost.detail, 'Port /dev/ttyUSB0 not found');
});

test('the backups tile shows the newest backup and warns when there is none or it is old', () => {
  const now = new Date(2026, 11, 16, 12, 0).getTime();
  assert.equal(backupTile([], now).tone, 'warn');
  const today = backupTile(
    [
      { createdAt: new Date(2026, 11, 10, 7, 0).getTime() },
      { createdAt: new Date(2026, 11, 16, 7, 2).getTime() },
    ],
    now,
  );
  assert.equal(today.tone, 'ok');
  assert.match(today.value, /^Today, /);
  assert.match(today.detail, /2 backups on this computer/);
  const yesterday = backupTile([{ createdAt: new Date(2026, 11, 15, 7, 0).getTime() }], now);
  assert.match(yesterday.value, /^Yesterday, /);
  assert.equal(yesterday.tone, 'ok');
  const old = backupTile([{ createdAt: new Date(2026, 11, 12, 7, 0).getTime() }], now);
  assert.equal(old.tone, 'warn');
  assert.match(old.detail, /^The last backup is old\. 1 backup on/);
});

test('the USB tile warns when it is off and alarms when it stopped', () => {
  /** @type {any} */
  const base = {
    enabled: true,
    folder: 'x',
    drive: 'AXTIME',
    state: 'ok',
    copiedAt: 1,
    problem: null,
    warning: false,
    message: 'Up to date',
    bytes: 10,
  };
  assert.equal(usbTile(null).value, 'Can’t be read');
  assert.equal(usbTile({ ...base, enabled: false, state: 'off' }).tone, 'warn');
  assert.deepEqual(usbTile(base), { tone: 'ok', value: 'Up to date', detail: 'On AXTIME.' });
  const stopped = usbTile({
    ...base,
    state: 'problem',
    warning: true,
    problem: { code: 'full', message: 'full', at: 1 },
  });
  assert.equal(stopped.tone, 'bad');
  assert.match(stopped.detail, /drive is full/);
  assert.equal(usbTile({ ...base, state: 'copying', message: 'Copying' }).value, 'Copying…');
});

test('the updates tile shows the version and holds upgrades on race day', () => {
  const info = { version: '3.0.0', updates: { enabled: true, releasesUrl: '' }, eventsNow: [] };
  assert.equal(updatesTile(info).value, '3.0.0');
  assert.match(updatesTile(info).detail, /week after an event/);
  const raceDay = updatesTile({
    ...info,
    eventsNow: [{ id: 1, name: 'Points Event #8', date: '2026-12-16', isLive: true }],
  });
  assert.match(raceDay.detail, /Upgrade after Points Event #8/);
  assert.match(
    updatesTile({ ...info, updates: { enabled: false, releasesUrl: '' } }).detail,
    /turned off/,
  );
});

test('the disk tile shows free space and warns when photos can no longer be sent', () => {
  const ok = diskTile({
    photos: 293,
    bytes: 23e6,
    originalBytes: 0,
    freeBytes: 63.6e9,
    roomForEventPhotos: true,
  });
  assert.deepEqual(ok, { tone: 'ok', value: '63.6 GB free', detail: '293 photos use 23 MB.' });
  const low = diskTile({
    photos: 1,
    bytes: 2e6,
    originalBytes: 0,
    freeBytes: 1.5e9,
    roomForEventPhotos: false,
  });
  assert.equal(low.tone, 'bad');
  assert.match(low.detail, /Less than 2 GB free.* 1 photo uses 2 MB\./);
  assert.equal(
    diskTile({ photos: 0, bytes: 0, originalBytes: 0, freeBytes: 5e9, roomForEventPhotos: true })
      .detail,
    'No photos yet.',
  );
});

test('the clubs tile counts and names the clubs', () => {
  assert.equal(clubsTile([]).tone, 'warn');
  assert.deepEqual(clubsTile([{ name: 'Demo Autocross Club' }, { name: 'Valley Autocross' }]), {
    tone: 'muted',
    value: '2 clubs',
    detail: 'Demo Autocross Club, Valley Autocross',
  });
});

test('backupComputerTile: none, waiting, paired, and on the backup computer itself', () => {
  const base = { role: 'single', peer: null, pairedAt: null, window: null, joining: null };
  assert.equal(backupComputerTile(null).value, 'Can’t be read');
  assert.equal(backupComputerTile(/** @type {any} */ (base)).value, 'None');
  const waiting = { ...base, window: { until: 1, request: null } };
  assert.equal(backupComputerTile(/** @type {any} */ (waiting)).value, 'Waiting');
  const peer = { name: 'Spare laptop', address: 'http://10.0.0.2:5181', installId: 'x' };
  const paired = backupComputerTile(/** @type {any} */ ({ ...base, role: 'primary', peer }));
  assert.deepEqual([paired.tone, paired.value], ['ok', 'Paired']);
  assert.match(paired.detail, /Spare laptop/);
  const standby = backupComputerTile(/** @type {any} */ ({ ...base, role: 'standby', peer }));
  assert.equal(standby.value, 'This is the backup');
});

test('backupComputerTile: the copy’s health on both computers', () => {
  const peer = { name: 'Spare laptop', address: 'http://10.0.0.2:5181', installId: 'x' };
  const base = { role: 'primary', peer, pairedAt: null, window: null, joining: null };
  const health = { role: 'primary', seq: 9, behindBy: 0, heardAt: 0 };
  const tile = (/** @type {any} */ h, role = 'primary') =>
    backupComputerTile(/** @type {any} */ ({ ...base, role, health: { ...health, ...h } }));
  assert.deepEqual(
    [tile({ state: 'in-sync' }).tone, tile({ state: 'in-sync' }).value],
    ['ok', 'In sync'],
  );
  assert.deepEqual(
    [tile({ state: 'lost-contact' }).tone, tile({ state: 'lost-contact' }).value],
    ['bad', 'No contact'],
  );
  assert.equal(tile({ state: 'behind', behindBy: 3 }).tone, 'warn');
  assert.equal(tile({ state: 'not-connected' }).value, 'Not connected');
  const standby = tile({ role: 'standby', state: 'in-sync' }, 'standby');
  assert.equal(standby.value, 'This is the backup');
  assert.match(standby.detail, /In sync with Spare laptop/);
});
