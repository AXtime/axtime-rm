# Phase 5 — Timing hardware

**Goal:** real timing hardware drives the event. All three rm interfaces are supported, each with tests built from timer data (derived from rm's formats until real captures exist, see P5.1), plus a replay mode so anyone can develop and demo without hardware.

**Outcome you can demo:** plug a JaCircuits Chrono timer into a Pi → pick the port and interface on the Hardware page → trip start and finish → the queued car finishes on every phone. Then unplug everything and replay a recorded event file through the same path.

**Depends on:** Phase 4B. **rm reference:** `lib/hardwareEvents.js` (protocol comments l.20–40, `calcTime`/`calcTime2` l.42–55, `handleJaChrono`, `handleJaNormal` l.482, `handleTlinkDirect`, `tLinkErrorCheck`, framing parsers l.522–640, port handling l.680–790, RA6X80 display output l.95–125), `lib/hardware.js.deprecated`, `lib/hardwareEvents_old.js`, `/admin/hardware` route, `/api/hardware/*` routes, `public/scripts/hardware.js`, `models/config.js` (`interfaceTypes`). Protocol summary: [rm-findings.md](rm-findings.md) §4.

---

## Design

```
server/src/hardware/
  ports.js           list ports (SerialPort.list), open with retry/backoff, close
  framing.js         byte stream → frames (LF-terminated 9-byte for JaCircuits, CR-terminated for TLink)
  parsers/
    jacircuitsNormal.js
    jacircuitsChrono.js
    tlinkDirect.js
  timer.js           frames → timing events; owns start FIFO, splits, last finish
  replay.js          recorded file → virtual port (same interface as a real port)
  recorder.js        raw bytes → capture file (rotating) for diagnostics and fixtures
  display/ra6x80.js  optional scoreboard output
  manager.js         wires port + parser + timer to services/timing.js and chrono.js
```

### Layers
1. **Framing** (pure): bytes in, frames out. Keeps a partial buffer between chunks (serial data arrives in arbitrary pieces). `248` (device disconnected) is a frame of its own for JaCircuits.
2. **Parsers** (pure): frame in, *device message* out, for example `{ kind: 'start', stamp: '123456' }`, `{ kind: 'time', ms: 45123 }`, `{ kind: 'battery', levels: {...} }`, `{ kind: 'error', code: 2 }`.
3. **Timer** (pure state machine, `(state, message, now) → { state, events[] }`): turns device messages into *timing events* — `start`, `finish { rawMs, splits }`, `split { index, ms }`, `resetStart`, `resetFinish`, `disconnected`, `battery`, `warning`. Owns the start FIFO (cars on course), split pairing by position, clock wraparound (`calcTime` for 6-digit JaCircuits stamps, `calcTime2` for TLink's 9 digits), TLink duplicate-start and post-error start suppression.
4. **Manager** (I/O): opens the configured port, feeds bytes through 1–3, sends timing events to `services/timing.js` (`finishNext`, `resetFinish`, `resetStart`) and `services/chrono.js`, records raw bytes, reconnects on unplug, and reports status on the `admin` stream.

Because layers 1–3 are pure, almost all hardware behaviour is tested with captured bytes and no device.

### Capture file format (`.axtcap`)
JSON Lines, one line per chunk received: `{"t": <ms since capture start>, "b": "<base64 bytes>"}`, with a first header line `{"device": "jacircuits-chrono", "baud": 9600, "splits": 1, "capturedAt": "...", "notes": "..."}`. Easy to diff, edit and replay at real speed or instantly.

**Format 2** (P5.9, written by the timer test): the header adds `format: 2`, `kit` (the RM version), `mode` (`live` or `guided`), `os`, `arch`, `usb` (port path, USB vendor and product ids, manufacturer; never a serial number) and `console` (what the person said about their timer). `device` may be `null` when nobody chose a timer type; such a file reads with `parseCapture(text, { allowRaw: true })` but can't be replayed. Between the reads come markers `{"t", "m": {"kind", ...}}` (port opened or closed, a note, and in later parts the guided steps) and writes `{"t", "o": "<base64>"}` for bytes RM sent to the port. `parseCapture` returns them as `markers` and `writes`, apart from `chunks`, and reads format 1 files unchanged.

### Test plan
Timing input decides results, and rm had no tests for it. Every layer gets the tests below. "Fixtures" means the real captures from P5.1 plus the synthetic streams described here. Until Chris records real captures, the synthetic streams are the only check, and they only prove we match our reading of rm.

*Status (December 2026):* P5.1–P5.5 were built from derived fixtures (P5.1) before this plan was merged. Already covered: the scenario script plus generator (`server/test/fixtures/hardware/scenarios.js` and `scripts/derive-hardware-fixtures.js` play the role of `hardwareStream.js` below), every fixture fed whole, byte by byte and in seeded random chunks, the `248` disconnect (also mid-frame), noise and malformed frames, the 32-byte cap, every message type, wraparound, resets, TLink errors and duplicate starts, the fake-port manager tests and the recorder. The rest is chunk **[P5.8](#p58--hardware-test-hardening-before-300)** (issue #72), which must be done before the 3.0.0 release candidate (P8.7).

**Synthetic stream generator** (`server/test/helpers/hardwareStream.js`). It builds the exact bytes a device would send from a script of physical events (`start`, `split 1`, `finish`, `reset finish`, `unplug`, `error 3`, …) with chosen clock stamps, and returns the bytes and the expected device messages and timing events. Each test then states its scenario in a few lines instead of hand-written byte arrays. The generator is checked against the real captures once they exist: the same scenario must produce byte-identical output.

**1. Framing (`framing.js`)**
- Chunking: every fixture, fed in every split point for short ones and in 1,000 random chunkings (1 byte up to the whole file) for long ones, yields the same frames. Uses a seeded random generator so a failure is reproducible from the printed seed.
- Partial frames: a frame cut at every byte position, with the rest arriving later, or never (port closed). A trailing partial frame is reported once at close, not as a frame.
- Terminators: `13 10`, `13` alone (TLink), `10` alone, `10 13`, and a stray `13` or `10` between frames.
- `248` disconnect: alone, mid-frame (the partial frame is dropped with a warning), repeated, and followed by normal frames once the timer is back.
- Noise: random bytes before, between and inside frames; long runs of `0x00` and `0xFF` (what a floating line or a wrong baud rate produces); a byte stream with no terminator for a long time. The buffer is capped (for example 256 bytes): past the cap it drops data with one warning instead of growing forever.
- Wrong baud or framing: the bytes a 9600-baud stream turns into when read at 4800, 19200 and 115200 baud (generated, and captured once in P5.1 if Chris can). These must give warnings and no timing events, never a fake start or finish.
- Fuzzing: `node:test` property tests that feed seeded random byte arrays (and random mutations of real fixtures: flipped bits, dropped bytes, duplicated bytes) and assert only invariants: never throws, every frame is well formed or reported, memory stays bounded. Runs a fixed number of cases in `npm test` and many more in a nightly CI job.

**2. Parsers (one per device)**
- Every message type in rm-findings §4, valid and invalid: wrong length, non-digit in the stamp, unknown leading byte, a JaCircuits code arriving on the TLink parser and the other way round, all-zero time (reset finish), TLink `E1`–`E5`, battery and integrity messages with each sensor value.
- JaCircuits Normal's reversed digit order, tested with asymmetric values (`000123` vs `321000`) so a reversal bug can't pass.
- Table-driven: one row per byte sequence and the exact expected message or warning.

**3. Timer state machine (`timer.js`)**
- Clock wraparound at exactly the limit, one below and one above, for 6 digits (JaCircuits) and 9 digits (TLink); a finish stamp equal to the start stamp; a run that would be longer than a full clock cycle (warning, not a negative or tiny time).
- Ordering: 1 to 5 cars on course; finishes paired with the oldest start; splits paired by position; a split or finish with no car on course (warning, matching rm's message); a start, then an unplug, then a finish.
- Resets: reset start and reset finish at every point of a multi-car sequence; reset finish when nothing has finished; repeated resets.
- TLink errors: an error then the duplicate start (ignored); an error with no following start; two errors in a row; a real new start with the same stamp as the previous one long after (must decide and document whether rm's "same stamp = duplicate" rule applies).
- Configuration mismatch: split messages when the event has 0 splits; 2 splits configured but the device sends 1.
- Model check: a small reference model (a plain list of cars on course) runs alongside the timer on thousands of seeded random event scripts, and both must agree on every finish time and warning.
- Long streams: a generated event-day stream (for example 1,500 runs over 8 hours, with wraparounds, resets, errors and unplugs) runs through framing, parser and timer in under a second, with flat memory use, and gives the expected finish times.

**4. Full-event replay against known results**
- The anonymized golden events from the 2015 backup (`server/test/fixtures/golden/rm-real-*`) have each run's raw time. The generator turns each event into a timer byte stream (starts and finishes spaced like a real event, with several cars on course). Replay feeds it through the whole path (manager → timing service → scoring) on a temp database. Every run must finish with the same raw time, and the event must score to the same results as the golden file.
- The same for each real P5.1 capture: its "truth" notes become the expected finish times.
- The backup has finish times only, not serial bytes, so this tests the path from bytes to results, not rm's exact byte format. Real captures cover that.

**5. Manager and ports**
- A fake port (`EventEmitter` with the serialport interface): open fails, open succeeds after retries, data, `error`, `close` mid-frame, unplug and replug (the partial frame is discarded and the timer state is kept), the port disappearing from the list, two quick reconnects.
- Recorder: rotating capture files stay under their size limit, and a recorded session replays to the same events.

Coverage target: over 95% of lines and branches in `framing.js`, `parsers/` and `timer.js` (`node --test --experimental-test-coverage`), checked in CI for those files.

### serialport packaging
Uses `serialport` v13 (`@serialport/bindings-cpp` prebuilt for win-x64, macOS arm64/x64, linux-x64, linux-arm64). How it ships inside the single executable is decided by the Phase 0 spike (ADR 002). The hardware module is loaded lazily, so the app still runs (manual timing only) if the native binding fails to load, and the Hardware page says why.

### Permissions on Linux and macOS
On a Pi the user running the app must be in the `dialout` group. The Hardware page detects "permission denied" opening a port and shows the exact fix. The Phase 8 service installer adds the group.

---

## Chunks

### P5.1 — Derived timer data (real captures later)
*Changed December 2026:* nobody on the project has a timer or a Pi 5 yet, so instead of recording real streams first, P5.1 builds **derived** fixtures from the device formats rm 2.3.7 expected (`lib/hardwareEvents.js`, summarized in [rm-findings.md](rm-findings.md) §4). Real captures move to the master plan's [to do on real hardware](00-master-plan.md#8-to-do-on-real-hardware) list and are added next to the derived files when someone has the hardware.

- `server/test/fixtures/hardware/scenarios.js` describes each scenario: what the device sends and when, and the expected timer output ("truth") worked out by hand from the step times.
- `scripts/derive-hardware-fixtures.js` writes `server/test/fixtures/hardware/<device>/derived-<scenario>.axtcap` and `.truth.json`. Both are marked `"derived": true` with a `source` saying they weren't captured; a test fails if they drift from `scenarios.js`.
- Scenarios cover what the plan asked captures to cover: ten normal runs, two cars on course, one and two splits, reset start and reset finish, unplugging (byte 248, also mid-frame), clock wraparound, port noise and malformed frames, and for TLink battery levels, error codes and duplicate starts.
- The [fixture README](../server/test/fixtures/hardware/README.md) lists the assumptions rm's code doesn't settle (what a real capture must confirm) and where the new timer deliberately differs from rm.

When real captures arrive, record them with `scripts/capture-serial.js` (built in P5.4 with the recorder), write down what physically happened as a `.truth.json`, and store them without the `derived-` prefix. If one disagrees with a derived fixture, the capture wins: fix the code and the scenario, and drop the assumption.

### P5.2 — Framing and parsers
`framing.js`, the three parsers and the synthetic stream generator. **Tests:** sections 1 and 2 of the test plan above (chunking, partial frames, terminators, `248`, noise, wrong baud, fuzzing, every message type).

*As built:* `framing.js` (`splitFrames(device, state, chunk)`, pure, state is the unfinished frame), `parsers/jacircuitsChrono.js`, `jacircuitsNormal.js`, `tlinkDirect.js` and `parsers/index.js` (`parseFrame`, `decodeChunk` = framing + parsing), with the message types in `parsers/messages.js`. Stamps stay digit strings so the timer knows the clock width. `capture.js` reads `.axtcap` files (needed by the tests now, and by replay in P5.4). Differences from rm (rm-findings §2): a frame with non-digit characters is `malformed`, an error frame from any TLink sensor is `error` (not a start or finish), an LF after a TLink CR is skipped, and more than 32 bytes without a terminator are cut off as `malformed` instead of growing forever; the rest of that line is then dropped up to its terminator (or a JaCircuits 248), so a valid-looking tail of noise can't become a reset or a time. Frames rm dropped silently (wrong length, unknown flag) become `malformed` / `unknown` messages so the timer can warn. The fixture test feeds every capture whole, byte by byte, as recorded and in seeded random chunks, and checks the message kinds against the scenario's steps.

### P5.3 — Timer state machine
`timer.js`. **Tests:** from fixtures and synthetic cases — FIFO pairing with multiple cars on course, splits pairing and the "split tripped with no car on course" warning, wraparound at the clock limit, reset start and reset finish (the last start goes back to the front of the FIFO), TLink error then duplicate start ignored, configuration mismatch (event has 0 splits but split messages arrive → warning, matching rm's message). Plus the rest of section 3 of the test plan: the reference model check and the long event-day stream.

*As built:* `timer.js`: `createTimer({ device, splitCount })` and `applyMessage(state, message) → { state, events }`. Events are `start` (with `stamp`), `finish` (`rawMs`, `splits` with `null` for a missed split, plus the start and finish stamps), `split`, `resetStart`, `resetFinish`, `disconnected`, `cleared` (operator `clear`), `battery` (only when levels change) and `warning` (`code`, a `message` for the Hardware page, and `sensor`/`deviceCode` for TLink errors). Reset start and reset finish are always reported, as rm did, so the timing service can act on them after a restart; reset finish reaches back 10 cars. Reset start drops the cancelled car's split times too. Reset finish puts the car's split times back in front; a split it had not reached stays to come, unless a car behind it has passed that split since, in which case a `null` placeholder keeps later splits paired with the right car. A disconnect or `clear` forgets the cars on course but keeps battery levels and the TLink duplicate-start memory (rm's `init()` did the same). The fixture test checks every `.truth.json` event by event; the split warning keeps rm's wording.

### P5.4 — Port manager and replay
`ports.js`, `manager.js`, `replay.js`, `recorder.js`, and `scripts/capture-serial.js` (a standalone recorder for real captures, see P5.1).
- Settings stored in `settings` (`hardware.enabled`, `port`, `interface`, `splitCount` taken from the live event, `recordRaw`).
- Auto-reconnect with backoff when the port disappears, and a status broadcast.
- Replay: choose a capture file, play at 1× / 5× / instant into the live event.
- Rotating raw-capture recording during real events (keeps the last N MB), so a problem at an event can be replayed later.

**Tests:** manager with a fake port (an `EventEmitter` honouring the same interface) — connect, data, unplug, reconnect; replay end to end into the timing service on a temp db, producing finished, scored runs. Sections 4 and 5 of the test plan: the golden events replayed as byte streams must score to the same results.

*As built:* `ports.js` loads `serialport` 13 on first use (a failed binding becomes an error on the Hardware page, not a crash) and lists ports; on Linux without `udevadm` (containers, minimal images) it lists `/dev/tty{USB,ACM,AMA,S}*` itself, because `serialport` crashes the process there instead of rejecting. `openErrorHelp` turns permission denied (with the `dialout` fix on Linux), busy and not-found errors into plain words. `manager.js` (`createHardwareManager`) reads the `hardware` setting (`{ enabled, port, interface, recordRaw }`; defaults off), takes the split count from the live event when it connects, and routes timer events to the timing service: start → `start`, finish → `finishNext` with `rawMs` (a missed split ends the split list so later splits keep their places), reset start → `timerEvent('reset_start')`, reset finish → `resetFinish`, disconnect and operator reset all → `timerEvent('clear')`. Battery, splits and warnings go to a 50-line log in the status. Reconnects wait 1, 2, 5, 10 then 30 s. `replay.js` plays a capture as a port at 1×, 5× or instantly (source `replay`). `recorder.js` writes `<dataDir>/captures/hw-<time>-<device>.axtcap`, rotating at 5 MB and keeping 4 files. `scripts/capture-serial.js` records a real timer for fixtures. `index.js` starts the manager last and stops it on shutdown. The status reaches the admin stream in P5.5. Changing the live event's split count takes effect on the next connect (P5.5 restarts the manager when settings change). Keeping the timer and the timing service in step: the timer takes a message's new state only when the timing service accepted every event it produced (a refused reset finish, a start with no live event or a failed write leave the timer as it was; an unplug or reset all always clears). When another event goes live, the timer drops its cars on course, so a finish never pairs with another event's start. When the port closes with cars on course, they are cleared in the timing service too, since the new connection starts a fresh timer. Start, stop, replay and reconnects each take a ticket and give up after any await if a newer one began, so a stop right after a start or a replay always wins, and starting with hardware turned off closes the open port. Recordings started in the same second are numbered after the highest one there, pruning orders them by time and number, and never deletes the file being written.

### P5.5 — Hardware page and API
| Method | Route | Permission |
|---|---|---|
| GET | `/api/v1/hardware` | `timing.manage` (status, settings, detected ports) |
| PUT | `/api/v1/hardware` | `timing.manage` (settings) |
| POST | `/api/v1/hardware/start`, `/stop`, `/restart` | `timing.manage` |
| POST | `/api/v1/hardware/reset-start`, `/reset-finish`, `/reset-all` | `timing.manage` |
| GET | `/api/v1/hardware/battery` | `timing.manage` (TLink) |
| POST | `/api/v1/hardware/replay` | `timing.manage` (`{ file, speed }`) |
| GET | `/api/v1/hardware/captures`, `/captures/:name` | `timing.manage` (download recordings) |

**UI:** Hardware page with port picker (refresh list), interface picker (JaCircuits Normal, JaCircuits Chrono, TLink Direct), connect/disconnect, a live log of the last 50 messages, battery levels for TLink sensors, reset buttons, replay controls, and clear error help (permission denied, port busy, binding not loaded).
The Time Keeper console (P4B.5) gains a small hardware status indicator.

*As built:* `api/hardware.js` + `schemas/hardware.js`, page `/c/:club/admin/hardware` (also at `/c/:club/events/:id/hardware`, where the Time Keeper badge links, so a Time Keeper signed in with the event's PIN can open it) (`HardwareView.vue`, helpers in `web/src/hardware.js`, nav item "Hardware"). The timer is one per install and feeds the live event, so `timing.manage` is checked against the live event's club; with no live event only the owner may use the page. Saving settings restarts the manager. Recordings and files to replay live in `<dataDir>/captures/` (plain `.axtcap` names only, no paths); replay needs a live event. **Changed from the plan:** status is polled every 2 s by the page (and every 10 s by the Time Keeper's "Timer: …" badge, shown only on the live event) instead of an `admin` stream: it is one install-wide status for one or two operator screens, and the streams are per event. Every write is audited as `hardware.*`. Restarting, saving settings or starting a replay with cars on course clears them in the timing service too, since the fresh timer can't finish them. The page refreshes the recordings list every 10 s while open, and a failed save keeps the form as typed.

*Added later (outside the plan, Chris, 2026-12-16): timer settings on Server settings.* The serial port belongs to the computer, so **Server settings** has a **Timing hardware** card with the same connection form as the Hardware page (`HardwareConnectionForm.vue`; interface, port, scoreboard, raw recordings) and a new **Speed (baud)** setting (`baud` in the `hardware` setting, one of `BAUD_RATES` in `ports.js`, default 9600; the port opens at it, recordings note it, and the unreadable-data hint names it). `GET /hardware`, `GET /hardware/ports` and `PUT /hardware` also allow `server.manage` (owner and club admins) while **no** event is live, so the timer can be set up before race day; the demo club's admins never (their logins are public). While an event is live these stay with that club's `timing.manage`, and the card says so and links to the event's Hardware page; the course fixes, log, replay and recordings stay there. The reply's `live` gains `clubShort` for that link.

### Left course (added after P5.5)
Chris chose (2026-12-07) a way to fix a car that drives off the course without crossing the finish, which rm couldn't: every later finish took the start before its own. A DNF, in Chris's words. The Time Keeper's queue shows **Left course** on each car that is on course (the first *n* queued cars, *n* = cars on course). `POST /api/v1/runs/:id/left-course` (`timing.manage`, no body) runs the `leftCourse` queue operation: the queued run finishes with a DNF and no time, and its place in the queue is its place on course. In the same transaction the timing service stores a `remove_start` timer event naming that start's timer event id (`timer_events.start_id`, migration 008), so a restart rebuilds the same list; a car that hasn't started is refused (409). After the commit the service tells its `onCourseChange` listeners, and the hardware manager drops the same start (and the splits it reached) from the timer with a `removeStart` message, if the timer had the same number of cars on course; otherwise it leaves the timer alone and logs a warning to use Reset all. The Time Keeper's (and the manual timer's) **Reset start** and **Clear course** reach the timer the same way: before, only the Hardware page's buttons did, and the two lists could drift apart. Changes the timer sent itself (source `hardware` or `replay`) are not echoed back. The Hardware page says where the button is. Reset finish never picks a run that left the course (it skips the runs named by `remove_start` events), so it undoes the last real finish and puts back the matching start.

### P5.6 — Scoreboard display output (optional)
Skipped on 2026-12-07, then **built** on 2026-12-10 when Chris asked for it back, following rm's pattern for the bytes.

`display/ra6x80.js`: send each finish time to an RA6X80 scoreboard (rm's `convertTimeToHexForRA6880Display`: `0x80`, digits reversed, padded, `13 10`). Only if Chris or another club still uses one; needs a capture or the device to verify.

*As built:* `server/src/hardware/display/ra6x80.js` `encodeTime(rawMs)` builds rm's bytes exactly: `0x80`, the digits of the time in ms (seconds with three decimals, point dropped, so 0.5 s is `0500`) from the last digit to the first, byte 30 in each empty place up to 6, then CR LF. A time of 1000 s or more sends 7 digits, as rm did. New hardware setting `display` (`''` or `'ra6x80'`, default none; optional in the PUT body so an older page still saves), a **Scoreboard** picker on the Hardware page. After every finish the timer sends (whether or not a car was queued, as rm did), the manager writes the bytes to the port the timer is on (`PortLike.write`, added to `ports.js`); nothing is written during a replay, and a failed write only logs a warning. **Changed from the plan:** the same port as the timer, not a second port, because that is what rm did (the board hangs off the AC4 or TLink Direct; Chris, 2026-12-10). **Not checked on a real board:** rm padded with byte 30, not the digit 0 (48), which may be a slip for `0x30`; it is kept as rm sent it and listed in master plan §8.

### P5.7 — Cross-platform hardware check
Run the same session (live device + replay) on Windows, macOS and a Pi 5, and record results in `conversion/adr/003-hardware-validation.md`. Include a USB-serial adapter check (FTDI, CH340, Prolific), as those drivers differ by OS.

### P5.8 — Hardware test hardening (before 3.0.0)
The parts of the test plan above that P5.1–P5.5 didn't build, tracked in issue #72. Needs no hardware, so it can run any time; it must be done before the 3.0.0 release candidate (P8.7).
- Fuzzing (section 1): seeded random bytes and mutated fixtures (flipped, dropped and duplicated bytes), invariants only.
- Wrong-baud streams (section 1): warnings only, never a fake start or finish.
- Reference model check and the long event-day stream (section 3).
- The golden events replayed as timer byte streams through manager, timing service and scoring (section 4).
- The coverage gate (over 95% in `framing.js`, `parsers/`, `timer.js`) in CI, and a nightly job with many more fuzz and model cases.

*As built (part 1: fuzzing, wrong baud, coverage gate):*
- `server/test/helpers/hardwareStream.js` is the stream generator the plan calls `hardwareStream.js`: it encodes steps with the same code as the derived fixtures (`scripts/derive-hardware-fixtures.js` `stepChunks`), runs reads through framing, parser and timer, and makes random bytes, device-shaped random frames and damaged copies (flipped bits, dropped and doubled bytes).
- `server/test/hardware/fuzz.test.js`: random bytes, random frames, damaged fixtures and random operator actions (reset start and finish, left course, clear) mixed into timer messages. Invariants only: nothing throws; frames end with their terminator and fit the 32-byte cap (`MAX_FRAME`, not the 256 the plan guessed); messages and events are well formed; at most 10 finished cars are kept for reset finish; a split timer never holds more times than there are cars on course; `applyMessage` never changes the state it is given; the same bytes give the same result however the reads are split. `AXTIME_FUZZ_CASES` raises the case count and `AXTIME_FUZZ_SEED` repeats a failure.
- `server/test/hardware/wrongBaud.test.js`: the serial line is simulated (8N1, sampled mid-bit, bytes with a bad stop bit still handed over, the worst case) to read every fixture at 1,200 to 115,200 baud. **Finding:** garbage never becomes a start, split, finish or reset, but it often gives no warning either on a short stream (the bytes wait in the frame buffer for a terminator), and on JaCircuits a garbled byte is often 248, so a wrong rate looks like a timer that keeps disconnecting. The baud rate is fixed at 9600 in `ports.js`, so this only happens if a timer is set to another rate; **since built:** after 3 unreadable messages in a row (`GARBLED_AFTER` in `manager.js`) the status is `garbled`, the log says once what to check (interface, 9600 baud, cable), the Hardware page shows it and the Time Keeper's timer badge reads "unreadable data", until a readable message arrives. It catches the wrong interface chosen too.
- `npm run test:hardware-coverage` (`scripts/check-hardware-coverage.js`) checks each file on its own (Node's thresholds only check the total) and runs as its own CI job. `.github/workflows/nightly.yml` runs 20,000 fuzz cases from a new seed each night.
- Not built: reporting a trailing partial frame when the port closes (section 1). The manager starts a new framer on every connection, so the bytes are dropped quietly, as before.

*As built (part 2: model check and event day):*
- `server/test/hardware/model.test.js`: the reference model is a plain list of cars, each with the true time it started and the splits it reached (missing while it may still come, `null` once missed), and takes elapsed time from the true times, not the stamps. Seeded random scripts (starts, splits on 0–2 configured split timers, finishes, reset start and finish from the device and the operator, left course, clear, unplugs, TLink sensor errors, resends and duplicates, battery reports; Normal: times, resets, unplugs) go through the timer as real bytes and through the model; both must give the same events and the same cars on course. 500 scripts of 150 steps per device in `npm test`, more in the nightly job. A car left on course over 10 minutes is taken off (as the Time Keeper's Left course does), so every time fits one clock cycle.
- `server/test/hardware/eventDay.test.js`: 1,500 runs over 8 hours per device with up to three cars on course, no passing, about 29 wraps of the JaCircuits clock, and mishaps (false starts and finishes undone with the reset buttons, unplugs between cars, TLink start errors with the resent start, duplicate starts, battery reports), cut into random reads. Every car ends up with its own time and split, the warnings are exactly the expected ones, the state stays small (frame buffer, cars on course, reset finish memory), and the day runs in well under a second (about 0.1 s).
- `eventDay()` in the helper builds these days from a list of run times; part 3 reuses it for the golden events.
- **Decided (section 3 questions):** a finish stamp equal to the start stamp is one whole clock cycle (1,000 s on JaCircuits, 11.6 days on TLink), never zero. A run longer than a cycle can't be told from a short one by the stamps alone, and no autocross run gets near 1,000 s, so there's no warning for it. TLink keeps rm's "same stamp = resend" rule even long after: the clock would need 11.6 days to come back to the same ms. Both are unit tests in `timer.test.js`.

*As built (part 3: golden events replayed):*
- `server/test/hardware/goldenReplay.test.js` drives each of the five real events again: the Car Queuer queues each car before its start (a driver's next run waits until their last one finished, since a driver is queued once), `eventDay()` turns the stored raw times into the timer's bytes with several cars on course and the same mishaps as the event-day test, the bytes go into a port of the real hardware manager, which feeds the real timing service on a temp database, and the cone counter and Time Keeper call each run's cones and penalty as it finishes. Every run must end up with its stored driver, session, raw time, cones and penalty, and every driver's results (all of `PARTICIPANT_RESULT_FIELDS`) and the top times block must equal `scoreEvent` on the fixture, which `golden.test.js` ties to rm's stored results.
- **Changed from the plan:** the events with placeholder times over 999.999 s (two of the five store 666 s or 9,999 s for runs that never finished) can't be sent by a JaCircuits timer, whose clock and time frames have 6 digits of ms, so they replay on TLink only. Two runs stored with no time are timed by the timer and then set to 0 by the Time Keeper.
- Each replay takes a few seconds (about 2,500 timing operations), so `npm test` replays every event once, on the three devices in turn; the nightly job (`AXTIME_REPLAY_ALL=1`) replays every event on every device it fits (11 replays).
- The real P5.1 captures' "truth" replay (section 4, second item) waits for real captures.

### P5.9 — Timer capture kit
Lets a club record what its timer really sends, labeled, and send it to us, so real captures can replace the derived fixtures (master plan §8). Plan, with the reasoning and Chris's additions (console buttons, no club needed, a plain live view): [Timer capture kit plan](https://claude.ai/artifact/Aq9d5Z8mtCJ4iXwQq74Krb). Built in parts:
1. **Live view and recording, capture format 2, `axtime timer-test`** (this part).
2. Guided test: scripts of steps per timer, the console button catalogue and "Record a button", display readings, a draft `.truth.json` and a report.
3. Review screen, zip download, Send to AXti.me (private upload to live.axti.me); then event-day mode and a club guide.
4. `scripts/import-capture.js` and `scripts/slice-capture.js`, a test that runs every real capture against its truth, the RA6X80 scoreboard script.

Chris's answers to the plan's open decisions (2026-12-16):
- **Sending:** both a zip download and "Send to AXti.me", an upload to live.axti.me with no account. Uploads stay private on live and never go to GitHub: readings are not public. No prefilled GitHub issue. **Changed** (Chris, 2026-12-18, "only allow the live transfer for a registered device. otherwise they send it via email"): Send to AXti.me goes only from an RM connected to the club on live.axti.me, with the club's key (live checks each upload and keeps a copy it rebuilds, rm-live L33); any other RM shows **Download and email** (`SendByEmail.vue`), which saves the zip and opens a mail to captures@axti.me filled in by the server (`emailDraft` in `services/captureSend.js`). The timer test sends with the key of the only (non-demo) club on the computer that has one (a recording doesn't say which club made it, so with two it emails), and only for that club's admins (`events.manage`: sending speaks for the club, so not a Time Keeper); `axtime timer-test` has no club, so it always emails. The same goes for the event timer recording and the event-day recording (phase 17).
- **Terms:** a club agrees its recording may be used, anonymized, as test data; only a capture a developer picks becomes a fixture in this repository.
- Event-day mode is in; recording only with no car on course; built now, before the beta; display readings are asked for (for now).
- The main point is hardware RM doesn't read yet (a console mode like FarmTek's TAG Heuer): it's recorded raw, with the volunteer's labels, so a parser can be written from it.

*As built (part 1):*
- `server/src/hardware/session.js` `createCaptureSessions`: one session at a time opens a port (at the chosen baud), writes a format 2 file `cap-<time>-<device or raw>.axtcap` in the captures folder, decodes what arrives with the same framing, parsers and timer as timing (when a timer type is chosen), and keeps the last 500 entries (reads as hex and text, decoded messages with the timer's events, markers, writes, port open/closed) for the page. If the hardware manager has the port, the session stops it and starts it again after; it refuses while the timer has cars on course or a replay runs. An unplugged port is opened again every second and the file marks when. `cap-` files are never pruned (the raw recorder only prunes `hw-`).
- `server/src/api/timerTest.js`: `GET /timer-test` (`?since=` the last entry the page has), `GET /timer-test/ports`, `POST /timer-test/start` (port, device or null, baud, splits, notes, console), `POST /timer-test/mark` (a note), `POST /timer-test/stop`, `GET /timer-test/recordings` and `/recordings/:name`. After setup: `timing.manage`, scoped like the hardware API. Before setup (no users): only requests from this computer's loopback address, and none at all behind a trusted proxy. In its own file, so the hardware settings work on `api/hardware.js` doesn't collide.
- Page `/timer-test` (`TimerTestView.vue`): pick port, timer type (or "just show the bytes"), speed and splits; start; the live list, newest first, with decoded meaning, warnings and an optional hex column; add a note at any moment; stop and save; download recordings. Polled twice a second while recording. The router lets it through while setup is pending; the setup wizard and the Hardware page's Recordings card link to it.
- `axtime timer-test [--out <folder>] [--no-browser]` (`server/src/cli/timerTest.js`): RM from a throwaway data folder on 127.0.0.1 and a free port, no mDNS, live sync or update checks, recordings in `./axtime-captures`; Ctrl+C stops it and deletes the throwaway folder.
- **Changed from the plan:** the plan said the command needs no database. It uses a throwaway one instead, so the same server code and page serve both, and nothing is left behind.
- The chosen baud reaches `openPort(path, { baudRate })`; the hardware settings work adds that option to `ports.js` (until then ports open at 9600).

*As built (part 2, the guided test):*
- `server/src/domain/captureKit/` (pure): `scripts.js` (Basics, Display check, Cars on course, Splits, Faults, Clock wrap; `scriptsFor({ device, splits })` keeps the ones a timer can do, `expectedFor` turns a `run` into start, splits and finish and keeps only finishes and reset finishes on a Normal timer), `consoles.js` (the button catalogue: FarmTek Polaris with its modes JAC Chrono, JAC Normal and TAG Heuer, which RM can't read yet; Race America AC4, JA Circuits and TLink with modes but no known buttons; `BUTTON_FUNCTIONS` for Record a button), `judge.js` (`judgeCapture` judges every step from the markers and what RM decoded, `buildTruth`, `buildReport`).
- Markers: `{ kind: 'step', phase: 'begin', script, step, button? }`, `{ kind: 'step', phase: 'end', script, step, outcome: done | skipped | other, note? }`, `{ kind: 'display', script, step, ms }`. Button steps use script `buttons` and the catalogue button's id, or `record` for one the volunteer describes. The session refuses a step the test doesn't have and an end that isn't the step under way; `POST /timer-test/mark` answers an end or display with the step's verdict. `GET /timer-test` adds `step` (under way), `steps` (judged so far) and `clock` (the last stamp, for the clock wrap countdown).
- Verdicts: `matched` (same events in order, by type, split index and warning code; battery reports never count), `mismatch`, `recorded` (steps that expect nothing in particular: faults, buttons), `skipped`. A button's outcome is `bytes`, `none` or `unreadable`.
- On stop the session reads its own file back, decodes it (`hardware/timeline.js` `decodeTimeline`, the same framing, parsers and timer) and writes `cap-….truth.json` (with a timer type) and `cap-….report.json` beside it, created only if no file has that name. The recordings list and download include them.
- **Changed from the plan:** the draft truth's `events` are everything RM decoded from the whole capture, not only the matched steps' expected events, because that is what the fixture test compares; `steps` says which parts still need a developer's decision. The report adds frame endings (assumption 4), the Chrono display time frames against RM's times (assumption 2) and clock drift in ppm against the computer's clock (runs of 10 s or more).
- Page: the start form asks guided or just watch, the console and its interface mode (which sets the timer type), firmware and USB adapter. `GuidedTimerTest.vue` lists the scripts with Begin / Again and each step's verdict, shows the step under way with Done, Skip and Something else happened (with a note), asks for the display's time after a display step, counts down to the clock wrap, and has the console's buttons and Record a button. A plain recording can show the guided steps too.

*As built (part 3, review and send):*
- `server/src/services/captureSend.js`: `packCapture` zips the capture, its draft truth and report and a README with the terms (`domain/captureKit/terms.js` `CONSENT_TEXT`, also shown on the page); `createCaptureSender` uploads it to `<liveUrl>/api/v1/captures` with rm-live's contract (raw zip, `X-Capture-Consent: test-data`, `X-Capture-Mode`, optional `X-Capture-Timer` from the capture's header, `X-Capture-Club`, `X-Capture-Note`, `X-RM-Version`, URL-encoded; 201 with a `receipt`) and keeps the receipt in `cap-….sent.json`. 404 (an older live), 413, 429, 503 and no connection each say so and point to the zip. Off when `liveEnabled` is false.
- `GET /timer-test/recordings/:name/zip`, `POST /timer-test/recordings/:name/send` (`{ consent: true, club?, note? }`; not while that recording runs); the list says `sent` per recording and `canSend`.
- Page: stopping a recording opens **Review and send** (`TimerTestReview.vue`): the report in a few lines, the steps with their verdicts, Download the zip, and Send to AXti.me behind the agreement box, then the receipt.
- `axtime timer-test` keeps live sync off in its throwaway server, but Send follows the real install's live.axti.me settings (its config file and variables, read without writing: `sendSettings`). The mode sent is the recording's (`guided` or `live`; `event-day` comes with event-day mode). The contract is copied into `sync-protocol.md` (Timer captures).
- **Changed from the plan:** no prefilled GitHub issue (readings aren't public, Chris), and the keypad photo is left for later.

*As built (part 4, fixtures and the scoreboard):*
- `scripts/slice-capture.js` cuts a recording to a window (seconds, minutes:seconds or a date and time) with `sliceCapture` in `hardware/capture.js`, which keeps reads, writes and markers, each rebuilt from its known fields; the event-day zip uses it with `readsOnly` (its terms speak only of what the timer sent).
- `scripts/import-capture.js` takes a zip (timer test or event day), a folder or one `.axtcap` and writes `server/test/fixtures/hardware/<device>/captured-<name>.axtcap` with a draft truth built again from the file (`decodeTimeline`, `judgeCapture`, `buildTruth`), so it always matches the bytes; the header loses `usb.path` and every typed note is printed to check for personal details. `--device` for a raw recording.
- `server/test/hardware/captures.test.js` (helper `test/helpers/captureTruth.js`): every `captured-*` fixture decodes to its truth's `events`, also byte by byte and in random reads (split only within a port-open stretch, as the timeline starts over at a close), and fails while the truth is a draft or the header names the port. `fixtures.test.js` now checks only the derived files, whose "no bytes left over" rule a real capture can't promise.
- **Scoreboard script** (all timers, only when the start form's "A Race America RA6X80 scoreboard is wired to this timer" box is ticked: its steps write to the timer's port; `scoreboard` in `POST /timer-test/start` and the capture header, `scriptsFor({ scoreboard })`): three steps send a time to an RA6X80 on the timer's port as they begin (`send` on a step; the session writes `encodeTime` and records it as a write), 123.456, then 45.123 with RM 2's pad byte 30 and with the digit 0 (48), and ask what the board shows. The reading goes in the step's `scoreboard` (`sentMs`, `padByte`, `shownMs`, `agree`), not in the display check, and the report adds `scoreboard: { readings, noTime, agree }`. A step can't begin while the port is unplugged; a failed write is noted in the file.
- **Changed from the plan:** the event-day truth (`event-day.truth.json`) isn't used by the import: the fixture's truth comes from the sliced recording, and the day's run times stay in the zip for a developer to compare by hand.

*As built (part 3b, event-day mode and the club guide):*
- `server/src/domain/captureKit/eventDay.js` (pure): `eventWindow` (the event's first to last hardware timer event, widened by 15 minutes; times typed by hand don't count), `recordingsForDay` (the `hw-*.axtcap` files that overlap it), `eventDayTruth` (the draft truth `event-day.truth.json`: the event's date and timing settings, every run by number with its times, cones, penalty and splits, and every timer event linked to its run by number; no event name, place, driver, car or class). `EVENT_CONSENT_TEXT` in `terms.js`.
- `captureSend.js`: `recordingSpan` (a raw recording's start from its header, end from its last whole read), `sliceRecording` (a recording cut to the window, `capturedAt` moved to the new start, `slicedFrom` naming the file: one file runs until 5 MB, so it can hold other days and other clubs' events), `packEventDay` (the cut recordings, the truth and a README), and on the sender `eventReceipt`, `packEvent` and `sendEvent` (`X-Capture-Mode: event-day`, the timer from the first recording's header, the receipt in `event-<id>.sent.json`), sharing one upload with `send`.
- `GET /events/:eventId/timer-recording` (the recordings found, run and timer counts, `tooBig` over live's 5 MB, `canSend`, `sent`), `GET …/zip` (audited), `POST …/send` (`{ consent: true, club?, note? }`, 409 with nothing to send; audited). `events.manage` for the event's club (club and event admins, not PIN volunteers, since the agreement speaks for the club); the demo club's events answer 404 (public logins, real timer). It needs a club, unlike the timer test.
- Page: a card under the event's **Raw times** (`EventTimerRecording.vue`), hidden from anyone without that permission, with the same agreement box, Download the zip, Send to AXti.me and the receipt (Send again after one).
- Club guide `docs/timer-capture.md` ("Help us support your timer"), in the docs site sidebar.
- **Changed from the plan:** the plan picked recordings by the event's date; RM picks them by when the timer fed the event (its hardware times) and cuts them to that, which works for an event that runs past midnight and keeps other events on the same computer out. The raw recorder still keeps only its newest four files, so the guide asks clubs to send within a day or two.

---

## Done when
- [ ] All three interfaces time real runs on Windows, macOS and a Pi.
- [x] Parsers and timer state machine have over 95% coverage, driven by the derived fixtures (and real captures once they exist), and every item in the test plan has a test (P5.8; the per-capture truth test, `captures.test.js` from P5.9 part 4, waits for real captures).
- [ ] Fuzz and model-check tests run in `npm test` (fixed cases) and in a nightly CI job (many more cases).
- [ ] The golden events replayed as timer byte streams score to the same results.
- [ ] Replay of a full recorded event produces the same results as the live session did.
- [ ] Unplugging and replugging mid-event recovers without restarting the app.
- [ ] Feature inventory rows for hardware ticked.

## Open questions
1. Which devices does Chris have on hand for captures (and does anyone still use JaCircuits Normal or TLink)? *Answer (Chris, December 2026): none yet and no Pi 5; build from derived data (P5.1) and capture later.*
2. Splits: how many do clubs use in practice (0, 1 or 2)?
3. Is the RA6X80 scoreboard still in use (P5.6)? *Answered: skipped for now (Chris, 2026-12-07); then built (Chris, 2026-12-10).*
4. Any new hardware worth planning an interface for later (for example network-attached timers)?
