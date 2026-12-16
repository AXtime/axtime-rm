// SPDX-License-Identifier: AGPL-3.0-only

// Judging a guided timer test (P5.9): whether each step's events are the ones RM expected, the
// draft `.truth.json` a developer checks before a capture becomes a fixture, and a short report
// (display agreement, clock drift, frame endings, line health).
//
// Pure: the capture session and the stop handler pass in the parsed capture and what RM decoded.

import { findConsole } from './consoles.js';
import { expectedFor, findStep } from './scripts.js';

/** @typedef {import('./scripts.js').Device} Device */
/** @typedef {import('./scripts.js').Expected} Expected */

// The timer's events and the parsers' messages, as hardware/timer.js and
// hardware/parsers/messages.js make them. Written out here, with only what judging reads, so the
// domain doesn't depend on the hardware code.
/**
 * @typedef {{ type: 'start', stamp: string }
 *   | { type: 'finish', rawMs: number, splits: (number | null)[], start?: string, stamp?: string }
 *   | { type: 'split', index: number, ms: number }
 *   | { type: 'resetStart' | 'resetFinish' | 'disconnected' | 'cleared' }
 *   | { type: 'battery', levels: Record<string, number> }
 *   | { type: 'warning', code: string, message: string, sensor?: string, deviceCode?: number }
 * } TimingEvent
 * @typedef {{ kind: string, ms?: number }} DeviceMessage
 * @typedef {{ kind: string, [key: string]: unknown }} CaptureMarker
 * @typedef {{ type: string, [key: string]: unknown }} TruthEvent an event as a truth file states it
 */

/** Button steps are a script of their own; their ids come from the console catalogue. */
export const BUTTON_SCRIPT = 'buttons';
/** The step id of a button the volunteer describes themselves. */
export const RECORD_BUTTON = 'record';

/**
 * One decoded message and the timer's events from it, at `t` ms into the capture.
 * @typedef {{ t: number, message: DeviceMessage, events: TimingEvent[] }} TimelineEntry
 *
 * @typedef {'done' | 'skipped' | 'other'} StepOutcome
 * @typedef {'matched' | 'mismatch' | 'recorded' | 'skipped'} StepVerdict
 * @typedef {'bytes' | 'none' | 'unreadable'} ButtonOutcome
 *
 * What the volunteer said about a button.
 * @typedef {object} ButtonInfo
 * @property {string} [id] the catalogue button, when it's one
 * @property {string} label as printed on the key
 * @property {boolean} [shift] Shift was held
 * @property {string} [does] its function, from BUTTON_FUNCTIONS
 * @property {boolean} [carOnCourse]
 * @property {string} [display] what the console showed afterwards
 *
 * @typedef {object} StepResult
 * @property {string} script
 * @property {string} step
 * @property {StepOutcome | 'unfinished'} outcome what the volunteer answered
 * @property {StepVerdict} verdict
 * @property {Expected[] | null} expected
 * @property {TruthEvent[]} got what the timer reported during the step
 * @property {number} reads serial reads during the step
 * @property {string} [note]
 * @property {ButtonInfo & { outcome: ButtonOutcome }} [button]
 * @property {{ displayMs: number | null, rmMs: number | null, diffMs: number | null }} [display]
 *   `displayMs` null: the volunteer said the display showed no time
 * @property {{ sentMs: number, padByte: number, shownMs: number | null, agree: boolean }} [scoreboard]
 *   a scoreboard step: the time RM sent and what the volunteer read off the board (null: nothing)
 */

/**
 * The fields a truth file states for an event (as in the fixtures' `.truth.json`): no stamps,
 * no messages.
 * @param {TimingEvent} event
 * @returns {TruthEvent}
 */
export function truthEvent(event) {
  switch (event.type) {
    case 'finish':
      return { type: 'finish', rawMs: event.rawMs, splits: event.splits };
    case 'split':
      return { type: 'split', index: event.index, ms: event.ms };
    case 'battery':
      return { type: 'battery', levels: event.levels };
    case 'warning': {
      /** @type {TruthEvent} */
      const out = { type: 'warning', code: event.code };
      if (event.sensor !== undefined) out.sensor = event.sensor;
      if (event.deviceCode !== undefined) out.deviceCode = event.deviceCode;
      return out;
    }
    default:
      return { type: event.type };
  }
}

/**
 * Whether what the timer reported is what was expected: same events in the same order, by type
 * (and split index or warning code where the step names one). Battery reports come whenever a
 * level changes, so they never count against a step.
 * @param {Expected[]} expected
 * @param {TimingEvent[]} events
 */
export function eventsMatch(expected, events) {
  const got = events.filter((e) => e.type !== 'battery');
  if (got.length !== expected.length) return false;
  return expected.every((want, i) => {
    const e = got[i];
    if (e.type !== want.type) return false;
    if (want.index !== undefined && (e.type !== 'split' || e.index !== want.index)) return false;
    if (want.code !== undefined && (e.type !== 'warning' || e.code !== want.code)) return false;
    return true;
  });
}

/**
 * What a step expects on this timer, or null when it only records. A catalogue button expects
 * what the catalogue says for the console's mode, when it says anything.
 * @param {{ script: string, step: string, device: Device | null, splits: number, console?: { id?: string, modeId?: string } }} options
 * @returns {Expected[] | null}
 */
export function stepExpectation({ script, step, device, splits, console: info }) {
  if (script === BUTTON_SCRIPT) {
    const button = findConsole(info?.id)?.buttons.find((b) => b.id === step);
    const expect = button?.expect;
    const patterns =
      info?.modeId && expect && Object.hasOwn(expect, info.modeId)
        ? expect[info.modeId]
        : undefined;
    return patterns ? expectedFor(patterns, { device, splits }) : null;
  }
  const found = findStep(script, step);
  return found ? expectedFor(found.expect, { device, splits }) : null;
}

/**
 * Judges one step from what happened between its begin and end.
 * @param {object} input
 * @param {Expected[] | null} input.expected
 * @param {StepOutcome | 'unfinished'} input.outcome
 * @param {TimelineEntry[]} input.timeline the step's decoded messages
 * @param {number} input.reads serial reads during the step
 * @returns {{ verdict: StepVerdict, got: TruthEvent[], buttonOutcome: ButtonOutcome }}
 */
export function judgeStep({ expected, outcome, timeline, reads }) {
  const events = timeline.flatMap((entry) => entry.events);
  const got = events.map(truthEvent);
  const unreadable = timeline.some(
    (e) => e.message.kind === 'malformed' || e.message.kind === 'unknown',
  );
  /** @type {ButtonOutcome} */
  let buttonOutcome = 'bytes';
  if (reads === 0) buttonOutcome = 'none';
  else if (unreadable && events.every((e) => e.type === 'warning')) buttonOutcome = 'unreadable';
  /** @type {StepVerdict} */
  let verdict;
  if (outcome === 'skipped' || outcome === 'unfinished') verdict = 'skipped';
  else if (expected === null) verdict = 'recorded';
  else verdict = eventsMatch(expected, events) ? 'matched' : 'mismatch';
  return { verdict, got, buttonOutcome };
}

/**
 * @typedef {object} CaptureInput
 * @property {{ device: Device | null, splits: number, capturedAt: string | null, notes?: string, console?: Record<string, string | undefined>, kit?: string }} header
 * @property {{ t: number, bytes: Uint8Array }[]} chunks
 * @property {{ t: number, marker: CaptureMarker }[]} markers
 */

/**
 * The last item that passes (Array.prototype.findLast, which the domain's type check target
 * doesn't list).
 * @template T
 * @param {T[]} list
 * @param {(item: T) => boolean} test
 * @returns {T | undefined}
 */
export function lastOf(list, test) {
  for (let i = list.length - 1; i >= 0; i -= 1) if (test(list[i])) return list[i];
  return undefined;
}

/** @param {unknown} value */
const text = (value) => (typeof value === 'string' ? value : undefined);

/**
 * Every step in the capture, judged, in the order they began.
 * @param {CaptureInput} capture
 * @param {TimelineEntry[]} timeline
 * @returns {StepResult[]}
 */
export function judgeCapture(capture, timeline) {
  const { device, splits } = capture.header;
  const info = capture.header.console;
  /** @type {StepResult[]} */
  const results = [];
  /** @type {{ script: string, step: string, t: number, button?: ButtonInfo } | null} */
  let open = null;

  /**
   * @param {number} end
   * @param {StepOutcome | 'unfinished'} outcome
   * @param {string} [note]
   */
  const close = (end, outcome, note) => {
    if (!open) return;
    const begin = open.t;
    const inStep = timeline.filter((e) => e.t >= begin && e.t <= end);
    const reads = capture.chunks.filter((c) => c.t >= begin && c.t <= end).length;
    const expected = stepExpectation({
      script: open.script,
      step: open.step,
      device,
      splits,
      console: { id: info?.id, modeId: info?.modeId },
    });
    const judged = judgeStep({ expected, outcome, timeline: inStep, reads });
    /** @type {StepResult} */
    const result = {
      script: open.script,
      step: open.step,
      outcome,
      verdict: judged.verdict,
      expected,
      got: judged.got,
      reads,
    };
    if (note) result.note = note;
    if (open.button) result.button = { ...open.button, outcome: judged.buttonOutcome };
    results.push(result);
    open = null;
  };

  for (const { t, marker } of capture.markers) {
    if (marker.kind === 'step' && marker.phase === 'begin') {
      close(t, 'unfinished');
      const script = text(marker.script);
      const step = text(marker.step);
      if (!script || !step) continue;
      open = { script, step, t };
      const button = /** @type {ButtonInfo | undefined} */ (marker.button);
      if (button && typeof button === 'object') open.button = button;
    } else if (marker.kind === 'step' && marker.phase === 'end') {
      if (open && open.script === marker.script && open.step === marker.step) {
        const outcome = /** @type {StepOutcome} */ (marker.outcome ?? 'done');
        close(t, outcome, text(marker.note));
      }
    } else if (marker.kind === 'display' && (typeof marker.ms === 'number' || marker.ms === null)) {
      // A reading belongs to the latest run of its step so far: compare it with that run's time.
      const result = lastOf(results, (r) => r.script === marker.script && r.step === marker.step);
      if (!result) continue;
      const displayMs = typeof marker.ms === 'number' ? marker.ms : null;
      const send = findStep(result.script, result.step)?.send;
      if (send) {
        result.scoreboard = {
          sentMs: send.rawMs,
          padByte: send.padByte,
          shownMs: displayMs,
          agree: displayMs === send.rawMs,
        };
        continue;
      }
      const finish = lastOf(result.got, (e) => e.type === 'finish');
      const rmMs = typeof finish?.rawMs === 'number' ? finish.rawMs : null;
      result.display = {
        displayMs,
        rmMs,
        diffMs: rmMs === null || displayMs === null ? null : rmMs - displayMs,
      };
    }
  }
  const lastT = Math.max(
    0,
    ...capture.chunks.map((c) => c.t),
    ...capture.markers.map((m) => m.t),
    ...timeline.map((e) => e.t),
  );
  close(lastT, 'unfinished');

  return results;
}

/**
 * The draft `.truth.json`: every event RM decoded from the whole capture (what the fixture test
 * compares), and each step with its verdict, so a developer can see which parts still need a
 * decision. A mismatched step carries what RM decoded, not what was expected.
 * @param {CaptureInput} capture
 * @param {TimelineEntry[]} timeline
 * @param {StepResult[]} steps
 */
export function buildTruth(capture, timeline, steps) {
  const { header } = capture;
  return {
    device: header.device,
    splits: header.splits,
    derived: false,
    draft: true,
    capturedAt: header.capturedAt,
    source: `Recorded with the AXti.me RM timer test${header.kit ? ` (RM ${header.kit})` : ''}. A draft: check each step before it becomes a fixture.`,
    notes: header.notes ?? '',
    ...(header.console ? { console: header.console } : {}),
    events: timeline.flatMap((entry) => entry.events).map(truthEvent),
    steps,
  };
}

/** @param {number[]} values */
function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Runs shorter than this say little about the clock: USB adds a few ms either way. */
export const DRIFT_MIN_MS = 10_000;

/**
 * The report a club sees and sends with the capture.
 * @param {CaptureInput} capture
 * @param {TimelineEntry[]} timeline
 * @param {StepResult[]} steps
 */
export function buildReport(capture, timeline, steps) {
  let bytes = 0;
  const endings = { crlf: 0, cr: 0, lf: 0 };
  /** @type {number | null} */
  let previous = null;
  for (const chunk of capture.chunks) {
    bytes += chunk.bytes.length;
    for (const b of chunk.bytes) {
      if (b === 10 && previous === 13) {
        endings.crlf += 1;
        endings.cr -= 1;
      } else if (b === 10) endings.lf += 1;
      else if (b === 13) endings.cr += 1;
      previous = b;
    }
  }

  // Clock drift: the timer's run time against this computer's clock between the two reads.
  /** @type {Map<string, number>} */
  const startAt = new Map();
  /** @type {number[]} */
  const drift = [];
  // JaCircuits Chrono sends its display's time after each finish (fixtures README, assumption 2).
  /** @type {{ rmMs: number, timerMs: number }[]} */
  const timeFrames = [];
  /** @type {number | null} */
  let lastFinish = null;
  for (const entry of timeline) {
    for (const event of entry.events) {
      if (event.type === 'start') startAt.set(event.stamp, entry.t);
      if (event.type === 'finish') {
        lastFinish = event.rawMs;
        const began = event.start === undefined ? undefined : startAt.get(event.start);
        const hostMs = began === undefined ? 0 : entry.t - began;
        if (hostMs >= DRIFT_MIN_MS) drift.push(((event.rawMs - hostMs) / hostMs) * 1e6);
      }
    }
    const message = entry.message;
    if (message.kind === 'time' && capture.header.device === 'jacircuits-chrono') {
      const ms = message.ms ?? 0;
      if (lastFinish !== null && ms !== 0) timeFrames.push({ rmMs: lastFinish, timerMs: ms });
      lastFinish = null;
    }
  }

  const displays = steps.flatMap((s) => (s.display ? [s.display] : []));
  const boards = steps.flatMap((s) => (s.scoreboard ? [s.scoreboard] : []));
  const diffs = displays.flatMap((d) => (d.diffMs === null ? [] : [Math.abs(d.diffMs)]));
  const tally = { matched: 0, mismatch: 0, recorded: 0, skipped: 0 };
  for (const step of steps) tally[step.verdict] += 1;
  const messages = timeline.length;
  const unreadable = timeline.filter(
    (e) => e.message.kind === 'malformed' || e.message.kind === 'unknown',
  ).length;
  const lastT = Math.max(0, ...capture.chunks.map((c) => c.t), ...capture.markers.map((m) => m.t));
  const ppm = median(drift);

  return {
    device: capture.header.device,
    splits: capture.header.splits,
    capturedAt: capture.header.capturedAt,
    durationMs: lastT,
    line: {
      reads: capture.chunks.length,
      bytes,
      messages,
      unreadable,
      portClosed: capture.markers.filter(
        (m) => m.marker.kind === 'port' && m.marker.state === 'closed',
      ).length,
      endings,
    },
    steps: tally,
    display: {
      readings: displays.length,
      noTime: displays.filter((d) => d.displayMs === null).length,
      agree: diffs.filter((d) => d === 0).length,
      maxDiffMs: diffs.length ? Math.max(...diffs) : null,
    },
    scoreboard: {
      readings: boards.length,
      noTime: boards.filter((b) => b.shownMs === null).length,
      agree: boards.filter((b) => b.agree).length,
    },
    timeFrames: {
      count: timeFrames.length,
      agree: timeFrames.filter((f) => f.rmMs === f.timerMs).length,
    },
    clock: { runs: drift.length, driftPpm: ppm === null ? null : Math.round(ppm) },
  };
}
