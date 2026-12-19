# Results exports

RM 3 exports an event's results two ways (phase 6, P6.6). They download from **Print and export** on the event page (`/c/<club>/events/<id>/results/print`), which also prints the results sheet. The CSV files need the `results.publish` permission (Club Admin, Event Admin or Time Keeper), because the results CSV holds club member numbers.

All files are UTF-8. The CSV files start with a byte order mark so Excel reads accents correctly, use commas and CRLF line ends, and quote cells as RFC 4180 says. A cell that would start like a spreadsheet formula (`=`, `+`, `-`, `@`) gets a leading apostrophe, so it shows as text instead of running.

Times are in seconds with three decimals (`45.123`, `61.000`), never minutes, so spreadsheets read them as numbers.

## Results CSV

`GET /api/v1/events/:id/export.csv?board=overall|pax|class&penaltyColumn=combined|separate`

This is rm's "Export CSV" (`/api/event/export/:id`). Each row is one driver. Every registered driver is included except an "UNKNOWN DRIVER" placeholder that never finished a run.

| Column | Contents |
|---|---|
| FirstName, LastName | As registered |
| MemberNumber | The club member number, when the entry is linked to a member who has one |
| CarNumber | |
| Car | Year, make, model and color, e.g. `2019 Mazda MX-5 (Red)` |
| Class | |
| Best | Best total time; `DNF` if the driver ran but has no clean run; empty with no runs |
| Best Indexed | Best PAX time; empty for FUN drivers and drivers without a time |
| ClassRank, IndexRank, OverallRank | Places; empty when the driver has none |
| Rookie | `yes` for a rookie |
| Run 1 … Run N | Each finished run in run order: `45.123 +2` (raw time and cones), `DNF`, `OFF` or `RERUN` |

With `penaltyColumn=separate`, each run has two columns: **Run N** (the raw time) and **Run N Pen** (cones, `DNF`, `OFF`, `RERUN`, or `RERUN 2` for a rerun with cones called).

`board` sets the row order: `overall` (default) and `pax` list placed drivers by place, then the rest by car number; `class` goes class group by class group (a PAX class groups its classes), each by class place.

### Combined boards (multi-day events)

On day 2 or later of a multi-day event, `board=combined-overall|combined-pax|combined-class` exports the combined results of all the days so far (the **Combined results CSV** links in the exports card). Every driver of this day is listed, and the drivers of earlier days who didn't come back. `penaltyColumn` doesn't apply. On any other event these boards are refused (400).

| Column | Contents |
|---|---|
| FirstName, LastName, CarNumber, Class | From the driver's latest entry |
| Day 1 … Day N | That day's best total time; empty for a day without a time or not entered |
| Combined | The sum of the days' best times (over the days with a time; see Days) |
| Combined Indexed | The combined PAX time: the index applied once to the combined time when it was the same every day, else the sum of each day's PAX time; empty for FUN drivers |
| Days | How many days have a time |
| ClassRank, IndexRank, OverallRank | Combined places; empty when the driver has none (a missing day, or a changed class on the class board) |
| Changed class | `yes` when the driver's class group changed between days |

Placed drivers come first in place order, then the rest by days with a time, then combined time.

**Differences from rm:** a missing value is an empty cell where rm wrote `-` (a cell starting with `-` would be defused as a formula); the file name is `<club>-<date>-<event>-<board>.csv`.

## All runs CSV

`GET /api/v1/events/:id/runs.csv`

Every finished run in run order, for checking the scoring by hand. New in RM 3.

| Column | Contents |
|---|---|
| Run | Event run number |
| DriverRun | The driver's own run number (empty for a rerun) |
| Session | |
| CarNumber, FirstName, LastName, Class | The driver |
| Raw | Raw time |
| Cones | Cones counted |
| Penalty | `DNF`, `OFF`, `RERUN` or empty |
| Total | Raw + cones × cone penalty, as scored; empty for a penalty run |
| PAX | Total × PAX index (rounded down to the millisecond), as scored |
| Split 1 … Split N | Split times, when the timer sent them |
| ConesByStation | Cones per station, e.g. `3:1 5:2` (`?` = station not given) |

## Sharing results online

RM 3 no longer makes an HTML results file (Chris, 2026-12-19). To share an event's results on the web, publish it to live.axti.me (the event page's **Live results online** card) and share its link, or embed it on the club's website: the card and **Print and export** both show the link and an `<iframe>` of the event's embeddable page (`https://<club>.axti.me/embed/e/<event>`). On Print and export, **Publish and get the link** does it in one click for an event not yet published (the club must be connected to live.axti.me in club settings). Results shared that way stay on live.axti.me, where drivers choose how their names show.

## Season standings CSV

`GET /api/v1/seasons/:id/standings.csv?board=class|pax|ladies|rookie&asOf=<eventId>`

One season board (phase-07 P7.3; replaces rm's leaderboard export), from the **CSV** button on the season standings page (`/c/<club>/seasons/<year>/standings`). Public, like the page: names, classes and points only. `board` defaults to `class`; `asOf` gives the standings as they were after that event. Same file rules as above. Points are plain numbers without trailing zeros (`10`, `97.5`, `987.654`). The file is named `<club>-<year>-<board>-standings.csv`.

| Column | Contents |
|---|---|
| Class | Class group (class board only) |
| Rank | Place in the class group or on the PAX board |
| Prior rank | Place after the previous counting event; empty for a driver new this event |
| Driver | Name at the driver's latest event on the board |
| Events | Counting events attended |
| Qualified | `yes` or `no` (fewer events than the season's events to qualify) |
| Total with drops | Points from the best N events (the season's maximum); this is what ranks |
| Total | Points from every event |
| `<date> <event name>` … | One column per counting event: the points earned there, empty if missed |
| Dropped | The events left out of the total with drops, `; `-separated |


## Event stats CSV

**CSV** on an event's Stats page (Club and Event Admins). One number a row, with three columns: `section`, `stat`, `value`. Sections are `event` (name, date, final), `people` (entries, drivers, checked in, teched, paid, drove, no runs and its split by check-in, first-timers, rookies, ladies, fun, members, non-members), `class entries` and `run group entries` (one row each), `runs` (runs, driver runs, runs per driver, cones, cones per run, runs per cone, DNFs, off course, reruns), `cones by station`, `times` (each TTOD as time and driver, and the course time), `biggest improvements` (driver, first clean run to best, and the gain), `class gap 1st to 2nd` (one row per class group), `flow` (first start and last finish as UTC ISO times, runs per hour, longest gap in seconds, and per heat its runs, runs per hour and minutes), `workers`, `timer` (times with no car, reset starts and finishes, removed starts, hand-timed runs), `weekend so far` (day 2 and later of a multi-day event: days, entries, drivers, runs, cones) and `photos`. The names of no-shows and first-timers are not in the file.

**Print report** on the same page prints the numbers, one sheet for a typical event. Names are left off unless **Include names** is ticked.

## Club stats CSV

**Events CSV** on the club's Stats page, for the range shown (the last 12 months, or a season; comparing seasons gives the first season's events). One row per event: `date`, `event`, `site`, `entries`, `drivers`, `drove`, `no runs`, `first-timers`, `runs`, `cones`, `dnfs`, `runs per hour`, `course time`, `ttod`, `ttod driver`.
