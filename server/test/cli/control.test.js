// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  controlRefusal,
  controlSteps,
  runControl,
  serviceDataDir,
  serviceState,
} from '../../src/cli/control.js';
import { systemdUnit } from '../../src/cli/service.js';

/** @param {Partial<import('../../src/cli/service.js').Machine>} over */
function aMachine(over = {}) {
  return {
    platform: /** @type {NodeJS.Platform} */ ('linux'),
    home: '/home/pi',
    env: {},
    admin: true,
    uid: 0,
    systemd: true,
    userExists: true,
    dialout: true,
    installed: true,
    ...over,
  };
}

/**
 * A pretend computer: a service that runs or not, and a server that answers while it runs.
 * @param {{ machine?: Partial<import('../../src/cli/service.js').Machine>, running?: boolean,
 *   enabled?: boolean, answers?: (running: boolean) => boolean, fail?: string }} [opts]
 */
function aComputer({ machine = {}, running = true, enabled = true, answers, fail } = {}) {
  const m = aMachine(machine);
  const state = { running, enabled, startedAt: running ? -60_000 : 0, now: 0 };
  /** @type {string[]} */
  const ran = [];
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const no = (stdout = '') => ({ status: 3, stdout, stderr: '' });
  const start = () => {
    state.running = true;
    state.startedAt = state.now;
  };
  /** @type {import('../../src/cli/control.js').ControlDeps} */
  const deps = {
    machine: m,
    exec(cmd, args) {
      const line = [cmd, ...args].join(' ');
      if (fail && line.startsWith(fail)) return { status: 1, stdout: '', stderr: 'Access denied' };
      if (cmd === 'systemctl' && args[0] === 'is-active') {
        return state.running ? ok('active\n') : no('inactive\n');
      }
      if (cmd === 'systemctl' && args[0] === 'is-enabled') {
        return state.enabled ? ok('enabled\n') : no('disabled\n');
      }
      if (cmd === 'launchctl' && args[0] === 'print') {
        return state.running ? ok('\tstate = running\n\tpid = 42\n') : no();
      }
      if (cmd === 'powershell.exe') {
        return ok(state.running ? 'Running\r\n' : state.enabled ? 'Ready\r\n' : 'Disabled\r\n');
      }
      if (cmd === 'schtasks' && args[0] === '/Query') {
        return ok('<Exec><WorkingDirectory>C:\\ProgramData\\AXtime</WorkingDirectory></Exec>');
      }
      ran.push(line);
      if (line === 'systemctl start axtime' || line === 'systemctl restart axtime') start();
      if (line === 'systemctl stop axtime') state.running = false;
      if (cmd === 'launchctl' && (args[0] === 'bootstrap' || args[0] === 'kickstart')) start();
      if (cmd === 'launchctl' && args[0] === 'bootout') state.running = false;
      if (line.includes('/DISABLE')) state.enabled = false;
      if (line.includes('/ENABLE')) state.enabled = true;
      if (cmd === 'schtasks' && args[0] === '/End') {
        if (!state.running) return { status: 1, stdout: '', stderr: 'not running' };
        state.running = false;
      }
      if (cmd === 'schtasks' && args[0] === '/Run') start();
      return ok();
    },
    async fetch(url) {
      assert.equal(url, 'http://127.0.0.1:5181/api/v1/health');
      const up = answers ? answers(state.running) : state.running;
      if (!up) throw new Error('ECONNREFUSED');
      const uptimeSec = Math.floor((state.now - state.startedAt) / 1000);
      return { ok: true, json: async () => ({ version: '3.0.0-alpha.9', uptimeSec }) };
    },
    async sleep(ms) {
      state.now += ms;
    },
    clock: () => state.now,
    readFile: (file) =>
      file === '/etc/systemd/system/axtime.service'
        ? systemdUnit({ command: ['/usr/local/bin/axtime', 'start'], dataDir: '/var/lib/axtime' })
        : null,
    config: () => ({ host: '0.0.0.0', port: 5181, mdnsName: 'axtime' }),
    urls: (_host, port) => [`http://localhost:${port}`, `http://192.168.1.20:${port}`],
  };
  return {
    deps,
    state,
    ran,
    out,
    err,
    io: { out: (/** @type {string} */ t) => out.push(t), err: (t) => err.push(t) },
  };
}

test('refusals: not installed, sudo on Linux, no sudo on a Mac, administrator on Windows', () => {
  assert.match(
    controlRefusal(aMachine({ installed: false }), 'stop') ?? '',
    /isn’t installed as a service.*nothing to stop[\s\S]*Ctrl\+C[\s\S]*sudo axtime install-service/,
  );
  assert.equal(
    controlRefusal(aMachine({ admin: false }), 'stop'),
    'Run it with sudo: sudo axtime stop',
  );
  // Anyone may look.
  assert.equal(controlRefusal(aMachine({ admin: false }), 'status'), null);
  assert.equal(controlRefusal(aMachine(), 'restart'), null);
  assert.match(controlRefusal(aMachine({ systemd: false }), 'status') ?? '', /no systemd/);
  assert.match(
    controlRefusal(aMachine({ platform: 'darwin', admin: true }), 'start') ?? '',
    /without sudo/,
  );
  assert.equal(
    controlRefusal(aMachine({ platform: 'darwin', admin: false, uid: 501 }), 'stop'),
    null,
  );
  assert.match(
    controlRefusal(aMachine({ platform: 'win32', admin: false }), 'status') ?? '',
    /Run as administrator/,
  );
  assert.match(
    controlRefusal(aMachine({ platform: 'win32', admin: false, installed: false }), 'stop') ?? '',
    /axtime\.exe install-service[\s\S]*If it is installed.*Run as administrator/,
  );
  assert.match(controlRefusal(aMachine({ platform: 'freebsd' }), 'stop') ?? '', /freebsd/);
});

test('service manager commands per system', () => {
  const linux = aMachine();
  assert.deepEqual(controlSteps(linux, 'stop', 'running'), [['systemctl', 'stop', 'axtime']]);
  assert.deepEqual(controlSteps(linux, 'restart', 'stopped'), [['systemctl', 'restart', 'axtime']]);

  const mac = aMachine({ platform: 'darwin', uid: 501, admin: false, home: '/Users/sam' });
  assert.deepEqual(controlSteps(mac, 'stop', 'running'), [
    ['launchctl', 'bootout', 'gui/501/me.axti.rm'],
  ]);
  assert.deepEqual(controlSteps(mac, 'stop', 'stopped'), []);
  assert.deepEqual(controlSteps(mac, 'start', 'stopped'), [
    ['launchctl', 'bootstrap', 'gui/501', '/Users/sam/Library/LaunchAgents/me.axti.rm.plist'],
  ]);
  assert.deepEqual(controlSteps(mac, 'start', 'starting'), [
    ['launchctl', 'kickstart', 'gui/501/me.axti.rm'],
  ]);
  assert.deepEqual(controlSteps(mac, 'restart', 'running'), [
    ['launchctl', 'kickstart', '-k', 'gui/501/me.axti.rm'],
  ]);

  // The every-minute trigger would start an ended task again, so stop turns it off.
  const win = aMachine({ platform: 'win32' });
  assert.deepEqual(controlSteps(win, 'stop', 'running'), [
    ['schtasks', '/Change', '/TN', 'AXti.me RM', '/DISABLE'],
    ['schtasks', '/End', '/TN', 'AXti.me RM'],
  ]);
  assert.deepEqual(controlSteps(win, 'restart', 'running'), [
    ['schtasks', '/Change', '/TN', 'AXti.me RM', '/ENABLE'],
    ['schtasks', '/End', '/TN', 'AXti.me RM'],
    ['schtasks', '/Run', '/TN', 'AXti.me RM'],
  ]);
});

test('serviceState reads each service manager; serviceDataDir finds the folder', () => {
  const linux = aComputer({ running: false, enabled: true });
  assert.deepEqual(serviceState(linux.deps), { state: 'stopped', atBoot: true });
  const failed = aComputer();
  failed.deps.exec = (_cmd, args) => ({
    status: 3,
    stdout: args[0] === 'is-active' ? 'failed\n' : 'disabled\n',
    stderr: '',
  });
  assert.deepEqual(serviceState(failed.deps), { state: 'failed', atBoot: false });
  assert.equal(serviceDataDir(linux.deps), '/var/lib/axtime');

  const mac = aComputer({ machine: { platform: 'darwin', admin: false, uid: 501 } });
  assert.deepEqual(serviceState(mac.deps), { state: 'running', atBoot: true });

  const win = aComputer({ machine: { platform: 'win32' }, running: false, enabled: false });
  assert.deepEqual(serviceState(win.deps), { state: 'stopped', atBoot: false });
  assert.equal(serviceDataDir(win.deps), 'C:\\ProgramData\\AXtime');
});

test('linux: stop, then start, then status', async () => {
  const pi = aComputer();
  assert.equal(await runControl('stop', pi.io, pi.deps), 0);
  assert.deepEqual(pi.ran, ['systemctl stop axtime']);
  assert.match(
    pi.out.join('\n'),
    /AXti.me is stopped\.\nIt starts again when the computer starts, or now with: sudo axtime start/,
  );

  pi.out.length = 0;
  assert.equal(await runControl('status', pi.io, pi.deps), 3);
  assert.match(
    pi.out.join('\n'),
    /service: stopped \(starts with the computer\)[\s\S]*Start it with: sudo axtime start/,
  );

  pi.out.length = 0;
  assert.equal(await runControl('start', pi.io, pi.deps), 0);
  assert.deepEqual(pi.ran, ['systemctl stop axtime', 'systemctl start axtime']);
  assert.deepEqual(pi.out, [
    'AXti.me is running.',
    'Open it at: http://192.168.1.20:5181',
    '        or: http://axtime.local:5181',
  ]);

  pi.out.length = 0;
  assert.equal(await runControl('status', pi.io, pi.deps), 0);
  assert.deepEqual(pi.out, [
    'AXti.me service: running (starts with the computer)',
    'Data folder: /var/lib/axtime',
    'Version: 3.0.0-alpha.9',
    'Open it at: http://192.168.1.20:5181',
    '        or: http://axtime.local:5181',
  ]);
});

test('start when running and stop when stopped change nothing', async () => {
  const up = aComputer();
  assert.equal(await runControl('start', up.io, up.deps), 0);
  assert.equal(up.out[0], 'AXti.me is already running.');
  assert.deepEqual(up.ran, []);
  const down = aComputer({ running: false });
  assert.equal(await runControl('stop', down.io, down.deps), 0);
  assert.deepEqual(down.out, ['AXti.me is already stopped.']);
  assert.deepEqual(down.ran, []);
});

test('restart waits for the new server, not the old one on its way out', async () => {
  const pi = aComputer();
  // The old server answers once more before it goes.
  let calls = 0;
  const realExec = pi.deps.exec;
  pi.deps.exec = (cmd, args) => {
    const r = realExec(cmd, args);
    if (args[0] === 'restart') {
      pi.state.startedAt = -60_000;
      calls++;
    }
    return r;
  };
  const realSleep = pi.deps.sleep;
  pi.deps.sleep = async (ms) => {
    // The new one comes up after the first second.
    if (calls === 1) {
      pi.state.startedAt = pi.state.now;
      calls++;
    }
    await realSleep(ms);
  };
  assert.equal(await runControl('restart', pi.io, pi.deps), 0);
  assert.ok(pi.state.now >= 1000, 'it waited rather than take the old answer');
  assert.equal(pi.out[0], 'AXti.me is running again.');
});

test('a start that never answers points to the log', async () => {
  const pi = aComputer({ running: false, answers: () => false });
  pi.deps.waitMs = 5000;
  assert.equal(await runControl('start', pi.io, pi.deps), 1);
  assert.match(
    pi.err.join('\n'),
    /started but doesn’t answer yet\. See why with: journalctl -u axtime -n 50/,
  );
});

test('a stop that leaves something answering says so', async () => {
  const pi = aComputer({ answers: () => true });
  assert.equal(await runControl('stop', pi.io, pi.deps), 1);
  assert.match(pi.err.join('\n'), /still answers on port 5181: perhaps a copy started by hand/);
});

test('a failing service manager command is reported', async () => {
  const pi = aComputer({ fail: 'systemctl stop' });
  assert.equal(await runControl('stop', pi.io, pi.deps), 1);
  assert.deepEqual(pi.err, ['systemctl stop axtime failed: Access denied']);
});

test('not installed: status exits 3, stop exits 1, nothing runs', async () => {
  const none = aComputer({ machine: { installed: false } });
  assert.equal(await runControl('status', none.io, none.deps), 3);
  assert.equal(await runControl('stop', none.io, none.deps), 1);
  assert.deepEqual(none.ran, []);
});

test('mac: stop unloads the agent, start loads it again', async () => {
  const mac = aComputer({
    machine: { platform: 'darwin', admin: false, uid: 501, home: '/Users/sam' },
  });
  assert.equal(await runControl('stop', mac.io, mac.deps), 0);
  assert.match(mac.out.join('\n'), /when you next sign in, or now with: axtime start/);
  assert.equal(await runControl('start', mac.io, mac.deps), 0);
  assert.deepEqual(mac.ran, [
    'launchctl bootout gui/501/me.axti.rm',
    'launchctl bootstrap gui/501 /Users/sam/Library/LaunchAgents/me.axti.rm.plist',
  ]);
});

test('windows: stop turns the task off, start turns it on and runs it', async () => {
  const win = aComputer({ machine: { platform: 'win32' } });
  assert.equal(await runControl('stop', win.io, win.deps), 0);
  assert.match(
    win.out.join('\n'),
    /stays stopped, also after the computer restarts, until: axtime\.exe start/,
  );
  win.out.length = 0;
  assert.equal(await runControl('status', win.io, win.deps), 3);
  assert.match(win.out[0], /stopped \(doesn’t start with the computer\)/);
  assert.equal(await runControl('restart', win.io, win.deps), 0);
  assert.deepEqual(win.ran, [
    'schtasks /Change /TN AXti.me RM /DISABLE',
    'schtasks /End /TN AXti.me RM',
    'schtasks /Change /TN AXti.me RM /ENABLE',
    // Not running: ending it fails, and that is fine.
    'schtasks /End /TN AXti.me RM',
    'schtasks /Run /TN AXti.me RM',
  ]);
});

test('status without sudo says the port is a guess when the settings can’t be read', async () => {
  const pi = aComputer({ machine: { admin: false } });
  pi.deps.config = () => ({ host: '0.0.0.0', port: 5181, mdnsName: 'axtime', guessed: true });
  assert.equal(await runControl('status', pi.io, pi.deps), 0);
  assert.match(
    pi.out.join('\n'),
    /only be read with sudo, so this assumes port 5181.*sudo axtime status/,
  );
});

test('windows restart waits for the old copy to end before running the task again', async () => {
  const win = aComputer({ machine: { platform: 'win32' } });
  // The old copy takes three seconds to exit after End.
  let endedAt = -1;
  const realExec = win.deps.exec;
  win.deps.exec = (cmd, args) => {
    if (cmd === 'powershell.exe' && endedAt >= 0 && win.state.now - endedAt < 3000) {
      return { status: 0, stdout: 'Running\r\n', stderr: '' };
    }
    if (cmd === 'schtasks' && args[0] === '/Run') {
      assert.ok(win.state.now - endedAt >= 3000, 'Run only once the old copy has ended');
    }
    const r = realExec(cmd, args);
    if (cmd === 'schtasks' && args[0] === '/End') endedAt = win.state.now;
    return r;
  };
  assert.equal(await runControl('restart', win.io, win.deps), 0);
  assert.equal(win.out[0], 'AXti.me is running again.');
});

test('status and stop while the service is stopped but a hand-started copy answers', async () => {
  const pi = aComputer({ running: false, answers: () => true });
  assert.equal(await runControl('status', pi.io, pi.deps), 3);
  assert.match(
    pi.out.join('\n'),
    /answers on port 5181 \(version 3.0.0-alpha.9\), but not the service/,
  );
  assert.equal(await runControl('stop', pi.io, pi.deps), 1);
  assert.match(pi.err.join('\n'), /still answers on port 5181/);
  assert.deepEqual(pi.ran, []);
});

test('windows restart gives up when the old copy never ends', async () => {
  const win = aComputer({ machine: { platform: 'win32' } });
  const realExec = win.deps.exec;
  win.deps.exec = (cmd, args) =>
    cmd === 'powershell.exe'
      ? { status: 0, stdout: 'Running\r\n', stderr: '' }
      : realExec(cmd, args);
  assert.equal(await runControl('restart', win.io, win.deps), 1);
  assert.match(win.err.join('\n'), /didn’t end within 15 seconds/);
  assert.ok(!win.ran.some((line) => line.includes('/Run')));
});

test('restart doesn’t take the old server’s answer for the new one', async () => {
  const pi = aComputer();
  // systemctl restart "returns" but the old server (60 s old) keeps answering for 3 s.
  const realExec = pi.deps.exec;
  pi.deps.exec = (cmd, args) => {
    const r = realExec(cmd, args);
    if (args[0] === 'restart') pi.state.startedAt = -60_000;
    return r;
  };
  const realSleep = pi.deps.sleep;
  pi.deps.sleep = async (ms) => {
    await realSleep(ms);
    if (pi.state.now === 3000) pi.state.startedAt = 3000;
  };
  assert.equal(await runControl('restart', pi.io, pi.deps), 0);
  assert.equal(pi.state.now, 3000);
});
