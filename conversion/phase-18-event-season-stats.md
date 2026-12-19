# Phase 18 — Event and club stats

**Goal:** RM shows the numbers a club gets asked for: an **Event stats** page for each event (live during the day, final after) and a club **Stats** page with trends over the last 12 months, a season, or two seasons side by side. All of it is worked out from data RM already keeps, so it also covers events imported from RM 2.x.

**Asked by Chris (2026-12-18):** "What if we added an event stats page. Stats like registration count, checked in, paid, tech'd, no shows; runs, cones, DNFs, best time, photo count … maybe some analysis on the last 12 months of events or year over year stats." Then: "Plan it."

**Outcome you can demo:** add the demo club (`npm run demo`) and run today's event with the demo timer for a few minutes. **Stats** on the event page shows 74 entries, 71 checked in, 3 no-shows, 9 first-timers, 212 runs, a cone every 6.1 runs, TTOD and PAX TTOD, the closest class (STR, 0.041 s), 41 runs an hour in heat 2 and a 6-minute gap with nothing on course at 10:42. The numbers move as runs come in. The club **Stats** page shows entries per event for the demo season as bars, the no-show rate and first-timers as lines, how many of last year's first-timers came back, the classes that grew and shrank, and runs per hour by site. **Compare seasons** puts this season beside last season. **Print event report** gives one page for the board or the region.

**Depends on:** Phase 4A (scoring results and the existing TTOD stats), Phase 4B (runs with `finished_at`), Phase 3 (registration, check-in, tech, workers), Phase 7 (seasons), Phase 13 (photos, for the photo counts), Phase 9 (imported history, which makes the trends useful on day one). Phase 10 for the optional public slice (P18.7). It can ship in any 3.x release. **rm reference:** rm 2.3.7 had the TTOD and "fun" stats (cone killer, most DNFs, most reruns), which RM 3 already rebuilt (`domain/scoring/stats.js`), and nothing across events.

**Phase number:** 15 and 16 are proposed for rallycross and member accounts (plan docs, not yet in this folder) and 17 is event recording, so this is 18.

**Not in this phase:** money (fees collected, refunds), which waits for the registration and payments work; rerun reasons, which RM doesn't record (decision 7); per-driver career stats on the member page (Phase 7 already shows season standings there).

---

## What RM already keeps
Every number below comes from columns that exist today; no new data has to be entered.

| Data | Where | Gives |
|---|---|---|
| Entries | `participants` (`is_placeholder` = 0) | Entry count, classes, run groups, ladies, rookies (`is_rookie`), FUN |
| Registration state | `participants.checked_in`, `teched`, `paid` | Checked in, teched, paid, no-shows |
| Member link | `participants.member_id`, `members.is_member` | Members against non-members, unique drivers across events, first-timers, retention |
| Cached results | `participants.best_ms`, `best_pax_ms`, `total_runs`, `counted_runs`, `total_cones`, `total_dnfs`, `total_reruns`, ranks and diffs | Runs per driver, cone and DNF totals, gaps between places |
| TTOD block | `event_stats.stats_json` (`domain/scoring/stats.js`) | TTOD, PAX, men's, ladies', FUN, cone killer, most DNFs, most reruns |
| Runs | `runs` (`raw_ms`, `cones`, `penalty`, `session`, `run_group_id`, `finished_at`) | Runs per heat, penalties, the flow of the day |
| Cones by station | `run_cone_hits.station` (advanced Cone Counter mode) | Which station's cones get hit most |
| Timer | `timer_events` (`source`, `kind`, `run_id`) | Finishes that matched no car, reset starts and finishes, hand-timed runs |
| Workers | `worker_checkins` (`station`, `session`, `kind`) | Assigned against checked in, per station and heat |
| Photos | `photos` (`kind`, `status`, `event_id`) | Car photos, approved event photos, photos waiting |
| Event | `events.location_name`, `course_designer`, `sessions`, `date`, `season_id`, `multi_day_id` | Grouping by site, season and weekend |

Imported RM 2.x events carry the same columns, including `finished_at` from rm's `finishTimestamp` (`domain/importers/rm/read.js`), so trends and flow work for a club's whole history.

### What isn't there, and what we do instead
- **Run start time** is not stored in normal mode (the timer sends only a finish). A run's start is taken as `finished_at − raw_ms`, which is exact for a timed run. In Chrono mode the matched `start` in `timer_events` is used when present.
- **Rerun reasons** are not stored (decision 7). The page counts reruns, and shows timer signals (unmatched finishes, resets) beside them.
- **First event before RM** can't be known. A first-timer is a driver with no earlier entry at this club in RM's data, imports included (decision 3). Clubs whose history starts with RM 3 see inflated first-timer counts for the first season; the page says so when the club's oldest event is under a year old.
- **Fees** are not stored; only the **Paid** tick is (Money waits, see "Not in this phase").

---

## Definitions
Written down so the page, the CSV and the tests agree. All times are integer ms (non-negotiable 3); averages are rounded for display only.

- **Entry:** a participant that isn't a placeholder ("UNKNOWN DRIVER"). A driver who runs two cars is two entries and one driver.
- **Driver:** an entry's `member_id`; an entry with no member link counts as its own driver, matched across events by first and last name, case and spaces ignored (decision 3).
- **Showed up:** has at least one run (any status, including DNF and rerun). **No-show:** registered, no runs (decision 2). Split into **checked in, no runs** (left early, broke down) and **never checked in**.
- **First-timer:** a driver whose first entry at this club, in date order, is this event. **Rookie:** the existing `is_rookie` tick, shown separately because clubs use it for their novice class.
- **Run:** a finished run (`status = 'F'`), including runs timed to an UNKNOWN DRIVER placeholder. Queued runs are not counted. **Rerun:** `penalty = 'rerun'`; counted in "runs on course" but not in "runs per driver", as in scoring.
- **Cone rate:** cones ÷ finished runs that aren't reruns, shown as "a cone every N runs" and cones per run.
- **Heat:** `runs.session`. Within a heat: **first start**, **last finish**, **runs per hour** = finished runs × 3,600,000 ÷ (last finish − first start).
- **On course:** the union of each run's [start, finish]. A **gap** is time inside a heat with nothing on course; gaps under 30 seconds are normal staging and are not listed. The page lists the three longest gaps per heat with the run before and after.
- **Class gap:** in each class group with at least two timed drivers, 2nd place's `diff_prev_class_ms`. **Closest class** is the smallest.
- **Biggest improvement:** best time against the driver's first counted run, for drivers with at least two counted runs.
- **Course time:** the median `raw_ms` of counted runs, a fair "how long is this course" number that a few slow novices or a DNF don't skew.

---

## Design

### Event stats page
`/c/:club/events/:id/stats`, an item **Stats** in the event bar after **Results** (icon `ChartColumn`), shown to people with `stats.view` (decision 1). One column of sections on a phone, a grid on a laptop, each led by stat tiles with the detail below.

| Section | Tiles | Detail |
|---|---|---|
| **People** | Entries, checked in, teched, paid, no-shows, first-timers | Members / non-members, ladies, rookies, FUN; classes by size (bars, largest first, with the smallest called out); run groups by size; the list of no-shows and first-timers (names, admins only) |
| **Runs** | Runs, runs per driver, cones, DNFs, off course, reruns | Cone rate; cones by station (advanced mode only, bars); most-hit station; cone killer, most DNFs and most reruns from the TTOD block |
| **Times** | TTOD, PAX TTOD, ladies' TTOD, FUN TTOD, closest class, course time | Class gaps (1st to 2nd, every class, closest first); biggest improvements (top 5) |
| **Flow** | First start, last finish, runs per hour, longest gap | Per heat: start, finish, length, runs, runs per hour; a timeline per heat (runs as ticks, gaps shaded); the longest gaps with the cars around them |
| **Workers** | Assigned, checked in | Per heat and station: assigned against checked in, empty stations highlighted |
| **Timer** | Unmatched finishes, reset starts, reset finishes, hand-timed runs | Per heat, so a beam problem in one heat stands out |
| **Photos** | Event photos approved, car photos, waiting for review | Links to the gallery and review pages |

- **Live:** the page joins the event's `results` and `reg` streams, listens to every message on them (realtime gotcha in AGENTS.md: a page must take every message of a stream it joins), and fetches the stats again at most every 5 seconds while messages arrive. Photos have no stream; they refresh on the same fetch. After results are settled the page says **Final**.
- **Multi-day events (Phase 14):** each day has its own page. Day 2 and later add a **Weekend** tile row: entries counted once per driver across the days, runs and cones added up.
- **Empty states:** before any run the Runs, Times, Flow and Timer sections show one line each ("No runs yet"), not zeros.

### Club stats page
`/c/:club/stats`, an item **Stats** in the club nav (icon `ChartLine`), `stats.view`.

- **Range:** **Last 12 months** (default, decision 6), **Season** (any season), or **Compare seasons** (two seasons side by side). Only events with at least one run count, so a cancelled or future event doesn't drag averages down.
- **Attendance:** entries per event (bars by date), with unique drivers and the no-show rate as lines; totals for the range (events, entries, unique drivers, average entries per event).
- **New and returning:** first-timers per event; of the first-timers in the range, how many came to another event later (the last 60 days of the range are left out of "came back", since they've had no chance yet); drivers by events attended (1, 2–3, 4–6, 7+).
- **Classes:** entries per class in the range against the same length of time before it, sorted by change, so growing and shrinking classes show at the top and bottom. Classes are matched by name; a class renamed between seasons shows as one gone and one new.
- **Courses and sites:** per `location_name`: events, average runs per hour, median course time, cone rate. One row per event below, so a slow layout stands out. Course designer shown when filled in.
- **Event table:** one row per event: date, name, site, entries, showed up, no-shows, first-timers, runs, runs per hour, TTOD. Click goes to that event's stats.
- **Compare seasons:** the totals of two seasons in two columns with the change (▲ 12%), and entries per event of both seasons on one chart by event number.
- **Drivers:** top attenders in the range (names; admins only). No contact details anywhere.

### Where it's worked out
- **Pure domain code** in `server/src/domain/stats/`: `eventReport.js` (one event's sections from its rows) and `clubTrends.js` (the range from per-event summaries plus driver ids and dates). No I/O, no clock: "the last 12 months" is computed from a `today` argument (non-negotiable 8). The existing TTOD block (`domain/scoring/stats.js`) is read as is, not changed, so scoring and the golden tests are untouched (non-negotiable 11).
- **Queries** in `server/src/db/repos/stats.js` (non-negotiable 4): the columns each function needs, for one event or for a club's events in a date range, with `?` parameters only.
- **On read, with a small cache:** each event's summary (the numbers the club page needs) is cached in memory keyed by event id and `events.data_rev`, so a correction to an old event shows at once and a 12-month page doesn't re-read every run on every load. Nothing new is stored in the database, so no migration, no sync trigger and no recording rule are needed.
- **Speed budget (Pi 4):** event page under 50 ms for 300 entries and 1,500 runs; club page under 300 ms for 30 events cold, under 30 ms warm. Measured with a script beside `scripts/bench-timing.js` and noted in the PR. Stats reads never take the timing transaction's lock (plain reads on the WAL database), so they can't slow timing.

### API
- `GET /api/v1/events/:eventId/stats` → the event report (`stats.view`).
- `GET /api/v1/clubs/:clubId/stats?range=12m` | `?season=2026` | `?season=2026&compare=2025` → club trends (`stats.view`). Query validated with valibot; an unknown season is 404.
- `GET /api/v1/events/:eventId/stats.csv` and `GET /api/v1/clubs/:clubId/stats.csv?…` (P18.6).
- Read-only routes, so nothing to record for event recordings (`api/recordInputs.js` lists writes only) and nothing for the service worker's cache (admin pages don't need to open offline from cache).
- One write: the club setting for the public slice (P18.7), through the existing club settings route.

### Permission
A new permission `stats.view` in `auth/permissions.js`, given to `club_admin` and `event_admin` (decision 1). The owner has it as always. Names of no-shows, first-timers and top attenders are part of the page, so it is not public; the public slice (below) carries counts only.

### Charts
Small chart components of our own in `web/src/components/charts/`: `StatTile.vue`, `BarChart.vue` (vertical and horizontal), `LineChart.vue` (one or two series over events), `Timeline.vue` (runs as ticks over a heat, gaps shaded). Plain SVG, colors from design tokens only (`npm run check:tokens`), readable in every theme including sun, and each chart has a visually hidden table of its numbers for screen readers. Decision 4 explains why not a library. They go in the UI kit (`/dev/ui`).

### Exports
- **CSV** of the event report (one section per block, `section,stat,value`) and of the club event table (one row per event), through the existing exports helpers (`api/exports.js`, Papa Parse).
- **Print event report:** one printable page per event (`/c/:club/events/:id/stats/print`, same print styles as printable results): the People, Runs and Times tiles, classes by size, per-heat flow and workers. Names are left off the printout unless **Include names** is ticked, since it is likely to be emailed to a board or region.

### Public slice on live.axti.me (optional)
A club setting **Share event stats on live.axti.me** (off by default, decision 5). When on, a published event sends a `stats` object with counts only: entries, drivers, first-timers, runs, cones, DNFs, reruns, runs per hour per heat, classes by size, and the TTOD block live already shows. Never names of no-shows or first-timers, never paid, never contact details (rm-live non-negotiable 4). It rides the existing results sync (Phase 10) as a new field in `domain/sync/wire.js` and in `conversion/sync-protocol.md` (additive; protocol stays 1), with the same text in rm-live's copy (rm-live non-negotiable 11). rm-live shows it as a **By the numbers** card on the event page and a season summary on the club home: a companion rm-live chunk (L37; L35 went to announcements), built after P18.7 merges.

---

## Chunks

### P18.1 — Event stats engine
- `domain/stats/eventReport.js` with the definitions above; `db/repos/stats.js` (`eventRows(db, eventId)`); `stats.view` permission; `GET /events/:eventId/stats`.
- First-timers need each driver's earliest event date at the club: one grouped query over the club's participants, cached per club by the highest `data_rev` of its events.
- **Tests:** table-driven domain tests for every definition (no-show split, first-timer by member and by name, rerun handling, cone rate with zero runs, run start in normal and Chrono mode, gap detection across heats, class gap with one driver, biggest improvement); the domain function doesn't mutate its input; API: a valid request, a bad id → 400, a Registrar → 403, a public visitor → 401; a golden check that the page's TTOD block equals `event_stats` for each golden event.
- **As built (2026-12-19):** `domain/stats/eventReport.js` (`eventReport`, `driverKey`, `nameKey`), `db/repos/stats.js`, `services/stats.js`, `api/stats.js`, `stats.view` (Club Admin, Event Admin), migration `029_participant_name_index.sql`. Differences from the plan above:
  - First-timers don't need a club cache: the repo asks, per driver of this event, whether the club has an earlier entry (`EXISTS`, one by member id and two by name key: any earlier entry, and one with no member), through the member index and a new index on the name key (migration 029). 4.7 ms for the whole page on the build container with a 300-entry, 1,500-run event and 30 earlier events (about 20 ms expected on a Pi 4).
  - Run start is always finish less raw: the timer's `start` events are not tied to a run in `timer_events`, so Chrono mode has nothing better to offer.
  - Before results are final (settled, or the event's date is past) entries without runs are still waiting, so the API gives `noRuns` and `event.final` and the page decides the wording ("No runs yet" or "No-shows").
  - A timer event goes to the heat its run is in, or whose time on course holds it; one between heats counts in the total only.
  - An unknown or non-numeric event id is 404 (no such event), and any query string is 400. The TTOD block is read as stored (`event_stats`), so the golden check is the scoring tests' own.
  - The Weekend numbers for day 2 and later of a multi-day event are in the API (`weekend`) already; P18.2 shows them.
  - Runs timed to an UNKNOWN DRIVER placeholder count in runs, cones and flow (the car was on course); placeholders are left out only of the people counts and lists.
  - Within one event (or the days of one weekend), an entry with no member whose name matches a linked entry is that member, so a driver entered once linked and once by hand counts once as a driver and as a first-timer.
  - A tie for 1st in a class is a 0 ms class gap.

### P18.2 — Event Stats page
- `views/club/EventStatsView.vue`, route and event bar item, chart components (`StatTile`, `BarChart`, `Timeline`) with UI kit entries, live refresh from `results` and `reg`, empty states, multi-day Weekend row.
- **Tests:** Playwright smoke: demo club event, open Stats, see entries and runs, finish a run with the manual timer and see the run count move; a Registrar doesn't see the event bar item; component tests are not needed beyond the UI kit page rendering.
- **As built (2026-12-19):** `views/club/EventStatsView.vue` (route `/c/:club/events/:id/stats`, admin layout), `components/charts/` (`StatTile`, `StatTiles`, `BarChart`, `Timeline`) in the UI kit, `web/src/eventStats.js` (words, durations, the 5-second throttle), `api/stats.js`. Differences from the plan above:
  - **Stats** is a tile on the event home page (Administration) as well as a tab in the race-day event bar, since the event home page has no event bar.
  - The API's heats carry `finishes` (every finish time) for the timeline; the domain added it here.
  - Workers list only the stations someone was put on, with "Nobody on: …" for the rest, so a club with 22 stations doesn't get a 22-row table per heat.
  - The heat table of timer trouble shows only when there is trouble and more than one heat.
  - Besides the streams, a live page asks again every 30 seconds: timer resets, times with no car and photos send no results or registration message.
  - The demo club's runs all finish at the moment the demo is added, so its Flow section is meaningless until P18.5 spreads them over the day.

### P18.3 — Club trends engine
- `domain/stats/clubTrends.js`: range from `today`, per-event summaries, attendance, retention (with the 60-day rule), events-attended buckets, class change against the previous period, sites, season compare.
- `db/repos/stats.js` (`clubEventSummaries`, `clubDriverEntries`); the per-event summary cache keyed by `data_rev`; `GET /clubs/:clubId/stats`.
- **Tests:** table tests over a built season (builders: three events, a returning first-timer, a driver who came once, a renamed class); `today` near a year boundary; season compare with an empty season; cache: a corrected run in an old event changes the next response; API 400/403/404; bench numbers in the PR.
- **As built (2026-12-19):** `domain/stats/clubTrends.js` (`rangeOf`, `eventsNeeded`, `clubTrends`), repo `clubEvents`, `clubEntries`, `finishedRuns`; migration 030; `runTotals` and `countedRuns` exported from `eventReport.js` so both pages count runs, runs per hour and course time the same way; `GET /clubs/:clubId/stats` with `ClubStatsQuerySchema`. Differences from the plan above:
  - Two caches in the service, not one: each event's run numbers keyed by `data_rev` and max runs, and whole pages keyed by every event's `data_rev`, names and sites, today and the query. Sixteen pages are kept.
  - One migration after all (030, a trigger only): linking an entry to a member didn't move `data_rev`, but it changes who counts as one driver, so the page cache would have kept old numbers.
  - First-timers are found over the club's whole history by the event page's own rule, event by event (any earlier entry, no-shows too), so both pages name the same drivers. Attending, top attenders and "came back" count only events the driver drove at (a finished run). "Showed up" is read from `participants.total_runs` (finished runs, reruns included), not from the runs table, so a long history stays cheap.
  - The last 12 months are today and the 364 days before (29 February becomes 28 February a year back); the classes compare with the 12 months before that, a season with the season before.
  - "Came back" leaves out first-timers from the last 60 days before today (not before the range's end), so an old season counts all of its first-timers.
  - Bench (container, Node 26; 8 years of history, 190 events, 33,000 entries, 29 events of 300 entries and 1,500 runs in the range): cold 12 months 190–250 ms, warm under 1 ms; cold season compare 80–160 ms. Not yet measured on a Pi.

### P18.4 — Club Stats page
- `views/club/ClubStatsView.vue`, club nav item, range picker (12 months, season, compare), `LineChart`, sections above, click-through to event stats.
- **Tests:** Playwright smoke on the demo club: Stats shows the demo season's events, Compare seasons shows two columns; a Time Keeper can't open it.
- **As built (2026-12-19):** `views/club/ClubStatsView.vue` (route `/c/:club/stats`, admin layout), `components/charts/LineChart.vue` (in the UI kit), `web/src/clubStats.js` (range in the address, words), `getClubStats` in `api/stats.js`; **Stats** in the club navigation after Seasons. Differences from the plan above:
  - The range lives in the address (`?season=2026`, `?season=2026&compare=2025`), so a link or a reload opens the same view; the Season and Compare chips show only when the club has one or two seasons with runs.
  - The e2e test makes its own seasons and events through the API instead of using the demo club (the demo club's data is the next chunk), and checks a Time Keeper is refused.
  - The second line of the compare chart is dashed and muted, with a legend, so the two seasons differ by more than color.

### P18.5 — Demo data that tells a story
- Check that the demo club (`domain/demo.js`) gives trends worth showing: a season of events with first-timers who come back or don't, a class that grows, two sites with different runs per hour, a no-show or two per event. Adjust the generator (seeded, so the e2e numbers stay fixed) where it doesn't.
- **Tests:** the demo generator's existing tests, plus one that the demo season has returning and non-returning first-timers.
- **As built (2026-12-19):** `domain/demo.js` adds `demoLastSeason`, `demoFinishTimes` (`DEMO_SITE_PACE_MS`) and `DEMO_NO_SHOW_RATE`; the demo service adds last season (its own season row, year before), skips no-shows' runs, and rewrites each finished day's `finished_at` through `runsRepo.setFinishedAt` (today's runs end a minute before the demo is added). Each draws from its own seeded stream (`DEMO_SEED + 3` to `+ 6`; `+ 2` is the photos'), and a no-show's runs are drawn and thrown away, so this season and today's event come out as before. Differences from the plan above:
  - Last season is six events of two runs each rather than a full copy, to keep adding the demo quick on a Pi (about 1,000 more runs; adding it took 10 s before and 13.5 s after in the container).
  - The growing class is EVX (most of its drivers joined this year); rookies are new this year, so they are this season's first-timers.
  - The story test reads the club stats service over the demo (`services/demo.test.js`): a season to compare with, first-timers who came back and some who didn't, no-shows, sites at different paces.

### P18.6 — Exports and printable report
- CSV routes for the event and the club; **Print event report** page with **Include names**; buttons on both stats pages.
- **Tests:** CSV columns and a row; the printout leaves names out by default; API 403 for a user without `stats.view`.
- **As built (2026-12-19):** `domain/exports/stats.js` (`eventStatsCsvRows`, `clubStatsCsvRows`), `GET /events/:eventId/stats.csv` and `GET /clubs/:clubId/stats.csv` in `api/stats.js` (same permission and query as the JSON routes), `views/club/PrintEventStatsView.vue` (route `/c/:club/events/:id/stats/print`), **Print report** and **CSV** on the event page, **Events CSV** on the club page; columns in `docs/exports.md`. Differences from the plan above:
  - The CSVs go through `formatCsv` (as the results exports do), not Papa Parse directly.
  - The event CSV leaves out the lists of no-shows and first-timers (counts only); TTOD holders are named, as on any results sheet. With names off, the printout shows TTOD times without drivers too.
  - Comparing seasons, the club CSV holds the first season's events; the second is one change of the range away.

### P18.7 — Public slice (optional sync)
- Club setting `shareStatsOnLive` (default off) on Club settings, Live card; `stats` wire field from `domain/sync/wire.js` when on; `sync-protocol.md` section; a test that the wire object holds no names, no paid state and no member ids.
- Companion: rm-live L37 **By the numbers** card (its own PR in AXtime/rm-live, same protocol text).
- **Tests:** setting off sends no `stats`; on sends counts only; turning it off sends `stats: null` so live drops it.
- **As built (2026-12-19):** `numbersData` and `sharesStats` in `domain/sync/wire.js`; `services/sync.js` adds the numbers (from the stats service's `eventReport`) to each `stats` change; `noteStats` and `statsRevs` in `db/repos/sync.js`; `shareStatsOnLive` on `PATCH /clubs/:clubId` and an **Event stats on live.axti.me** card on Club settings, below Live results online. Differences from the plan above:
  - The numbers ride in the existing `stats` row as `stats.numbers` rather than a new kind, so the outbox needs no migration (its `kind` CHECK) and the event's TTOD block and numbers go together. `numbers: null` is sent whenever the club doesn't share, which covers turning it off. A live server without L37 drops the field (valibot `object` strips it).
  - The event_stats triggers only fire when the TTOD block changes, so each send first compares every shared, published event's `data_rev` with the one its numbers were last noted for and notes the `stats` row again when it moved (in memory: after a restart each shared event's numbers go once more). Turning the setting on or off notes every published event of the club at once.
  - Its own card next to Live results online, not inside it: the live card is a component that knows only the connection, and this setting belongs to the club form.

### P18.8 — Docs
- Guide `docs/stats.md` (what each number means, how no-shows and first-timers are counted, the printable report, the public slice), in the docs site sidebar and `docs/README.md`; `docs/features.md` and `feature-parity.md` rows; changelog entries per chunk.
- **As built (2026-12-19):** `docs/stats.md` (Running events in the docs site sidebar and `docs/README.md`), linked from `docs/features.md` Event stats; feature-parity EA-19 now Done (run counts on the Stats page). Changelog entries went in with each chunk (`changelog.d/270-*.md`).

**Done when:** an admin can open any event's stats during the day and see them follow the runs within seconds, the club page shows 12 months or two seasons of trends from RM 3 and imported RM 2.x events, both fit the Pi speed budget, a printable report goes to the board without names, and scoring, golden tests and timing are untouched.

---

## Open questions
Each has a recommendation; the build follows it unless Chris picks otherwise.

1. **Who sees the stats pages?** Recommend **Club Admin and Event Admin** (new `stats.view`). Alternative: also Registrar and Time Keeper for the event page (they'd see names of no-shows).
2. **What is a no-show?** Recommend **registered with no runs**, split into "checked in, no runs" and "never checked in". Alternative: only "never checked in".
3. **How are first-timers and unique drivers matched?** Recommend **by member link, and by first and last name for entries with no member**. Alternative: member link only (walk-ups who never became members would each look new every event).
4. **Charts: our own or a library?** Recommend **our own small SVG components** (bars, two-series lines, a timeline; a few hundred lines, themed with tokens, no new dependency). Alternative: uPlot (MIT, about 50 KB, fast for long time series but built for lines, with bars and theming as add-ons), or Chart.js (MIT, about 200 KB, canvas, harder to theme with our tokens).
5. **Public slice on live.axti.me?** Recommend **build it now, off by default** per club (P18.7 plus rm-live L37). Alternative: leave it for later and keep stats inside RM only.
6. **Default range on the club page?** Recommend **last 12 months**, with Season and Compare seasons one tap away. Alternative: the current season.
7. **Record rerun reasons?** Recommend **not now**: a reason picker adds a tap for the Time Keeper on every rerun. The Timer section's unmatched finishes and resets already point at beam trouble. Alternative: an optional reason (timing fault, course obstruction, other) on the rerun button.
8. **Money:** recommend **Paid count only** in this phase; fees collected against no-shows come with the registration and payments work.
