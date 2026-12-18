# Phase 17 — Event-day recording and replay

**Goal:** RM keeps an activity log of who did what from which device and app (for debugging at the track), and one recording per event day: a trimmed copy of the event when recording starts, every input in order, and a digest of the results when it stops. Replaying a recording loads the start copy, feeds the inputs through the real server on a fake clock and compares the outcome with the end digest. A club can download it to help us troubleshoot ("what happened at 11:42?"), and an anonymized export becomes a test fixture that replays a real event day on every CI run.

**Asked by Chris (2026-12-17):** "I'm wondering if we can keep a full log for event day to be able to replay it. Could help with troubleshooting and future test suites." Then: "I think just the inputs and some form of initial and end state of event. And an export would strip the PII."

**Outcome you can demo:** run a demo club event day with the demo timer for ten minutes, including a cone change, a rerun and a reset finish. On the event page, **Download anonymized** gives an `.axtrec` file. `axtime replay that.axtrec` prints "same: 214 inputs, every checkpoint matches". Edit one input's cone count in the file and replay again: "differs at input 57 (10:14:05, Cone Counter set cones): #42 STR best 47.210 → 49.210, PAX rank 3 → 6". `axtime replay that.axtrec --until 10:14 --serve` opens the app with the event as it stood at 10:14.

**Depends on:** Phase 4B (timing service), Phase 5 (raw timer recording and the replay port), Phase 12 P12.1 (the change log, which gives the commit order), and the P5.9 event-day timer recording card (the new card sits beside it). It can ship in any 3.x release. **rm reference:** none. rm 2.3.7 kept a raw serial log that grew forever (rm-findings §2) and nothing else that could be replayed.

**Phase number:** 15 and 16 are proposed for rallycross and member accounts (plan docs, not yet in this folder), so this is 17.

**Not in this phase:** recording registration days before the event (decision 5), and replaying a recording onto another RM as a way to move an event (the USB copy and the backup computer do that).

---

## Activity log beside the recording
Chris (2026-12-17) also asked for full logs for debugging at the track: user or role, IP, app (web, iOS), version, action, result and time. That is a different tool from the recording, and both are worth having:

| | Activity log (P17.1) | Recording (P17.3) |
|---|---|---|
| Answers | Who did what, from which device and app version, and did it work | What exactly went in, so it can be run again |
| Scope | The whole install, every event and admin page | One event day |
| Holds | One line per action, no request bodies | Full inputs plus start and end state |
| Read by | An admin at the track, on an Activity page | A developer, with `axtime replay` |
| Kept | 60 days or 100 MB, in its own `activity.db` | 20 recordings or 500 MB |

They share the capture middleware, and an activity row links to its recording input, so "the Cone Counter on the iPad (iOS app 1.0.3) got a 409 at 11:42" leads straight to that input in the replay. Today RM only writes `METHOD path status ms` at debug level to `axtime.log` (`app.js`), with no actor, IP or app.

## What RM records today
| Piece | What it holds | Limit | Use for replay |
|---|---|---|---|
| Raw timer bytes (`hw-*.axtcap`, P5.4, `hardware/recorder.js`) | Every chunk from the serial port, with ms times | 5 MB a file, newest 4 kept | Timer input, already replayable through framing, parser and timer (`hardware/replay.js`) |
| Event-day timer recording (P5.9, `domain/captureKit/eventDay.js`) | The raw bytes sliced to the event's window | Made on request | Shows the slicing works |
| `timer_events` table | Each start, finish, split and reset the server saw | Kept with the event | A cross-check; the chrono service reloads cars on course from it |
| Change log (`replica_log`, P12.1, `db/changeLog.js`) | Every database write through `db.prepare` or `db.transaction`, in commit order | 7 days or 256 MB | Orders inputs exactly; captures background writes |
| Audit log (`audit_log`) | Admin actions, timing resets, edits | Kept | Not every Time Keeper or Cone Counter tap |

The timing service (`services/timing.js`) is the one place that changes runs (`apply`, `start`, `timerEvent`) and already takes a `clock`. Registration, check-in, tech, season and member edits go through their own routes.

## Design

### Inputs, not outputs
A recording keeps what went **in** (requests, timer bytes, outside writes) and the state at both ends, not every row that changed. The change log already holds the outputs for the USB copy and the backup computer; replaying outputs would reproduce the database without exercising any logic, which is useless as a test. Replaying inputs re-runs the queue operations, scoring, the hardware state machine and the API, and the end digest says whether they still agree with what happened on the day.

### The recording file
One `.axtrec` file (a zip) per event per calendar day, in `recordings/` in the data folder:

| Part | Contents | Made |
|---|---|---|
| `manifest.json` | `format` (1), RM version, schema version (last migration number), event id and date, start and stop times, input counts, `anonymized` flag | At start, rewritten at stop |
| `start.db` | A trimmed copy of the database: the event, its club, season, season classes and PAX, points tables, run groups, the event's entries, the club's members, its runs, `timer_events` and settings. Other events and clubs, users, password and PIN hashes, sessions, the change log, sync outboxes and photos are removed. | When recording starts: `VACUUM INTO` a temp file, then trim |
| `inputs.jsonl` | One input per line, in order (below) | Appended as inputs arrive |
| `end.json` | The results digest (below) | When recording stops |

`start.db` is a database copy rather than JSON on purpose: a newer RM opens it with the normal migrations, so old recordings keep replaying without a converter per schema change.

### Inputs
Every line has `seq` (1, 2, …), `at` (server clock, epoch ms), `kind` and `check` (the checkpoint after it, below). The kinds:

- **`request`**: an API write (POST, PUT, PATCH, DELETE under `/api/v1`) that names this event, its club, season or members: `actor` (`{ kind: 'user', id, permissions }` or `{ kind: 'worker', role, permissions }`), `method`, `route` (the Express pattern, for example `/events/:eventId/timing/finish`), `params`, `body`, `status`, and `created` (ids the response returned). Refused requests (4xx) are kept, so a replay can check they are still refused. A write that names another event is not recorded.
- **`timer`**: `{ port, bytes }` (base64) for each chunk from the timer port, plus `open` and `close` with the device and baud. The replay feeds them through a replay port, so they take the same path as on the day.
- **`change`**: a database change that no recorded request made (a MotorsportReg sync, a CLI command, a background job): the changeset from the change log, base64.
- **`mark`**: a note typed on the event page ("wrong finish around 11:42"), so a person reading the replay can find the moment.

Never recorded: sign-in, sign-out, password and PIN routes (set, reset, change), user management, backups and restores, server settings, photo bytes (only that a photo was added, without the file), public reads, and socket traffic (sockets only push, non-negotiable 7).

### Checkpoints
After each input the recorder stores `check`: the first 8 bytes (hex) of a SHA-256 over the event's digest (below) as it stands. It costs one digest per input on the live event; the digest reuses the scoring results the timing service keeps in memory, so it is a hash over a few hundred rows, well under a millisecond on a Pi 4 (to be measured in P17.3 with `scripts/bench-timing.js`, and skipped for inputs that cannot change results, such as a check-in, if it isn't).

A replay compares each input's checkpoint, so it can name the **first** input after which the event differs, not only that the end differs.

### The digest
`end.json` (and each checkpoint) is a canonical JSON of what decides results, keyed by car number and class, never by row id:
- each entry: number, class, PAX class, index, run group, checked in, teched;
- each run: driver run number, session, status, raw, cones, penalty, total, PAX;
- each entry's best and best PAX, overall, PAX and class rank, event points;
- the queue and cars on course (by car number), and the event stats (TTODs, cone killer).

Names, members and contact details are not in the digest, so an anonymized recording's digest equals the original's.

### Where inputs are captured
- **API writes:** one Express middleware on `/api/v1`, after sign-in and body validation, records the request when the response finishes. It reads the route pattern and the actor from the request, the status and returned ids from the response. One place covers every route, including ones added later; a test lists the routes that are deliberately not recorded.
- **Timer bytes:** the hardware manager's data handler, beside the existing raw recorder (`hardware/recorder.js`); the recording keeps its own copy so the raw recorder's 20 MB rotation can't cut it short.
- **Outside writes:** after each commit, change-log entries that no recorded request wrote become `change` inputs.
- **Order:** each input takes its place from the first change-log id it wrote, which is the real commit order. Inputs that wrote nothing go by the time they finished. `seq` is assigned in that order when lines are flushed.
- Writing never waits for the disk in the request path: lines are buffered and flushed every second and at stop, as the USB writer does. A full disk stops the recording with a warning on Server settings; it never stops timing (Chris, 2026-12-10: nothing in the primary flow waits for a copy).

### When it records
On by default. A club can turn it off for all its events (club settings, **Record event days**), and an event can turn it off for itself (event setup, **Record this event**: follow the club, or off) (decision 1). A recording starts at the first recorded input for an event on a calendar day, or when the event becomes the live event, and stops when results are settled, at midnight local time, when another event becomes live, or when RM stops (a restart the same day starts a second part, `-2`, whose `start.db` is taken at restart). Each day of a multi-day event (Phase 14) is its own recording.

### Size and keeping
A 300-driver day: about 1,500 runs and 5,000 to 8,000 recorded writes at roughly 300 bytes each, plus a few hundred KB of timer bytes, so 2 to 5 MB before zip. `start.db` for one event is under 1 MB. RM keeps the newest 20 recordings or 500 MB, whichever is smaller (decision 2), and deletes an event's recordings with the event.

### Replay
`axtime replay <file.axtrec>` (and the same as a function for tests, `replay/replayRecording.js`):
1. Copy `start.db` into a throwaway data folder and run the migrations.
2. Start the real server there with one fake clock (database, timing service, sessions, hardware manager), the rate limits off, live sync and MSR off, and a replay port as the timer port.
3. For each recorded actor, create a session straight in the temp database with that actor's permissions (as `server/test/helpers` do). No passwords are needed or kept.
4. For each input in order: set the clock to its `at`; send the request (rewriting ids through the map of recorded to new `created` ids), push the timer bytes through the replay port, or apply the changeset; compare the response status and the checkpoint.
5. At the end compare the digest with `end.json`.

Determinism, source by source:

| Drift | Fix |
|---|---|
| The clock | One fake clock set to each input's `at`. A Time Keeper finish with no time (now minus start) comes out the same. |
| Overlapping inputs | Commit order from the change log; the replay runs strictly one input at a time. |
| Row ids | `start.db` keeps SQLite's id counters, so the same inserts give the same ids; the `created` map is the safety net. The digest never uses ids. |
| Randomness | Entry codes come from id and clock (`domain/entryCode.js`), so they match. Session tokens, temporary passwords and uploaded file names (`randomUUID`) are random and are not compared. |
| Cars on course at start | Reloaded from `timer_events` in `start.db`, as the chrono service does after a restart. |
| Writes from outside | `change` inputs, applied at their place. |

Outcomes: **same** (every checkpoint and the end match); **differs** (the first input whose checkpoint differs, with a per-driver diff of the digest before and after it); **can't replay** (an input's route or field no longer exists, with the input named). Options: `--speed instant|1|5` (instant is the default; 1 and 5 drive the screens at real or 5× speed, as the demo timer does), `--until <HH:MM>` (stop there), `--serve` (keep the server running on the replayed data and print its address and a sign-in link), `--report <file>` (write the diff as JSON).

### Versions
The manifest names format, RM and schema versions. A newer RM migrates `start.db` and replays requests against `/api/v1` (conventions §5), whose routes are expected to stay stable within 3.x. A recording whose `format` is newer than the running RM says so and stops. When a change to RM is meant to change results, the affected fixtures' `end.json` and checkpoints are regenerated with `node scripts/import-recording.js --refresh <fixture>` and the change is explained in the PR and in `server/test/fixtures/recordings/KNOWN_DIFFERENCES.md`, the same rule as golden fixtures (non-negotiable 11).

### Privacy
The full recording stays on the RM computer, which already holds the same data, and only people with `events.manage` can download it (decision 3). **Download anonymized**:
- renames every person consistently (`Driver 001`, `Member 001`, `Worker 001`) in `start.db` **and** inside request bodies, so a registration input and the snapshot still agree;
- drops emails, contact details (`contact_json`: addresses, phones, notes), club member numbers, external ids (MSR, CSV), entry notes, payment state and photos, in both places;
- keeps what a public results sheet shows: car number, class, make, model, color, run group, times;
- runs a leak check like the golden fixtures' `findPersonalData` (`scripts/rm-golden-fixtures.js`): every original name, email and phone from `start.db` is searched for in the whole export, and any hit refuses the export with the field named;
- sets `anonymized: true` in the manifest, and is checked by a test that an anonymized recording replays **same**.

This follows non-negotiable 10 and SECURITY.md: only anonymized recordings may become fixtures.

### Screens
- **Event page**, beside the event-day timer recording card: **Event-day recording** with today's recording (size, inputs, started), **Download recording**, **Download anonymized** and **Add a note** (a `mark`). Older days of the event are listed below.
- **Club settings:** **Record event days** (on by default). **Event setup:** **Record this event** (follow the club, or off).
- **Server settings:** **Keep** (recordings, MB), with the current total.
- **Send to AXti.me** on the event page card (decision 4): sends the anonymized recording to live.axti.me, only when someone ticks the agreement and presses it, like the timer test page's Send (non-negotiable 2 lists it). It reuses the timer capture endpoint (`POST /api/v1/captures`, sync-protocol "Timer captures") with a new `X-Capture-Mode: recording`, a `.axtrec` instead of an `.axtcap`, and a 10 MB cap for that mode; live keeps it private, encrypted, like captures, and refuses (415) a recording whose manifest lacks `"anonymized": true`. The contract is in sync-protocol.md "Timer captures"; the live side is built (rm-live, 2026-12-17).
- Developers: `axtime replay` (above) and `node scripts/import-recording.js <file.axtrec> --name <scenario>`, which checks `anonymized`, re-runs the leak check, replays it and writes the fixture.

---

## Chunks

### P17.1 — Activity log
- **Storage:** its own SQLite file, `activity.db` in the data folder, opened by `db/activity.js` with its own migrations folder (`db/activity-migrations/`) and repo (`db/repos/activity.js`). Not one file per day: SQLite filters by time, event and role at once, which the Activity page needs, and pruning is a `DELETE` by age. Not the main database either, so the high-volume rows stay out of backups, the change log, the USB copy and the backup computer, and a full or broken log file can never touch results (Chris left the split to us, 2026-12-17).
- One row per entry with `at`, `actor` (username, or `worker:<role>` for a PIN sign-in, or `visitor`), `session_id` (hashed), `ip`, `app` and `app_version` (from an `X-AXTime-Client: web/3.0.0` header the web app's `api/client.js` and the iOS and Android apps send; `unknown` when missing), `event_id`, `action` (method + route pattern, or a named action such as `auth.login`, `socket.connect`), `status`, `ms`, `error_code`.
- What is logged: every API write (from the same middleware P17.3 records with), sign-ins and failed sign-ins, sign-outs and session ends, realtime connects, disconnects and resyncs, and every 5xx. Public reads are counted per minute, not logged one by one (50 phones would bury the rest).
- Never logged: request bodies, passwords, PINs, tokens, cookies. Bodies belong to the recording, which is per event and anonymizable; the activity log is per install and short-lived.
- Kept 60 days or 100 MB, whichever is smaller (decision 8), pruned hourly and at start. Per install by nature (its own file), so a USB copy or the backup computer doesn't carry the main computer's log.
- **Activity** page under Server settings (`server.manage`, like the other Server settings pages; the owner sees every line, a club admin only their club's, matched by the event's or the session's club): newest first, filters for event, person or role, app, errors only, and a time range; linking a row to its recording input comes with the recorder (P17.3). Download as CSV for sending to us (IP addresses are left out of the download unless the admin ticks them).
- **As built (2026-12-17):** sign-ins are logged as the `POST /auth/login` request (a failed one with its 401), named after who signed in, from the session the sign-in set; the web app sends `X-AXTime-Client: web/<version>` on requests and as the socket's `auth.client`; a socket resync line names the stream (`socket.resync results`); a disconnect keeps socket.io's reason in the error column.
- **Tests:** a write, a refused write, a failed sign-in, a socket connect and a 500 each make one row with the right fields; no row contains a test secret; the page's API has validation, 400 and 403 tests; pruning by age and size.

### P17.2 — Snapshot and digest
- `db/repos/recordings.js`: trimmed copy (`VACUUM INTO` a temp file, then delete everything outside the event as listed in "The recording file"), keeping `sqlite_sequence`.
- `domain/recording/digest.js` (pure): canonical digest from participants, runs, results, queue, cars on course and stats; `checkpoint(digest)`.
- **Tests:** table tests for the digest (order-independent, ids not used, names not used); the trimmed copy opens, migrates and holds only the event; a test that every table is either kept, trimmed or listed as dropped, so a new table can't slip into recordings unnoticed.
- **As built (2026-12-17):** `snapshotEvent(db, eventId, file)` and `RECORDING_TABLES` (`keep` / `trim` / `empty` for every table) in `db/repos/recordings.js`; `eventDigest`, `checkpoint`, `diffDigests` in `domain/recording/digest.js`. Differences from the plan above:
  - The copy also keeps the **other days of a multi-day event** (their entries, runs and members), since day 2's combined results are worked out from day 1.
  - It keeps **all the club's members**, not only those entered when recording starts, so a walk-up registered from the member list during the day replays (P17.5 renames them all).
  - Settings keep only `hardware` (shared and per computer) and `demo`; sync epochs, live URLs and the USB folder are about the computer, not the event.
  - After trimming, the copy is `VACUUM`ed, so removed rows (password hashes, other clubs' people) don't stay behind in free pages; a test searches the file's bytes for planted secrets.
  - Photo links (`vehicle_photo_id`, `member_cars.photo_id`) are cleared, since photos are not in a recording.
  - The digest gives run groups by name, adds the combined columns only on days that have them, and turns two entries with the same number and class into `9 SS` and `9 SS #2` in the order they were added. `onCourse` is a count: the first that many cars in the queue.

### P17.3 — Recorder
- `services/recording.js`: start and stop rules, `.axtrec` writer, buffered flush, rotation and keep limits, full-disk stop with a warning.
- API middleware (`api/recordInputs.js`) with the not-recorded list; timer byte tap in the hardware manager; `change` inputs from the change log; ordering by change-log id; checkpoints.
- Settings: `recording.enabled` per club (default on) and `events.recording` (`club` | `off`, new migration); keep limits per install (`MACHINE_SETTING_KEYS`).
- **Tests:** a scripted event day through `startTestServer` (queue, finish, cones, DNF, rerun, reset finish, registration edit, check-in, an MSR-style outside write) yields every input in commit order; no recorded line contains a password, PIN or token (searched for the test's own secrets); a full disk never fails a timing request; checkpoint cost measured with `bench-timing.js` and noted in the PR.

- **As built (2026-12-17):** `services/recording.js` (`createRecordingService`), `api/recordInputs.js` (`RECORDED_ROUTES` and `NOT_RECORDED_ROUTES`: every write route is in exactly one, and a test fails on a new route that is in neither), `domain/recording/changeset.js` (splits a session changeset by table), the hardware manager's `tap`, migration `026_event_recording.sql` (`events.recording`: `club` | `off`), club setting `recordEventDays` (default on), and per-computer keep limits under the `recordings` machine setting. Differences from the plan above:
  - A recording is written as a folder (`recordings/event-<id>-<date>.part/`), and becomes one `.axtrec` zip when it stops. On start, folders left by a crash are packed with `stoppedBy: "interrupted"` and no `end.json`.
  - Writes that aren't recorded as themselves (an MSR import, a photo, a cloud restore) and writes with no request behind them (a background job, another day's recombine) become `change` inputs **row by row**: each changed row is placed in its event or club (from its own values, or looked up in the live database for an update), and only the rows of the recorded event or club are kept. Settings, sessions, PIN hashes, audit, sync state and other clubs' rows never reach a recording.
  - A write from someone not signed in never starts a recording.
  - A restore ends every recording (`stoppedBy: "restore"`), because the swapped database no longer matches its `start.db`. The next input starts a new part.
  - A recording that is stopping waits up to 5 s for the inputs still on their way, so their writes in `end.json` have an input too.
  - The checkpoint is taken right after each commit, before anything else commits, rather than when the response closes.
  - Turning recording off (on the event or the club) **throws away** what was recorded of that event that day, instead of keeping it, because someone said not to record it. Deleting the event removes its recordings. After a disk failure, the event is not tried again until the next day.
  - Not built: stopping "when another event becomes live" (an event needn't be live to be timed by hand). The day ends at midnight, when results are settled, when the event or club switch is turned off, or when RM stops.
  - A request input is finished on the turn after its response closes, after the change log has said what it committed (the response can close before the commit's notice).
  - Checkpoint cost on the build container, for a 300-driver, 1,500-run day: about 3.5 ms per input that wrote something (2.2 ms reading rows, 0.6 ms digest, 0.4 ms hash). It runs after the response is sent, and is skipped for inputs that wrote nothing. Expect roughly 3 to 4 times that on a Pi 4. If that proves too slow on a Pi, a later step can build the digest from the timing service's in-memory results.

### P17.4 — Replay
- `replay/replayRecording.js` and `axtime replay` (CLI): steps 1–5 above, the id map, the replay port, the three outcomes, `--speed`, `--until`, `--serve`, `--report`.
- **Tests:** the P17.3 scripted day replays **same**; a changed cone count in one input is reported at that input with the per-driver diff; a removed route is **can't replay**; `--until` stops at the right input.
- **As built (2026-12-17):** `replay/replayRecording.js` (`readRecording`, `replayRecording`, `formatReport`), `cli/replay.js` (`axtime replay`), and in `db/repos/recordings.js` the replay's own rows (`addReplayUser`, `addReplayPin`, `applyChange`). Differences from the plan above:
  - The replay runs the real app (`createApp`, timing service, hardware manager on a replay port) on a temp copy, on a fake clock, over HTTP on `127.0.0.1` with a random port. Each recorded actor gets a session made straight in the copy (users as `replay-<id>` with no password; workers on a PIN row that matches no PIN).
  - **Differs** names the first input whose status or checkpoint differs, with what that input changed in the replayed event (per driver), since the recording keeps only a checkpoint per input, not the digest. The end of the day is then compared with `end.json` per driver.
  - **Can't replay** covers a route that is gone and a body too big to record. A field that is gone shows as **differs** (a 400 where the recording had a 200).
  - `--until` takes an input number or a time of day (`10:14` takes the whole minute). Stopping early skips the end comparison.
  - A request input keeps its query string (`?force=1`, `?mode=`), which some writes read. Ids that came out differently in the replay are mapped by kind (`checkin`, `run`…) in route parameters and in body `<kind>Id` and `<kind>Ids` fields at any depth; `change` inputs are applied with their recorded ids.
  - `--serve` keeps the copy running with its clock moving on from where it stopped, and prints a sign-in for a throwaway owner (`replay`, random password), because `start.db` holds no accounts. Screens get live data from a socket.io server on the copy.
  - Found while building: two writes in the same tick (two timer chunks, two background writes) both got the second one's checkpoint, because the change log's notice runs on a microtask. An input whose notice comes after something else has committed now gets no checkpoint (`check: null`), and the replay doesn't compare it; the next input's checkpoint covers it. Taking the checkpoint inside the write instead would add a few ms to every write.

### P17.5 — Anonymized export
- `domain/recording/anonymize.js` (pure, over rows and bodies) plus the repo side for `start.db`; the leak check.
- **Tests:** every personal field in the schema is covered (a test lists member, participant and worker columns and fails on a new one that isn't marked kept or dropped); the leak check catches a name planted in a request body; an anonymized recording replays **same** with the same digest.
- **As built (2026-12-17):** `domain/recording/anonymize.js` (`ANONYMIZE_COLUMNS`, `DROPPED_BODY_KEYS`, `createAnonymizer`, `personalValues`, `findLeaks`), `anonymizeSnapshot` in `db/repos/recordings.js`, `withValues` in `domain/recording/changeset.js` (writes a change again with other values), and `services/recordingExport.js` (`anonymizeRecording`, `LeakError`). Differences from the plan above:
  - Every column of every table a recording keeps rows of has a rule (`keep`, `first`, `last`, `name`, `drop`, `json`), not only people's tables, and the test fails on a new column without one. The export also refuses a table with rows and no rules (except `schema_migrations` and `data_rev_seq`). Dropped: member email, region, member number, MSR id, contact details; entry notes, tech note, outside id, paid; car description; course designer.
  - `change` inputs are anonymized too: each change's values are renamed by the same rules and the changeset is written again, so it still applies. A change to one name (an UPDATE of `last_name`) keeps the person's made-up name, by row id.
  - In request bodies, `email`, `contact`, phones, addresses, member numbers, outside ids, `notes`, `note`, `techNote`, `paid`, `courseDesigner` and `description` are emptied (`''`, `false`, `[]`) at any depth, not removed, so an edit of only an email still has something to change and replays the same. An edit of one name (`PATCH /participants/:id { lastName }`) keeps the made-up name of that row. A raw upload or a CSV's text (`csv`, the imports) can't be anonymized field by field: the body is left out, and the replay says **can't replay** at that input. A typed note (`mark`) keeps its time but not its text, since it may name anyone.
  - The leak check gathers the original people from `start.db`, from outside changes and from request bodies (a walk-up registered during the day), and looks for whole names, emails, streets and phone digits inside any value, member numbers and outside ids as any whole value, and a first or last name alone only in name fields (`Brown` is also a car color). It also searches the text runs of the database file. The refusal names the fields, never the values.

### P17.6 — Screens and docs
- Event page card, club and event switches, Server settings card, **Send to AXti.me** (`POST …/recordings/:name/send` with `{ consent: true }`, after the live companion chunk), routes `GET /events/:eventId/recordings`, `GET …/recordings/:name` (full), `GET …/recordings/:name/anonymized`, `POST …/recordings/marks` (`events.manage`, validation, 400/403 tests).
- Guide page `docs/event-recording.md` (what is kept, privacy, how to send one to us), in the docs site sidebar.
- **As built (2026-12-17):** `api/recordings.js` (routes as above, plus `GET`/`PUT /server/recordings` for the keep limits, `server.manage`), `EventRecordingCard.vue` in the event page's side column, a **Record event days** card on Club settings, **Event-day recording** (`club` / `off`) on Event setup and New event, `RecordingLimitsCard.vue` on Server settings, This computer. Differences from the plan above:
  - Today's recording can be downloaded (and sent) while it goes on: the inputs written so far with the event as it is now as the end (`stoppedBy: "in progress"`).
  - Downloads go through `fetch` on the card, so a leak-check refusal shows as a message instead of a downloaded error page.
  - Send uploads a zip holding the one anonymized `.axtrec` with `X-Capture-Mode: recording` (10 MB), and keeps the receipt as `captures/recording-<name>.sent.json`.
  - The anonymizing runs in a helper process (the hidden `axtime anonymize-recording` command, `services/anonymizeProcess.js`, one at a time), so a big club's day never holds up timing; a leak found there comes back as 409 with the paths only.
  - Send refuses today's recording while it is still going (409): it can be downloaded mid-day, but only a finished day goes to live. Send waits up to 4 minutes, matching live's own limit.
  - Lowering the Server settings limits below what this computer already keeps asks first, since the oldest recordings are removed at once.
- **Tests:** API tests; Playwright smoke path: run a few demo timer runs, download the anonymized recording, check it replays **same**.

### P17.7 — Recordings as tests
- `server/test/fixtures/recordings/` with `README.md` and `KNOWN_DIFFERENCES.md`; `server/test/recordings.test.js` replays each fixture (instant speed) and fails with the diff report.
- `scripts/import-recording.js` (`--name`, `--refresh`).
- First fixture: a demo club day made with the demo timer (deterministic, no real data). A real club day once a club exports one and Chris picks it.
- **Tests:** the fixture test itself; import refuses a recording that isn't anonymized or fails the leak check.
- **As built (2026-12-17):** `server/test/recordings.test.js`, `server/test/fixtures/recordings/` (`README.md`, `KNOWN_DIFFERENCES.md`, `demo-day.axtrec`), `scripts/import-recording.js`, `scripts/make-demo-recording.js`, and `checkAnonymized` (`services/recordingExport.js`) over the pure `notAnonymized` (`domain/recording/anonymize.js`). Differences from the plan above:
  - The leak check needs the original names, which an anonymized file no longer has, so import checks the result instead: the manifest says `anonymized`, every name column and name field is a made-up one, every dropped column and body key is empty, no raw or CSV body and no note text is left, and every table has rules. It also refuses a file that doesn't replay **same**, and one over 2 MB.
  - `--refresh` replaces a fixture of the same name (a new recording of the scenario, after an intended change listed in `KNOWN_DIFFERENCES.md`).
  - The demo day isn't run by the demo timer: that one writes through the timing service with nothing recorded behind it, so a replay would only copy its rows. `make-demo-recording.js` adds the demo club to a throwaway RM and sends the starts and finishes as JaCircuits Chrono bytes on a fake serial port, with the Car Queuer, Cone Counter and Time Keeper on the API, from a fixed seed (84 inputs, 57 KB).

**Done when:** a recorded event day replays **same** on the RM that recorded it and on the next release, a deliberate change is reported at the first input it affects, an anonymized export passes the leak check and replays the same, and recording never slows or stops timing.

---

## Decisions
Chris answered the open questions on 2026-12-17.

1. **Recording on by default**, with an off switch per club and per event.
2. **Keep** the newest 20 recordings or 500 MB, whichever is smaller.
3. **Downloads** (full and anonymized) need `events.manage`.
4. **Send to AXti.me now**, not later: likely most helpful in the early days. Needs the live companion chunk (Screens).
5. **Event day only**; registration days before are not recorded.
6. **Build both now**: the activity log and the recording.
7. **IP addresses** are kept in the activity log, on the RM computer only; left out of CSV downloads unless ticked, never in recordings.
8. **Activity log** kept 60 days or 100 MB, whichever is smaller, in its own SQLite file (`activity.db`).
