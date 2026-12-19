// SPDX-License-Identifier: AGPL-3.0-only

// `axtime start | stop | restart | status` for the installed service: the systemd unit, launchd
// agent or scheduled task that `install-service` made (service.js). Without them, a Pi owner has
// to know `systemctl`, and typing `axtime start` ran a second copy in the terminal that failed
// on the port the service already held (and, under sudo, opened root's empty data folder).
//
// `start` only goes to the service when someone typed it, no data folder was given and a service
// is installed (cli.js); otherwise it runs AXti.me in the terminal as before. The service itself
// runs `start --service`, which never comes here.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MAC_LABEL, WIN_TASK } from './service.js';
import { installedDataDir } from './upgrade.js';

/** @typedef {import('./service.js').Machine} Machine */
/** @typedef {'start' | 'stop' | 'restart' | 'status'} ControlCommand */

/**
 * What the service manager says. `starting` is in between: systemd still starting it, launchd
 * holding it back after a crash, or a Windows task that is on but not running (its every-minute
 * trigger starts it again).
 * @typedef {'running' | 'starting' | 'stopped' | 'failed'} ServiceState
 */

/**
 * @typedef {object} ControlDeps
 * @property {Machine} machine
 * @property {(cmd: string, args: string[]) => { status: number | null, stdout: string,
 *   stderr: string }} exec
 * @property {(url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean,
 *   json: () => Promise<unknown> }>} fetch
 * @property {(ms: number) => Promise<void>} sleep
 * @property {() => number} clock
 * @property {(file: string) => string | null} readFile
 * @property {(dataDir: string | null) => { host: string, port: number, mdnsName: string,
 *   guessed?: boolean }} config The service's port and names, from its config file; the defaults
 *   when there is none, with `guessed` when there is one this user can't read (Linux without sudo).
 * @property {(host: string, port: number) => string[]} urls The addresses to open it at.
 * @property {number} [waitMs] How long `start` and `restart` wait for it to answer.
 */

/**
 * A command as people type it on this computer.
 * @param {Machine} machine
 * @param {string} command
 */
function typed(machine, command) {
  if (machine.platform === 'linux') return `sudo axtime ${command}`;
  if (machine.platform === 'win32') return `axtime.exe ${command}`;
  return `axtime ${command}`;
}

/**
 * Why the command can't go ahead here, or null.
 * @param {Machine} machine
 * @param {ControlCommand} command
 * @returns {string | null}
 */
export function controlRefusal(machine, command) {
  const { platform } = machine;
  if (platform !== 'linux' && platform !== 'darwin' && platform !== 'win32') {
    return `${command} doesn’t support ${platform}.`;
  }
  if (platform === 'linux' && !machine.systemd) {
    return 'This Linux has no systemd, so there is no AXti.me service to control.';
  }
  if (!machine.installed) {
    const what = command === 'status' ? 'nothing to show' : `nothing to ${command}`;
    const lines = [
      `AXti.me isn’t installed as a service on this computer, so there is ${what}.`,
      'A copy started by hand stops with Ctrl+C in its window.',
      `To have it start with the computer: ${typed(machine, 'install-service')}`,
    ];
    // A Command Prompt that isn't elevated may not see the SYSTEM task.
    if (platform === 'win32' && !machine.admin) {
      lines.push(
        'If it is installed, run this from a Command Prompt opened with "Run as administrator".',
      );
    }
    return lines.join('\n');
  }
  // systemctl and launchctl show the state to anyone; changing it needs the right user.
  if (platform === 'linux' && !machine.admin && command !== 'status') {
    return `Run it with sudo: sudo axtime ${command}`;
  }
  if (platform === 'darwin' && machine.admin) {
    return 'Run it without sudo: the service belongs to the signed-in user.';
  }
  if (platform === 'win32' && !machine.admin) {
    return 'Run it from a Command Prompt opened with "Run as administrator".';
  }
  return null;
}

/** @param {Machine} machine */
function macTarget(machine) {
  return `gui/${machine.uid}/${MAC_LABEL}`;
}

/** @param {Machine} machine */
function macPlist(machine) {
  return path.posix.join(machine.home, 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`);
}

/**
 * Asks the service manager how the service is doing.
 * @param {Pick<ControlDeps, 'machine' | 'exec'>} deps
 * @returns {{ state: ServiceState, atBoot: boolean }}
 */
export function serviceState({ machine, exec }) {
  if (machine.platform === 'linux') {
    // is-active and is-enabled print their answer and exit non-zero for most of them.
    const active = exec('systemctl', ['is-active', 'axtime']).stdout.trim();
    const enabled = exec('systemctl', ['is-enabled', 'axtime']).stdout.trim();
    /** @type {ServiceState} */
    let state = 'stopped';
    if (active === 'active') state = 'running';
    else if (active === 'activating' || active === 'reloading') state = 'starting';
    else if (active === 'failed') state = 'failed';
    return { state, atBoot: enabled === 'enabled' };
  }
  if (machine.platform === 'darwin') {
    // Not loaded: stopped (it loads again at the next sign-in, from its plist).
    const printed = exec('launchctl', ['print', macTarget(machine)]);
    if (printed.status !== 0) return { state: 'stopped', atBoot: true };
    return {
      state: /^\s*state = running\s*$/m.test(printed.stdout) ? 'running' : 'starting',
      atBoot: true,
    };
  }
  // Windows: the state's name in English whatever the language (schtasks' text is translated).
  const shown = exec('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `(Get-ScheduledTask -TaskName '${WIN_TASK}').State`,
  ]).stdout.trim();
  if (shown === 'Running') return { state: 'running', atBoot: true };
  if (shown === 'Disabled') return { state: 'stopped', atBoot: false };
  return { state: 'starting', atBoot: true };
}

/**
 * The service manager commands for start, stop or restart, given its state now.
 * @param {Machine} machine
 * @param {'start' | 'stop' | 'restart'} command
 * @param {ServiceState} state
 * @returns {string[][]}
 */
export function controlSteps(machine, command, state) {
  if (machine.platform === 'linux') return [['systemctl', command, 'axtime']];
  if (machine.platform === 'darwin') {
    const loaded = state !== 'stopped';
    const domain = `gui/${machine.uid}`;
    if (command === 'stop') return loaded ? [['launchctl', 'bootout', macTarget(machine)]] : [];
    if (!loaded) return [['launchctl', 'bootstrap', domain, macPlist(machine)]];
    // Loaded but held back after crashes: kickstart starts it now.
    return [
      ['launchctl', 'kickstart', ...(command === 'restart' ? ['-k'] : []), macTarget(machine)],
    ];
  }
  // Windows. Ending the task alone isn't enough: its every-minute trigger (service.js) would start
  // it again, so stop turns the task off, and start turns it back on.
  const task = ['/TN', WIN_TASK];
  if (command === 'stop') {
    return [
      ['schtasks', '/Change', ...task, '/DISABLE'],
      ['schtasks', '/End', ...task],
    ];
  }
  return [
    ['schtasks', '/Change', ...task, '/ENABLE'],
    ...(command === 'restart' ? [['schtasks', '/End', ...task]] : []),
    ['schtasks', '/Run', ...task],
  ];
}

/**
 * The data folder the installed service uses, or null when it can't be found.
 * @param {Pick<ControlDeps, 'machine' | 'exec' | 'readFile'>} deps
 * @returns {string | null}
 */
export function serviceDataDir({ machine, exec, readFile }) {
  if (machine.platform !== 'win32') return installedDataDir(machine, readFile);
  const task = exec('schtasks', ['/Query', '/TN', WIN_TASK, '/XML']);
  const m = task.status === 0 && /<WorkingDirectory>([^<]*)<\/WorkingDirectory>/.exec(task.stdout);
  return m ? m[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&') : null;
}

/** @param {{ host: string, port: number }} config */
function healthUrl(config) {
  const host = ['0.0.0.0', '::', ''].includes(config.host) ? '127.0.0.1' : config.host;
  return `http://${host.includes(':') ? `[${host}]` : host}:${config.port}/api/v1/health`;
}

/**
 * What AXti.me answers on its port right now, or null.
 * @param {ControlDeps} deps
 * @param {{ host: string, port: number }} config
 * @returns {Promise<{ version: string, uptimeSec: number } | null>}
 */
async function health(deps, config) {
  try {
    const res = await deps.fetch(healthUrl(config), { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const body = /** @type {{ version?: unknown, uptimeSec?: unknown }} */ (await res.json());
    return {
      version: String(body.version ?? '?'),
      uptimeSec: typeof body.uptimeSec === 'number' ? body.uptimeSec : 0,
    };
  } catch {
    return null;
  }
}

/**
 * Waits until the check passes, polling once a second.
 * @param {ControlDeps} deps
 * @param {() => Promise<boolean>} check
 * @param {number} ms
 */
async function waitUntil(deps, check, ms) {
  const until = deps.clock() + ms;
  for (;;) {
    if (await check()) return true;
    if (deps.clock() >= until) return false;
    await deps.sleep(1000);
  }
}

/** Where to look when it won't start. @param {Machine} machine @param {string | null} dataDir */
function logHint(machine, dataDir) {
  if (machine.platform === 'linux') return 'See why with: journalctl -u axtime -n 50';
  const logs = dataDir
    ? path[machine.platform === 'win32' ? 'win32' : 'posix'].join(dataDir, 'logs')
    : null;
  return logs ? `See why in the logs in ${logs}` : 'See why in the logs folder in its data folder.';
}

/**
 * The lines that say where to open it.
 * @param {ControlDeps} deps
 * @param {{ host: string, port: number, mdnsName: string }} config
 */
function openAt(deps, config) {
  const urls = deps.urls(config.host, config.port);
  const lines = [`Open it at: ${urls.find((u) => !/\/\/localhost[:/]/.test(u)) ?? urls[0]}`];
  if (config.mdnsName && (config.host === '0.0.0.0' || config.host === '::')) {
    lines.push(`        or: http://${config.mdnsName}.local:${config.port}`);
  }
  return lines;
}

/** @param {{ port: number }} config */
function stillAnswers(config) {
  return `The service is stopped, but something still answers on port ${config.port}: perhaps a copy started by hand (Ctrl+C in its window stops it).`;
}

/** @param {Machine} machine */
function afterStop(machine) {
  if (machine.platform === 'linux') {
    return `It starts again when the computer starts, or now with: ${typed(machine, 'start')}`;
  }
  if (machine.platform === 'darwin') {
    return `It starts again when you next sign in, or now with: ${typed(machine, 'start')}`;
  }
  return `It stays stopped, also after the computer restarts, until: ${typed(machine, 'start')}`;
}

/**
 * Runs start, stop, restart or status for the installed service. Resolves to the exit code:
 * for status, 0 when it runs and answers, 3 when it doesn't (as `systemctl status` does).
 * @param {ControlCommand} command
 * @param {{ out: (text: string) => void, err: (text: string) => void }} io
 * @param {ControlDeps} deps
 * @returns {Promise<number>}
 */
export async function runControl(command, io, deps) {
  const { machine } = deps;
  const refused = controlRefusal(machine, command);
  if (refused) {
    io.err(refused);
    return command === 'status' && !machine.installed ? 3 : 1;
  }
  const dataDir = serviceDataDir(deps);
  const config = deps.config(dataDir);
  const before = serviceState(deps);

  if (command === 'status') {
    const answer = await health(deps, config);
    const atBoot =
      machine.platform === 'darwin'
        ? 'starts when you sign in'
        : before.atBoot
          ? 'starts with the computer'
          : 'doesn’t start with the computer';
    const shown = {
      running: 'running',
      starting: 'starting (or stopping again after a crash)',
      stopped: 'stopped',
      failed: 'stopped after an error',
    }[before.state];
    io.out(`AXti.me service: ${shown} (${atBoot})`);
    if (dataDir) io.out(`Data folder: ${dataDir}`);
    if (config.guessed) {
      io.out(
        `(Its settings can only be read with sudo, so this assumes port ${config.port}. Changed the port or name? Run: sudo axtime status)`,
      );
    }
    if (answer && before.state !== 'running') {
      // 0 means the service runs: an answer while it doesn't comes from something else.
      io.out(
        `Something answers on port ${config.port} (version ${answer.version}), but not the service: perhaps a copy started by hand.`,
      );
      return 3;
    }
    if (answer) {
      io.out(`Version: ${answer.version}`);
      for (const line of openAt(deps, config)) io.out(line);
      return 0;
    }
    if (before.state === 'running' || before.state === 'starting') {
      io.out(`It doesn’t answer on port ${config.port} yet. ${logHint(machine, dataDir)}`);
    } else {
      io.out(`Start it with: ${typed(machine, 'start')}`);
      if (before.state === 'failed') io.out(logHint(machine, dataDir));
    }
    return 3;
  }

  if (command === 'start' && before.state === 'running') {
    io.out('AXti.me is already running.');
    for (const line of openAt(deps, config)) io.out(line);
    return 0;
  }
  if (command === 'stop' && before.state === 'stopped') {
    if (await health(deps, config)) {
      io.err(stillAnswers(config));
      return 1;
    }
    io.out('AXti.me is already stopped.');
    return 0;
  }

  // What answers before a restart: the old server, to tell apart from the new one below.
  const old = command === 'restart' ? await health(deps, config) : null;
  const startedAt = deps.clock();
  for (const [cmd, ...args] of controlSteps(machine, command, before.state)) {
    const done = deps.exec(cmd, args);
    // Ending a Windows task that isn't running fails, and that is fine.
    if (done.status !== 0 && !(cmd === 'schtasks' && args[0] === '/End')) {
      const detail = (done.stderr || done.stdout).trim();
      io.err(`${[cmd, ...args].join(' ')} failed${detail ? `: ${detail}` : ''}`);
      return 1;
    }
    // The task runs one copy at a time (IgnoreNew): a Run while the old one is still exiting
    // would be ignored, and the restart left to the every-minute trigger.
    if (cmd === 'schtasks' && args[0] === '/End' && command === 'restart') {
      const ended = await waitUntil(
        deps,
        async () => serviceState(deps).state !== 'running',
        15_000,
      );
      if (!ended) {
        io.err('The running AXti.me didn’t end within 15 seconds, so it wasn’t started again.');
        return 1;
      }
    }
  }

  if (command === 'stop') {
    const gone = await waitUntil(deps, async () => !(await health(deps, config)), 20_000);
    if (!gone) {
      io.err(stillAnswers(config));
      return 1;
    }
    io.out('AXti.me is stopped.');
    io.out(afterStop(machine));
    return 0;
  }

  // A restart must be answered by the new server, not the old one on its way out. Uptime is
  // whole seconds rounded down, so a server under elapsed + 1 s is new only when the old one was
  // at least 2 s old. One younger than that (a restart right after a start) can't be told apart;
  // then the service managers vouch: systemctl restart and launchctl kickstart -k end the old
  // one before they return, and on Windows the task was seen to end above.
  let sawDown = false;
  const fresh = await waitUntil(
    deps,
    async () => {
      const answer = await health(deps, config);
      if (!answer) {
        sawDown = true;
        return false;
      }
      if (command === 'start' || !old || old.uptimeSec < 2 || sawDown) return true;
      return answer.uptimeSec * 1000 < deps.clock() - startedAt + 1000;
    },
    deps.waitMs ?? 60_000,
  );
  if (!fresh) {
    io.err(`AXti.me was ${command}ed but doesn’t answer yet. ${logHint(machine, dataDir)}`);
    return 1;
  }
  io.out(`AXti.me is running${command === 'restart' ? ' again' : ''}.`);
  for (const line of openAt(deps, config)) io.out(line);
  return 0;
}

/**
 * The real machine.
 * @returns {Pick<ControlDeps, 'exec' | 'fetch' | 'sleep' | 'clock' | 'readFile'>}
 */
export function realControlDeps() {
  return {
    exec(cmd, args) {
      const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
      if (r.error) return { status: null, stdout: '', stderr: r.error.message };
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    clock: () => Date.now(),
    readFile(file) {
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
  };
}
