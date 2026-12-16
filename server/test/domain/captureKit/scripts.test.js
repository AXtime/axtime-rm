// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONSOLES, findConsole } from '../../../src/domain/captureKit/consoles.js';
import {
  expectedFor,
  familyOf,
  findStep,
  SCRIPTS,
  scriptsFor,
} from '../../../src/domain/captureKit/scripts.js';

const ids = (/** @type {{ id: string }[]} */ list) => list.map((x) => x.id);

test('each timer gets the scripts it can do', () => {
  assert.deepEqual(ids(scriptsFor({ device: 'jacircuits-chrono', splits: 0 })), [
    'basics',
    'display',
    'on-course',
    'faults',
    'clock-wrap',
  ]);
  assert.deepEqual(ids(scriptsFor({ device: 'jacircuits-chrono', splits: 2 })), [
    'basics',
    'display',
    'on-course',
    'splits',
    'faults',
    'clock-wrap',
  ]);
  assert.deepEqual(ids(scriptsFor({ device: 'tlink-direct', splits: 0 })), [
    'basics',
    'display',
    'on-course',
    'faults',
  ]);
  const normal = scriptsFor({ device: 'jacircuits-normal', splits: 0 });
  assert.deepEqual(ids(normal), ['basics', 'display', 'faults']);
  // A Normal timer can't see starts, so there's no reset start step.
  assert.ok(!ids(normal[0].steps).includes('reset-start'));
  assert.deepEqual(scriptsFor({ device: null, splits: 0 }), []);
  // The Scoreboard steps write to the timer's port, so only when one is said to be wired.
  for (const device of /** @type {const} */ ([
    'jacircuits-chrono',
    'jacircuits-normal',
    'tlink-direct',
  ])) {
    assert.equal(ids(scriptsFor({ device, splits: 0, scoreboard: true })).at(-1), 'scoreboard');
  }
  assert.deepEqual(scriptsFor({ device: null, splits: 0, scoreboard: true }), []);
});

test('script and step ids are unique and look like ids', () => {
  assert.equal(new Set(ids(SCRIPTS)).size, SCRIPTS.length);
  for (const script of SCRIPTS) {
    assert.equal(new Set(ids(script.steps)).size, script.steps.length, script.id);
    for (const step of script.steps) assert.match(step.id, /^[a-z0-9-]{1,40}$/);
  }
  assert.equal(findStep('basics', 'idle')?.waitMs, 30_000);
  assert.equal(findStep('basics', 'nope'), undefined);
});

test('a run becomes a start, its splits and a finish, fitted to the timer', () => {
  const patterns = /** @type {const} */ ([{ type: 'run' }, { type: 'resetFinish' }]);
  assert.deepEqual(expectedFor([...patterns], { device: 'jacircuits-chrono', splits: 2 }), [
    { type: 'start' },
    { type: 'split', index: 1 },
    { type: 'split', index: 2 },
    { type: 'finish' },
    { type: 'resetFinish' },
  ]);
  // TLink sends no splits (fixtures README, assumption 8).
  assert.deepEqual(expectedFor([...patterns], { device: 'tlink-direct', splits: 2 }), [
    { type: 'start' },
    { type: 'finish' },
    { type: 'resetFinish' },
  ]);
  assert.deepEqual(expectedFor([...patterns], { device: 'jacircuits-normal', splits: 0 }), [
    { type: 'finish' },
    { type: 'resetFinish' },
  ]);
  assert.equal(expectedFor(null, { device: 'tlink-direct', splits: 0 }), null);
  // Going around split eye 1: with one split there's no split at all.
  const missed = findStep('splits', 'missed-split')?.expect ?? null;
  assert.deepEqual(expectedFor(missed, { device: 'jacircuits-chrono', splits: 1 }), [
    { type: 'start' },
    { type: 'finish' },
  ]);
  assert.deepEqual(expectedFor(missed, { device: 'jacircuits-chrono', splits: 2 }), [
    { type: 'start' },
    { type: 'split', index: 2 },
    { type: 'finish' },
  ]);
});

test('the console catalogue maps modes to timer types', () => {
  assert.equal(new Set(ids(CONSOLES)).size, CONSOLES.length);
  const polaris = findConsole('farmtek-polaris');
  assert.equal(polaris?.modes.find((m) => m.id === 'jac-chrono')?.device, 'jacircuits-chrono');
  assert.equal(polaris?.modes.find((m) => m.id === 'tag-heuer')?.device, null);
  assert.deepEqual(polaris?.buttons.find((b) => b.id === 'clear-time')?.expect?.['jac-chrono'], [
    { type: 'resetStart' },
  ]);
  for (const c of CONSOLES) {
    assert.ok(c.buttons.length > 0 || c.note, `${c.id} has buttons or says why not`);
    assert.equal(familyOf(c.modes[0].device) !== undefined, true);
  }
});

test('scoreboard steps send a time and ask what the board shows, both pad bytes', () => {
  const steps = SCRIPTS.find((s) => s.id === 'scoreboard')?.steps ?? [];
  assert.ok(steps.length > 0);
  for (const step of steps) {
    assert.equal(step.expect, null, step.id);
    assert.equal(step.display, true, step.id);
    assert.ok(step.send && Number.isInteger(step.send.rawMs), step.id);
  }
  // A time under 100 s leaves places to pad, sent as RM 2 did (30) and with the digit 0 (48).
  const short = steps.filter((s) => (s.send?.rawMs ?? 0) < 100_000).map((s) => s.send?.padByte);
  assert.deepEqual(short, [30, 48]);
});
