# Event-day recordings

On an event's day, AXti.me RM keeps a record of it on the timing computer: how the event stood when the day began, every change made during the day in the order it happened, and how the day ended. If something goes wrong (a time that looks wrong, a driver in the wrong place, a screen that froze), the record can be **replayed** to see exactly what happened and when. An **anonymized copy** can be sent to the AXti.me developers, so they can find and fix the problem.

It's on by default and needs nothing from you on the day.

## What is recorded

- **The start:** a copy of the event, its club, season, classes and run groups, and the club's members, as they were before the day's first change.
- **Every change:** each registration, check-in, queue change, start, finish, cone count, penalty and correction, with the time, and which role made it (for example the Cone Counter or the Time Keeper). The bytes the timer sent are kept too.
- **Notes you add:** if something goes wrong, add a note on the event page (for example "timer missed car 42"), so the moment is easy to find later.
- **The end:** each driver's times and ranks when the day ended (by car number and class, no names).

**Never recorded:** passwords, PINs, keys, sign-in sessions, other clubs' data, or anything from other days' events.

A recording starts with the first change of the event's day and ends at midnight, when the results are settled, or when RM stops. If RM restarts during the day, the rest of the day is a second part.

## Where to find it

On the event page, club admins (people who can manage the club's events) see the **Event-day recording** card:

- **Recording since …** while today is recorded, with a box to **add a note**.
- The event's recordings: today's (while it goes on), and earlier days or parts. Each one can be downloaded in full, downloaded anonymized, or sent to AXti.me.

The **full recording** holds your club's people (names, contact details, notes), just like your database does. Keep it within the club.

## The anonymized copy

**Download anonymized** (and **Send to AXti.me**) gives a copy with:

- every driver, member and worker renamed (`Member 001`, `Driver 001`, `Worker 001`), the same name everywhere in the copy;
- emails, phone numbers, addresses, member numbers, MotorsportReg and other outside ids, entry notes, tech notes, paid status and car descriptions left out;
- your typed notes left out (they might name someone), keeping only when they were made;
- a file uploaded during the day (a CSV import) left out;
- what a public results sheet shows kept: car numbers, classes, cars, colors, run groups and times.

Before it's handed out, RM searches the whole copy for anyone's original name, email, phone number or member number. If it finds one, it refuses to make the copy and says which field it was in, so nothing personal slips out. Please tell us if that happens.

## Send it to AXti.me

Press **Send to AXti.me** beside a recording, tick the box to agree that it may be used as test data, and add your club's name and what happened if you like. RM sends the anonymized copy to live.axti.me with your club's key, where only the AXti.me developers can see it. The button shows only when this RM is connected to your club on live.axti.me (**Club settings**, **live.axti.me**); otherwise **Download and email** saves the anonymized copy and opens an email to captures@axti.me with the details filled in, and you attach the file. You get a **receipt** (like `CAP-7K3Q-M9XA`): quote it if you write to us about that day.

It's only sent when someone presses Send. If the timing computer isn't online, download the anonymized copy and email it instead.

## Turning it off

- **For the club:** Club settings, **Event-day recordings**, untick **Record event days**.
- **For one event:** Event setup, **Event-day recording**, **Off for this event**.

Turning it off removes what was recorded of that event today.

## How many are kept

RM keeps the newest **20 recordings, up to 500 MB**, on each computer, and removes the oldest past that. Change it on **Server settings**, **This computer**, **Event-day recordings**.

Recordings are files in the data folder's `recordings` folder (`event-<id>-<date>.axtrec`). They're not in backups or the USB live backup.

## Replaying a recording (for developers)

```sh
axtime replay event-12-2026-06-14-anonymized.axtrec
```

replays the day on a throwaway copy and says **Same** (this RM gets the same results, input by input), **Differs** (the first change that came out differently, and what it changed for which drivers) or **Can't replay** (a change this RM no longer accepts). `--until 10:14` stops at that time, `--serve` keeps the replayed day running to look around in (it prints the address and a sign-in), `--speed 1` replays at the day's own pace, and `--report out.json` writes the result as JSON. Your own data is never touched. From a source checkout, it's `node server/src/cli.js replay <file>`.
