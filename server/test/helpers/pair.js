// SPDX-License-Identifier: AGPL-3.0-only
// Two servers paired as main and backup computer (phase 12), for the copy stream and takeover
// tests.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hashPassword } from '../../src/auth/password.js';
import { replicaLogRepo } from '../../src/db/repos/replicaLog.js';
import { aClub, anEvent, aParticipant, aSeason, aUser, TEST_HASH_PARAMS } from '../builders.js';
import { apiClient } from './client.js';
import { startTestServer } from './server.js';
import { removeWhenFree } from './tmp.js';

export const PASSWORD = 'a long test password';
export const ENV = { AXTIME_RATE_LIMIT: '0' };

/** @param {() => Promise<boolean> | boolean} ready @param {string} what */
export async function until(ready, what) {
  const deadline = Date.now() + 20_000;
  while (!(await ready())) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * A main computer with a club, its staff and an event, paired with a backup computer. Both data
 * folders outlive their servers, so a test can start either again.
 * @param {import('node:test').TestContext} t
 */
export async function pairedComputers(t) {
  const mainDir = mkdtempSync(path.join(tmpdir(), 'axtime-main-'));
  const spareDir = mkdtempSync(path.join(tmpdir(), 'axtime-spare-'));
  t.after(() => {
    removeWhenFree(mainDir);
    removeWhenFree(spareDir);
  });
  const main = await startTestServer(t, { env: ENV, dataDir: mainDir });
  const spare = await startTestServer(t, { env: ENV, dataDir: spareDir });
  const { db } = main.running;
  const club = aClub(db);
  const passwordHash = await hashPassword(PASSWORD, TEST_HASH_PARAMS);
  aUser(db, { clubId: club.id, username: 'admin', role: 'club_admin', passwordHash });
  const season = aSeason(db, club.id);
  const event = anEvent(db, { clubId: club.id, seasonId: season.id });
  const carNumber = '7';
  aParticipant(db, event.id, { carNumber });
  const keeper = apiClient(main.url);
  assert.equal(
    (await keeper.post('/auth/login', { username: 'admin', password: PASSWORD })).status,
    200,
  );
  const spareApi = apiClient(spare.url);
  await keeper.post('/backup-computer/window');
  const joined = await spareApi.post('/setup/backup-computer', {
    address: main.url.replace(/^http:\/\//, ''),
  });
  const check = joined.body.status.joining.check;
  await keeper.post('/backup-computer/confirm', { match: true, check });
  await spareApi.post('/setup/backup-computer/confirm', { match: true });
  await until(
    async () => (await apiClient(spare.url).get('/backup-computer/state')).body.role === 'standby',
    'the spare to become the backup computer',
  );
  const lastSeq = () => replicaLogRepo(db).last()?.seq ?? 0;
  /** The backup computer has applied everything the main computer logged. */
  const caughtUp = async () => {
    const state = (await apiClient(spare.url).get('/backup-computer/state')).body;
    return state.health?.state === 'in-sync' && state.health.seq === lastSeq();
  };
  return { main, spare, mainDir, spareDir, keeper, event, club, season, carNumber, caughtUp };
}
