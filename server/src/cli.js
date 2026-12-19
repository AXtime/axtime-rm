// SPDX-License-Identifier: AGPL-3.0-only

// The `axtime` command (phase-08 P8.2). The single executable runs it; from a source checkout
// it is `node server/src/cli.js <command>`. A small hand-written parser (node:util parseArgs):
// the commands are few and fixed.
//
//   axtime [start]                         run the server (the default)
//   axtime doctor                          check this machine; paste the output when asking for help
//   axtime reset-password <user> [--club <short name>]
//   axtime demo [refresh|remove]           add (refresh, or remove) the demo club
//   axtime backup [--out <file>] | restore <file>   (P8.5)
//   axtime import-rm <backup> [--club <short name>] [--dry-run] [--cone-penalty scored|setting]  (P9.4)
//   axtime install-service | uninstall-service   start with the computer (P8.3, ADR 004)
//   axtime start | stop | restart | status   control the installed service (cli/control.js)
//   axtime timer-test [--out <folder>] [--no-browser]   record a timer, no setup needed (P5.9)
//   axtime replay <file.axtrec> [--until <n|HH:MM>] [--speed instant|<n>] [--serve] [--report <file>]  (P17.4)
//   axtime upgrade [--list] [--to <version>] [--yes] [--stable]   replace the installed service
//   axtime --version | --help
//
// Options for every command: --data-dir <folder> (or AXTIME_DATA_DIR), and --service, which the
// service installers (P8.3) pass so a service uses the machine-wide data folder.

import { accessSync, constants, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultDataDir } from './dataDir.js';
import { BUILD, VERSION } from './version.js';

/** The commands that open the data folder and run once, then end. */
const DATA_COMMANDS = ['doctor', 'reset-password', 'demo', 'backup', 'restore', 'import-rm'];

export const HELP = `AXti.me RM ${VERSION}: autocross registration, timing and live results.

Usage: axtime [command] [options]

Commands:
  start                    Run AXti.me (what happens with no command). When AXti.me is
                           installed as a service, starts the service instead.
  stop                     Stop the installed service (Linux: run with sudo).
  restart                  Restart the installed service, for example after changing
                           axtime.config.json (Linux: run with sudo).
  status                   Show whether the installed service is running, and where to
                           open it.
  doctor                   Check this computer and print a report to paste when asking for help.
  reset-password <user>    Give a user a temporary password (add --club <short name> or
                           --owner when more than one account has that name).
  demo                     Add the demo club: made-up members, a season of events and
                           today's event, to try things out beside your own club.
  demo refresh             Remove the demo club and add it again, fresh, with today's dates.
  demo remove              Remove the demo club again (no other club is touched).
  backup [--out <file>]    Make a backup now (kept in the data folder's backups folder).
  restore <file>           Restore a backup (.axtbak), or a USB live backup (the drive, its
                           AXtime Backup folder or the .db in it). Stop AXti.me first; what
                           is there now is kept as a backup.
  import-rm <backup>       Bring a club's history over from an RM 2.x backup (the zip, or the
                           unzipped folder): members, seasons, events, runs and results.
                           --club <short name> imports into a club you already made;
                           --dry-run only shows what is in the backup. Stop AXti.me first.
                           --cone-penalty setting rescores events whose results used
                           another cone penalty than their setting (default: keep them).
  install-service          Start AXti.me whenever the computer starts (and after a crash).
                           Linux: run with sudo. Windows: run as administrator.
  uninstall-service        Stop that again. Your data stays where it is.
  upgrade                  Replace the installed service with another release: lists recent
                           releases (test versions too), asks which one, downloads and checks
                           it, makes a backup and installs it, and puts the old one back if
                           the new one doesn't start. Linux: run with sudo. Not on Windows.
                           --list only lists them; --to <version> picks one without asking;
                           --yes doesn't ask before stopping AXti.me; --stable hides test
                           versions.
  timer-test               Watch and record what a timer sends, without setting anything up.
                           Opens the timer test page on this computer only; recordings go
                           to ./axtime-captures (or --out <folder>). Ctrl+C ends it.
                           --no-browser prints the address instead of opening it.
  replay <file.axtrec>     Replay an event-day recording on a throwaway copy and check that
                           this RM gets the same results, input by input. Your data is not
                           touched. --until <input number or HH:MM> stops there;
                           --speed 1 (or 5) replays at real (or 5x) speed instead of at once;
                           --serve keeps the replayed day running to look at (prints the
                           address and a sign-in); --report <file> writes the result as JSON.

Options:
  --data-dir <folder>      Where the database, settings, logs and uploads live
                           (or set AXTIME_DATA_DIR).
  --service                Use the data folder of the installed service.
  --version                Print the version.
  --help                   Print this help.

The port and the network address are set in axtime.config.json in the data folder.`;

/**
 * @typedef {object} CliIo
 * @property {Record<string, string | undefined>} env
 * @property {string} cwd
 * @property {(text: string) => void} out
 * @property {(text: string) => void} err
 */

/**
 * Runs one command. Resolves to the exit code; `start` resolves once the server is up and leaves
 * it running.
 * @param {string[]} argv Arguments after the program name.
 * @param {CliIo} io
 * @returns {Promise<number>}
 */
export async function runCli(argv, io) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      tokens: true,
      options: {
        'data-dir': { type: 'string' },
        service: { type: 'boolean', default: false },
        club: { type: 'string' },
        owner: { type: 'boolean', default: false },
        out: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        'cone-penalty': { type: 'string' },
        'no-browser': { type: 'boolean', default: false },
        list: { type: 'boolean', default: false },
        to: { type: 'string' },
        yes: { type: 'boolean', short: 'y', default: false },
        stable: { type: 'boolean', default: false },
        until: { type: 'string' },
        speed: { type: 'string' },
        serve: { type: 'boolean', default: false },
        report: { type: 'string' },
        version: { type: 'boolean', short: 'v', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    io.err(`${err instanceof Error ? err.message : String(err)}\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command = 'start', ...rest] = positionals;

  if (values.version) {
    io.out(`${VERSION}${BUILD ? ` (${BUILD.commit})` : ''}`);
    return 0;
  }
  if (values.help || command === 'help') {
    io.out(HELP);
    return 0;
  }

  // One place decides the data folder; everything below reads AXTIME_DATA_DIR from `env`.
  const folderGiven = Boolean(values['data-dir'] || io.env.AXTIME_DATA_DIR);
  const chosenDir = path.resolve(
    io.cwd,
    values['data-dir'] ||
      io.env.AXTIME_DATA_DIR ||
      defaultDataDir({
        platform: process.platform,
        env: io.env,
        home: os.homedir(),
        cwd: io.cwd,
        packaged: BUILD !== null,
        // An installed service uses the machine-wide folder, except on macOS, where it is a
        // launchd agent of the signed-in user.
        service: values.service || (command === 'install-service' && process.platform !== 'darwin'),
      }),
  );
  let dataDir = chosenDir;
  /** @type {Record<string, string | undefined>} */
  let ownerEnv = {};
  // Linux, under sudo: the installed service's folder, as its owner (cli/runAsOwner.js).
  if (process.platform === 'linux' && DATA_COMMANDS.includes(command)) {
    const {
      becomeOwner,
      canOpenDir,
      canReadFile,
      cannotOpenNote,
      canWriteTo,
      fileProblem,
      installedServiceDir,
      ownerOf,
      planForRoot,
    } = await import('./cli/runAsOwner.js');
    const uid = process.getuid?.() ?? -1;
    const plan = planForRoot({
      platform: process.platform,
      uid,
      command,
      folderGiven,
      packaged: BUILD !== null,
      installedDir: uid === 0 ? installedServiceDir() : null,
      defaultDir: chosenDir,
      ownerOf,
    });
    dataDir = plan.dataDir;
    if (plan.problem) {
      io.err(plan.problem);
      return 1;
    }
    if (plan.switchTo) {
      becomeOwner(plan.switchTo);
      const { HOME, USER, LOGNAME } = process.env;
      ownerEnv = { HOME, USER, LOGNAME };
      const problem = fileProblem({
        command,
        rest,
        argv,
        // Where the file argument is in argv: an option's value may be the same text.
        fileIndex: parsed.tokens?.filter((t) => t.kind === 'positional')[1]?.index,
        out: values.out,
        cwd: io.cwd,
        user: process.env.USER ?? String(plan.switchTo.uid),
        canRead: canReadFile,
        canWriteTo,
      });
      if (problem) {
        io.err(problem);
        return 1;
      }
    }
    const note = cannotOpenNote({
      platform: process.platform,
      uid,
      command,
      dataDir,
      argv,
      canOpen: canOpenDir,
    });
    if (note) {
      io.err(note);
      return 1;
    }
  }
  const env = { ...io.env, ...ownerEnv, AXTIME_DATA_DIR: dataDir };

  switch (command) {
    // Not in the help: the USB backup's helper process (usb/writerProcess.js), started by the
    // server. It runs until the server tells it to stop or goes away.
    case 'usb-writer': {
      const { runWriterProcess } = await import('./usb/writer.js');
      runWriterProcess();
      return 0;
    }
    // Not in the help: anonymizing an event-day recording off the server's thread
    // (services/anonymizeProcess.js).
    case 'anonymize-recording': {
      if (rest.length !== 2) return usage(io, 'anonymize-recording needs an input and an output');
      const { runAnonymizeCommand } = await import('./services/anonymizeProcess.js');
      return runAnonymizeCommand(path.resolve(io.cwd, rest[0]), path.resolve(io.cwd, rest[1]));
    }
    case 'start': {
      if (rest.length > 0) return usage(io, `start takes no arguments`);
      // Typed `axtime start`, with no folder given, goes to an installed service (cli/control.js).
      // The service runs `start --service`, and a bare `axtime` (a double-click) is left alone.
      if (positionals[0] === 'start' && !values.service && !folderGiven) {
        const service = await import('./cli/service.js');
        const machine = service.probeMachine({ env: io.env, home: os.homedir() });
        if (machine.installed) return control('start', machine, io);
      }
      const { main } = await import('./index.js');
      await main({ env, cwd: io.cwd });
      return Number(process.exitCode ?? 0);
    }
    case 'timer-test': {
      if (rest.length > 0) return usage(io, 'timer-test takes no arguments');
      const { startTimerTest } = await import('./cli/timerTest.js');
      const test = await startTimerTest({
        env: io.env,
        cwd: io.cwd,
        out: values.out,
        browser: !values['no-browser'],
      });
      io.out(
        `Timer test running. Open ${test.url} on this computer.\nRecordings are saved in ${test.capturesDir}\nPress Ctrl+C to stop.`,
      );
      const onSignal = () => {
        test.stop().then(
          () => process.exit(0),
          () => process.exit(1),
        );
      };
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      return 0;
    }
    case 'replay': {
      if (rest.length !== 1) return usage(io, 'replay needs one recording (.axtrec)');
      const { replayFile } = await import('./cli/replay.js');
      const done = await replayFile({
        cwd: io.cwd,
        file: rest[0],
        until: values.until,
        speed: values.speed,
        serve: values.serve,
        report: values.report,
        out: io.out,
      });
      (done.ok ? io.out : io.err)(done.message);
      if (values.serve && done.close) {
        const close = done.close;
        const onSignal = () => {
          close().then(
            () => process.exit(0),
            () => process.exit(1),
          );
        };
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);
      }
      return done.ok ? 0 : 1;
    }
    case 'doctor': {
      if (rest.length > 0) return usage(io, 'doctor takes no arguments');
      const { formatReport, runDoctor } = await import('./cli/doctor.js');
      const { checks, failed } = await runDoctor({ env, cwd: io.cwd });
      io.out(formatReport(checks));
      return failed ? 1 : 0;
    }
    case 'reset-password': {
      if (rest.length !== 1) return usage(io, 'reset-password needs one username');
      if (values.owner && values.club !== undefined) {
        return usage(io, 'Use either --owner or --club, not both');
      }
      const { resetPassword } = await import('./cli/resetPassword.js');
      const done = await resetPassword({
        dataDir,
        username: rest[0],
        clubShort: values.club,
        owner: values.owner,
      });
      (done.ok ? io.out : io.err)(done.message);
      return done.ok ? 0 : 1;
    }
    case 'demo': {
      if (rest.length > 1 || (rest.length === 1 && !['remove', 'refresh'].includes(rest[0]))) {
        return usage(io, 'demo takes no arguments, "refresh" or "remove"');
      }
      const { addDemo, refreshDemo, removeDemo } = await import('./cli/demo.js');
      const done =
        rest[0] === 'remove'
          ? await removeDemo(dataDir)
          : rest[0] === 'refresh'
            ? await refreshDemo(dataDir)
            : await addDemo(dataDir);
      (done.ok ? io.out : io.err)(done.message);
      return done.ok ? 0 : 1;
    }
    case 'backup': {
      if (rest.length > 0) return usage(io, 'backup takes no arguments (use --out <file>)');
      const { backupNow } = await import('./cli/backup.js');
      const done = backupNow({ env, cwd: io.cwd, out: values.out });
      (done.ok ? io.out : io.err)(done.message);
      return done.ok ? 0 : 1;
    }
    case 'restore': {
      if (rest.length !== 1) return usage(io, 'restore needs one backup file');
      const { restoreFile } = await import('./cli/backup.js');
      const done = await restoreFile({ env, cwd: io.cwd, file: rest[0] });
      (done.ok ? io.out : io.err)(done.message);
      return done.ok ? 0 : 1;
    }
    case 'import-rm': {
      if (rest.length !== 1) return usage(io, 'import-rm needs one backup zip or folder');
      const { importRm } = await import('./cli/importRm.js');
      const done = await importRm({
        env,
        cwd: io.cwd,
        file: rest[0],
        club: values.club,
        dryRun: values['dry-run'],
        conePenalty: values['cone-penalty'],
        out: io.out,
      });
      (done.ok ? io.out : io.err)(done.message);
      return done.ok ? 0 : 1;
    }
    case 'install-service':
    case 'uninstall-service': {
      if (rest.length > 0) return usage(io, `${command} takes no arguments`);
      const service = await import('./cli/service.js');
      const machine = service.probeMachine({ env: io.env, home: os.homedir() });
      const refused = service.refusal(machine);
      if (refused) {
        io.err(refused);
        return 1;
      }
      const program = {
        packaged: BUILD !== null,
        path: process.execPath,
        args: BUILD !== null ? [] : [fileURLToPath(import.meta.url)],
      };
      // Looked at before the install, which starts the service and so makes its database.
      const earlierNote =
        command === 'install-service'
          ? service.earlierDataNote({
              handStarted: service.handStartedDataDir({
                platform: process.platform,
                env: io.env,
                home: os.homedir(),
                cwd: io.cwd,
                packaged: BUILD !== null,
                homeOf: service.homeOfUser,
              }),
              dataDir,
              exists: existsSync,
              isSetUp: service.dataDirIsSetUp,
            })
          : null;
      const steps =
        command === 'install-service'
          ? service.planInstall(machine, program, dataDir)
          : service.planUninstall(machine, program);
      const done = service.runSteps(steps, { out: io.out });
      if ('message' in done) {
        io.err(done.message);
        return 1;
      }
      io.out(
        command === 'install-service'
          ? `AXti.me is installed and running. Data folder: ${dataDir}\nCheck it with: ${{ darwin: 'axtime doctor', linux: 'sudo axtime doctor' }[machine.platform] ?? 'axtime doctor --service'}`
          : 'AXti.me no longer starts by itself. Your data folder was left as it was.',
      );
      if (earlierNote) io.out(`\n${earlierNote}`);
      return 0;
    }
    case 'stop':
    case 'restart':
    case 'status': {
      if (rest.length > 0) return usage(io, `${command} takes no arguments`);
      const service = await import('./cli/service.js');
      return control(command, service.probeMachine({ env: io.env, home: os.homedir() }), io);
    }
    case 'upgrade': {
      if (rest.length > 0) return usage(io, 'upgrade takes no arguments (use --to <version>)');
      const [service, upgrade, releases, { DEFAULT_UPDATES_URL, loadConfig }, { GITHUB_REPO }] =
        await Promise.all([
          import('./cli/service.js'),
          import('./cli/upgrade.js'),
          import('./domain/updates/releases.js'),
          import('./config.js'),
          import('./project.js'),
        ]);
      const machine = service.probeMachine({ env: io.env, home: os.homedir() });
      // Only an explicit --data-dir: the service's own folder comes from its unit, never from
      // whatever AXTIME_DATA_DIR the shell has.
      const given = values['data-dir'];
      return upgrade.runUpgrade(
        {
          list: values.list,
          to: values.to,
          yes: values.yes,
          stable: values.stable,
          dataDir: given ? path.resolve(io.cwd, given) : null,
        },
        io,
        {
          ...upgrade.realDeps(machine),
          machine,
          packaged: BUILD !== null,
          target: releases.releaseTarget(process.platform, process.arch),
          runningVersion: VERSION,
          apiUrl: io.env.AXTIME_UPDATES_URL || DEFAULT_UPDATES_URL,
          repo: GITHUB_REPO,
          config: (dir) => {
            // The service's settings: its config file, not this shell's AXTIME_* variables.
            const c = loadConfig({ env: { AXTIME_DATA_DIR: dir }, write: false });
            return { host: c.host, port: c.port, updatesUrl: c.updatesUrl };
          },
        },
      );
    }
    default:
      return usage(io, `Unknown command "${command}".`);
  }
}

/**
 * Runs start, stop, restart or status against the installed service.
 * @param {import('./cli/control.js').ControlCommand} command
 * @param {import('./cli/service.js').Machine} machine
 * @param {CliIo} io
 */
async function control(command, machine, io) {
  const [{ runControl, realControlDeps }, { DEFAULTS, loadConfig }, { lanUrls }] =
    await Promise.all([import('./cli/control.js'), import('./config.js'), import('./lan.js')]);
  return runControl(command, io, {
    ...realControlDeps(),
    machine,
    config: (dir) => {
      const defaults = { host: DEFAULTS.host, port: DEFAULTS.port, mdnsName: DEFAULTS.mdnsName };
      if (!dir) return defaults;
      // The service's folder is private to its user on Linux: without sudo, its settings can't
      // be read (not even seen), and the defaults are only a guess.
      try {
        accessSync(dir, constants.R_OK | constants.X_OK);
      } catch {
        return { ...defaults, guessed: true };
      }
      // The service's settings, not this shell's AXTIME_* variables.
      try {
        const c = loadConfig({ env: { AXTIME_DATA_DIR: dir }, write: false });
        return { host: c.host, port: c.port, mdnsName: c.mdnsName };
      } catch {
        return { ...defaults, guessed: true };
      }
    },
    urls: (host, port) => lanUrls(host, port),
  });
}

/** @param {CliIo} io @param {string} message */
function usage(io, message) {
  io.err(`${message}\n\n${HELP}`);
  return 2;
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2), {
    env: process.env,
    cwd: process.cwd(),
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  });
  if (code !== 0) process.exitCode = code;
}
