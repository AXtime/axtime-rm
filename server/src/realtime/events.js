// SPDX-License-Identifier: AGPL-3.0-only

// Every socket.io event name, in one place. The web app imports this file too, so the server and
// the browser can't drift apart (conventions §6). Sockets only push from server to clients; state
// changes go through the HTTP API (AGENTS.md §2.7).

export const EVENTS = Object.freeze({
  /**
   * Server → client on connect: `{ version, serverTime, connect }`, where `connect` is what
   * `GET /api/v1/connect` returns (the live event and its live sync status; iOS plan A2).
   */
  SYSTEM_HELLO: 'system:hello',
  /** Server → every client when `connect` from `system:hello` changes: the new object. */
  SYSTEM_STATUS: 'system:status',
  /** Client → server with an ack callback; the ack gets `{ serverTime }`. Used to check latency. */
  SYSTEM_PING: 'system:ping',

  /**
   * Client → server with an ack: `{ eventId, stream, seq? }`. Joining is a subscription, not a
   * state change. The ack gets `{ ok: true, seq, upToDate }` or `{ ok: false, error }`. When the
   * client's `seq` is the server's current one it is up to date; otherwise `<stream>:init`
   * follows with a fresh snapshot.
   */
  STREAM_JOIN: 'stream:join',
  /** Client → server: `{ eventId, stream }`. */
  STREAM_LEAVE: 'stream:leave',
  /**
   * Server → client: `{ eventId, stream, error }`. The server took the client out of a stream
   * because its session expired, was revoked, or lost the permission.
   */
  STREAM_CLOSED: 'stream:closed',

  /** Registration stream (`reg`): `{ eventId, seq, items: Participant[], workers: WorkerCheckin[] }`. */
  REG_INIT: 'reg:init',
  /** `{ eventId, seq, participant }`: an entry was added or changed. */
  REG_UPSERT: 'reg:upsert',
  /** `{ eventId, seq, id }`: an entry was deleted. */
  REG_REMOVE: 'reg:remove',
  /**
   * `{ eventId, seq, checkin }`: a worker station check-in was added or changed (P3.7). It shares
   * the `reg` stream (and its `seq`) because the check-in desk needs both; `reg:init` carries
   * `workers` too. Deleting an entry also deletes its worker check-ins.
   */
  REG_WORKER_UPSERT: 'reg:worker',
  /** `{ eventId, seq, id }`: a worker check-in was deleted. */
  REG_WORKER_REMOVE: 'reg:worker-remove',

  /**
   * Queue stream (`queue`, P4B.2): `{ eventId, seq, items: QueueItem[] }`, the queued runs in
   * order, each with its `driver` (car number, name, class, run group).
   */
  QUEUE_INIT: 'queue:init',
  /** `{ eventId, seq, items }`: the whole queue again. It's a handful of cars, so no deltas. */
  QUEUE_UPDATE: 'queue:update',

  /** Runs stream (`runs`): `{ eventId, seq, items: RunItem[] }`, the last 50 finished, newest first. */
  RUNS_INIT: 'runs:init',
  /** `{ eventId, seq, items: RunItem[] }`: finished runs added or changed. */
  RUNS_UPSERT: 'runs:upsert',
  /** `{ eventId, seq, ids }`: runs deleted or sent back to the queue. */
  RUNS_REMOVE: 'runs:remove',

  /** Results stream (`results`): `{ eventId, seq, items: ResultItem[], stats }`. */
  RESULTS_INIT: 'results:init',
  /** `{ eventId, seq, items: ResultItem[], stats }`: drivers whose results changed. */
  RESULTS_UPDATE: 'results:update',

  /** Chrono stream (`chrono`): `{ eventId, seq, onCourse: { at, stamp }[], serverTime }`. */
  CHRONO_STATE: 'chrono:state',

  /**
   * Photos stream (`photos`, phase-13), public: `{ eventId, seq, items: EventPhoto[], more }`,
   * the newest approved event photos (a page; `more` says older ones can be fetched from
   * `GET /events/:id/photos?before=`), with car tags (none of entries with "No photo tags").
   */
  PHOTOS_INIT: 'photos:init',
  /** `{ eventId, seq, photo }`: a photo was approved, or an approved one changed. */
  PHOTOS_UPSERT: 'photos:upsert',
  /** `{ eventId, seq, id }`: a photo left the gallery (hidden, rejected or deleted). */
  PHOTOS_REMOVE: 'photos:remove',

  /**
   * Announcements stream (`announcements`, iOS plan A6), public: `{ eventId, seq, items:
   * Announcement[], serverTime }`, the newest first. Show those with `showUntil` after the
   * server's time.
   */
  ANNOUNCEMENTS_INIT: 'announcements:init',
  /** The same again, whole: an event has a handful, so no deltas. */
  ANNOUNCEMENTS_UPDATE: 'announcements:update',

  /**
   * Photo review stream (`photo-review`, phase-13), for approvers (`photos.moderate`):
   * `{ eventId, seq, items }`, every finished event photo in any state, with car tags.
   */
  PHOTO_REVIEW_INIT: 'photo-review:init',
  /** `{ eventId, seq, photo }`: a photo was finished or changed. */
  PHOTO_REVIEW_UPSERT: 'photo-review:upsert',
  /** `{ eventId, seq, id }`: a photo was deleted. */
  PHOTO_REVIEW_REMOVE: 'photo-review:remove',
});

/** Stream names clients can join (conventions §6). More arrive with their phases. */
export const STREAMS = Object.freeze({
  REG: 'reg',
  QUEUE: 'queue',
  RUNS: 'runs',
  RESULTS: 'results',
  CHRONO: 'chrono',
  PHOTOS: 'photos',
  ANNOUNCEMENTS: 'announcements',
  PHOTO_REVIEW: 'photo-review',
});
