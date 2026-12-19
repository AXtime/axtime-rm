# Event and club stats

RM counts what happened at each event, and across a club's events, from what it already keeps: entries, check-in, tech, runs, cones, timer signals, workers and photos. Nobody has to type anything extra. Club Admins and Event Admins see the stats; the Registrar, the Time Keeper and the other event-day roles don't, because the pages name no-shows, first-timers and the drivers who come most often.

Imported RM 2.x events count too, so a club that brought its history over sees trends from the first day.

## The event stats page

Open an event and press **Stats**: it is a tile on the event page (Administration) and a tab in the race-day bar. The page follows the runs as they come in (within about 5 seconds), so it works as a dashboard during the day, and it says **Final** once results are settled or the day is past.

**People**
- **Entries** and **drivers**. A driver running two cars is two entries and one driver. An entry typed in by hand with the same name as a member's entry at the same event counts as that member.
- **Checked in**, **teched** and **paid** (how many have the tick; RM doesn't keep fees).
- Drivers without runs. During the day they are **No runs yet**. Once the results are final they are **No-shows**, split into checked in (left early, broke down) and never checked in, with the list of names.
- **First-timers**: drivers whose first entry at this club is this event, with the list. A driver is matched across events by their member link, or by first and last name (case and spaces ignored) when the entry has no member. RM can't know about events before its own data begins, so a club whose history starts with RM 3 sees high first-timer counts in its first year.
- Members and non-members, ladies, rookies (the Rookie tick), FUN, classes and run groups by size.

**Runs**
- **Runs** (every finished run, runs timed to an UNKNOWN DRIVER included, since the car took time on course) and runs per driver (reruns left out, as in scoring).
- **Cones**, with cones per run and "a cone every N runs", **DNFs**, **off course** and **reruns**.
- Cones by station, when the Cone Counter uses stations (advanced mode).
- The cone killer, most DNFs and most reruns, as on the results.

**Times**
- The top times (overall, PAX, men's, ladies', FUN), as on the results.
- **Class gaps**: in each class with two or more timed drivers, how far 2nd was from 1st, closest first. A tie for 1st is a 0.000 gap.
- **Biggest improvements**: from a driver's first clean run to their best.
- **Course time**: the median of the clean runs, a fair "how long is this course" that a few slow runs don't skew.

**Flow of the day**
- First start, last finish and **runs per hour**, worked out over the heats' own lengths so lunch between heats doesn't count against the course.
- For each heat, a timeline of the finishes with the **long gaps** shaded (30 seconds or more with nothing on course) and the cars before and after each. A run's start is its finish less its raw time.

**Workers**: assigned against checked in, per heat and station, with empty stations highlighted.

**Timer**: finishes that matched no car, reset starts and finishes, and hand-timed runs, per heat, so a beam problem in one heat stands out. RM doesn't record why a rerun was given, so this is the closest it gets.

**Photos**: event photos approved, car photos and photos waiting for review.

Day 2 and later of a [multi-day event](multi-day-events.md) add **Weekend so far**: drivers counted once across the days, runs and cones added up.

## The club stats page

In the club's menu, **Stats** (after Seasons) looks across events:

- **Last 12 months** (the default), one **Season**, or **Compare seasons** (pick a season and one to set it against). The choice is in the page address, so a link opens the same view.
- Only events with at least one finished run count, so a cancelled or future event doesn't pull the averages down.
- **Attendance**: events, entries, drivers (each counted once), entries per event as a line over the events, first-timers and no-shows.
- **New and returning**: of the first-timers in the range, how many drove at a later event. First-timers from the last 60 days aren't counted yet, since they haven't had the chance. Drivers by how many events they drove (1, 2–3, 4–6, 7 or more).
- **Classes**: entries per class against the same length of time before, growing classes first. Classes are matched by name, so a renamed class shows as one gone and one new.
- **Sites**: per location, events, runs per hour, course time and cones per run, so a slow site or layout stands out.
- **Events**: one row per event (entries, drove, no-shows, first-timers, runs, runs per hour, TTOD); each opens that event's stats.
- **Most events driven**: the top ten drivers.
- **Compare seasons** adds the two seasons' totals side by side with the change, and both seasons' entries per event on one chart by event number.

A note says when the club's results don't reach back 12 months yet.

## Printing and downloading

- **Print report** on the event page makes a printable report, one sheet for a typical event: the People, Runs and Times numbers, classes by size, the flow per heat and the workers. Names are left off unless **Include names** is ticked, since the report is likely to be emailed to a board or region.
- **CSV** on the event page downloads every number on the page, one a row (no lists of no-shows or first-timers). **Events CSV** on the club page downloads the event table for the range shown. The columns are in [Results exports](exports.md).

## Sharing on live.axti.me

**Club settings**, **Event stats on live.axti.me**, has **Share event stats on live.axti.me**. It is off by default. When it is on, each event published to live.axti.me also sends its counts: entries, drivers, first-timers, runs, cones, DNFs, reruns, runs per hour, runs per heat and classes by size. The event's page on live.axti.me shows them in a **By the numbers** card that follows the runs.

Only counts go. Never names (not even of first-timers or no-shows), paid, check-in, tech or contact details. Turning it off takes the card away from the club's published events. The club stats page stays in RM.

## Speed

The stats are worked out when a page opens, from what RM already stores, and never hold up timing. An event page with 300 entries and 1,500 runs takes a few milliseconds on a laptop (about 20 on a Raspberry Pi 4), and the club page keeps each event's numbers until that event changes, so it opens at once the second time.
