// SPDX-License-Identifier: AGPL-3.0-only

// Adding, ordering and removing queued cars (phase-04b P4B.1; rm `addQueue`, `addUnknownToQueue`,
// `reorderQueue`, `deleteQueue`).

import { queueRefusal } from './eligibility.js';
import { queuedRuns, refuse, renumber, tempId } from './state.js';

/** @typedef {import('./state.js').EventState} EventState */
/** @typedef {import('./state.js').QueueRun} QueueRun */
/** @typedef {import('./state.js').QueueParticipant} QueueParticipant */
/** @typedef {import('./state.js').Refusal} Refusal */
/** @typedef {import('./eligibility.js').QueueCheck} QueueCheck */

/**
 * The event's queue check as a refusal, unless someone allowed to has chosen to queue anyway.
 * @param {QueueCheck | undefined} check
 * @param {boolean | undefined} override
 * @param {QueueParticipant | null} participant
 * @returns {Refusal | null}
 */
function checkRefusal(check, override, participant) {
  const refused = override ? null : queueRefusal(check ?? 'off', participant);
  return refused ? { ...refuse('conflict', refused.message), reason: refused.reason } : null;
}

/**
 * Where a new car goes: the end of the line when `afterRunId` is left out, the front (the next car
 * to run) when it is 0, or right after a queued run. Cars on course are the front of the queue, so
 * "the next car to run" goes right behind them: ahead of them it would be given the next finish.
 * @param {readonly QueueRun[]} runs
 * @param {number | undefined} afterRunId
 * @param {number} [onCourse] How many queued cars have started (the timer's starts).
 * @returns {number | Refusal} A run number to sort by (renumbered after).
 */
function placeAt(runs, afterRunId, onCourse = 0) {
  const queue = queuedRuns(runs);
  const last = Math.max(0, ...runs.map((r) => r.runNumber));
  if (afterRunId === undefined) return last + 1;
  if (afterRunId === 0) {
    const started = Math.min(Math.max(0, onCourse), queue.length);
    if (started > 0) return queue[started - 1].runNumber + 0.5;
    return queue.length > 0 ? queue[0].runNumber - 0.5 : last + 1;
  }
  const after = queue.find((r) => r.id === afterRunId);
  if (!after) return refuse('conflict', 'That car is no longer in the queue.');
  return after.runNumber + 0.5;
}

/**
 * @param {EventState} state
 * @param {QueueParticipant} participant
 * @param {{ session: number, afterRunId?: number, onCourse?: number }} at
 * @returns {{ ok: true, state: EventState, runId: number } | Refusal}
 */
function addRun(state, participant, { session, afterRunId, onCourse }) {
  const runNumber = placeAt(state.runs, afterRunId, onCourse);
  if (typeof runNumber !== 'number') return runNumber;
  /** @type {QueueRun} */
  const run = {
    id: tempId(state.runs),
    participantId: participant.id,
    runNumber,
    session,
    runGroupId: participant.runGroupId,
    status: 'Q',
    rawMs: 0,
    cones: 0,
    coneHits: [],
    penalty: '',
    splits: [],
    finishedAt: null,
  };
  return {
    ok: true,
    state: { participants: state.participants, runs: renumber([...state.runs, run]) },
    runId: run.id,
  };
}

/**
 * Queues a driver, found by participant id or car number. A driver can be in the queue once, and
 * must pass the event's queue check (`check`, off when left out) unless `override` is set.
 * `onCourse` is how many queued cars have started, so the front (`afterRunId` 0) is behind them.
 * @param {EventState} state
 * @param {{ participantId?: number, carNumber?: string, session: number, afterRunId?: number, onCourse?: number, check?: QueueCheck, override?: boolean }} args
 */
export function queueAdd(
  state,
  { participantId, carNumber, session, afterRunId, onCourse, check, override },
) {
  const matches =
    participantId !== undefined
      ? state.participants.filter((p) => p.id === participantId)
      : state.participants.filter((p) => p.carNumber === String(carNumber ?? '').trim());
  if (matches.length === 0)
    return refuse('not_found', `No driver with car ${carNumber ?? participantId}.`);
  if (matches.length > 1) {
    return refuse('conflict', `More than one driver has car ${carNumber}; pick the driver.`);
  }
  const [participant] = matches;
  if (state.runs.some((r) => r.status === 'Q' && r.participantId === participant.id)) {
    return refuse('conflict', `Car ${participant.carNumber} is already in the queue.`);
  }
  const refused = checkRefusal(check, override, participant);
  if (refused) return refused;
  return addRun(state, participant, { session, afterRunId, onCourse });
}

/**
 * Queues a car nobody can find, under a placeholder driver ("UNKNOWN DRIVER", car 0XXX, as rm) to
 * be swapped for the right one later. Refused when the event only queues registered cars, unless
 * `override` is set.
 * @param {EventState} state
 * @param {{ session: number, runGroupId: number | null, afterRunId?: number, onCourse?: number, check?: QueueCheck, override?: boolean }} args
 * @returns {{ ok: true, state: EventState, runId: number, participantId: number } | Refusal}
 */
export function queueAddUnknown(
  state,
  { session, runGroupId, afterRunId, onCourse, check, override },
) {
  const refused = checkRefusal(check, override, null);
  if (refused) return refused;
  /** @type {QueueParticipant} */
  const placeholder = {
    id: tempId(state.participants),
    carNumber: '0XXX',
    firstName: 'UNKNOWN',
    lastName: 'DRIVER',
    className: '',
    runGroupId,
    isPlaceholder: true,
  };
  const added = addRun(
    { participants: [...state.participants, placeholder], runs: state.runs },
    placeholder,
    { session, afterRunId, onCourse },
  );
  if (added.ok === false) return added;
  return { ...added, participantId: placeholder.id };
}

/**
 * Puts the queue in a new order. `runIds` must be exactly the queued runs, so a phone working from
 * an old copy of the queue is refused instead of dropping or duplicating cars. The queued runs
 * keep the run numbers they had between them; only who has which changes.
 *
 * `fromRunIds` is the order the screen saw. When given, it must be the queue's order now: two
 * screens that each move a car in the same queue would otherwise both succeed, and the second
 * would quietly undo the first (and change which car gets the next finish).
 * @param {EventState} state
 * @param {{ runIds: readonly number[], fromRunIds?: readonly number[] }} args
 * @returns {{ ok: true, state: EventState } | Refusal}
 */
export function queueReorder(state, { runIds, fromRunIds }) {
  const queue = queuedRuns(state.runs);
  const current = queue.map((r) => r.id);
  if (fromRunIds && fromRunIds.join() !== current.join())
    return refuse('conflict', 'The queue changed on another screen. Reload and try again.');
  const same =
    runIds.length === current.length &&
    new Set(runIds).size === runIds.length &&
    [...runIds].sort((a, b) => a - b).join() === [...current].sort((a, b) => a - b).join();
  if (!same)
    return refuse('conflict', 'The queue changed on another screen. Reload and try again.');
  const slots = queue.map((r) => r.runNumber);
  const numberOf = new Map(runIds.map((id, i) => [id, slots[i]]));
  return {
    ok: true,
    state: {
      participants: state.participants,
      runs: state.runs.map((r) => {
        const n = numberOf.get(r.id);
        return n === undefined || n === r.runNumber ? r : { ...r, runNumber: n };
      }),
    },
  };
}

/**
 * Takes a car out of the queue; the cars behind move up.
 * @param {EventState} state
 * @param {{ runId: number }} args
 * @returns {{ ok: true, state: EventState } | Refusal}
 */
export function queueRemove(state, { runId }) {
  const run = state.runs.find((r) => r.id === runId);
  if (!run) return refuse('not_found', 'That run no longer exists.');
  if (run.status !== 'Q') return refuse('conflict', 'That car has already run.');
  return {
    ok: true,
    state: {
      participants: state.participants,
      runs: renumber(state.runs.filter((r) => r !== run)),
    },
  };
}
