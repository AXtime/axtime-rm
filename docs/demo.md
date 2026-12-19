# The demo club

The demo club is a made-up autocross club that sits beside your own club. Use it to look around before your first event, to train volunteers on their screens, or for screenshots. Nothing you do in it touches your own clubs, and it can be removed in one click.

## What's in it
- **Demo Autocross Club** at `/c/demo`: about 150 members with cars, member numbers and dedicated numbers. Every name is invented and every email address is at `example.com`.
- **A season** with the SCCA classes plus FUN, points tables, eight events (the best six count, four to qualify), and **seven finished points events**, two weeks apart, with about 100 drivers each (a few registered and never came), four runs each through the day (each site at its own pace, with the odd hold), cones, DNFs and the odd off course. The sixth is the **Summer Championship Weekend**, a [multi-day event](multi-day-events.md) over two days with combined results: most drivers race both days, a few go home after day 1 and a few come only for day 2, and the weekend counts as one points event from the combined results. The season standings have drops, rank moves, and Ladies and Rookies boards.
- **Last season**, a year before: six shorter events (three runs each) with the same members but no rookies and few EVX drivers, so the [club stats](features.md#club-stats) have a season to compare with and show first-timers who came back, a class that grew and sites that run at different paces.
- **Today's event**, part way through the first heat: most drivers checked in and teched (a few walk-ups still to come), the first heat on its third run with six cars queued, the second heat out working the course stations, and a PIN for every event-day role. It goes live if no other event is live. While it is live, only the install owner can change the timing hardware settings, because the demo logins are public.
- **Photos**, turned on in the club's settings, with made-up sample pictures (drawn by a program, with no real people, cars or number plates): a saved photo for most members' cars, which their entries at today's event start with, so the Registration, Check-in and Tech screens show the car; and approved [event photos](photos.md) at every event, some tagged with the car numbers they show. You can upload, approve and remove photos in the demo as in your own club. The photo files are deleted with the demo club.
- **A login for every role.** They only reach the demo club.

| User name | Role |
|---|---|
| `demo-admin` | Club Admin |
| `demo-eventadmin` | Event Admin |
| `demo-timekeeper` | Time Keeper |
| `demo-registrar` | Registrar |
| `demo-queuer` | Car Queuer |
| `demo-cones` | Cone Counter |
| `demo-tech` | Tech Inspector |
| `demo-checkin` | Worker Check-in |

The password for all of them is `demo`. Today's event PINs: Time Keeper `111111`, Registrar `222222`, Car Queuer `333333`, Cone Counter `444444`, Tech Inspector `555555`, Worker Check-in `666666` (they work for a week after the demo is added). A private browser window lets you sign in as a demo volunteer while staying signed in as yourself in the normal one.

## Adding it
After the setup wizard, the install owner can:
- choose **Try the demo club** on the last setup screen, or **Demo club** in the club menu or on the club chooser, then **Add the demo club**; or
- run `axtime demo` (from a source checkout: `npm run demo`). From the command line, stop AXti.me first or restart it afterwards.

It takes a few seconds on a laptop and up to a minute on a Raspberry Pi. The demo club gets the short name `demo`; if one of your clubs already uses it, the demo is not added.

## The demo timer
The demo timer runs today's event by itself, so every screen and phone has something to show. It does what volunteers would: keeps five cars waiting in the queue, starts a car every 12 seconds, finishes it after its run, and has the cone counter add cones a few seconds later. When a heat has had its runs, the next heat goes out; when the last heat is done it stops. Everything goes through the same timing as real events, so you can work the Time Keeper, Car Queuer or Cone Counter screens while it runs, and watch the live results, announcer, on-course and timer displays update.

Start it from the Demo club page or today's event page (owner, demo admins and the demo Time Keeper). **Speed** runs it 2× or 5× faster. It stops when AXti.me stops, and it never drives any other club's event.

## Refreshing it
After people have tried things in the demo (registered drivers, edited runs, changed settings), the install owner can put it back as new: **Refresh the demo data** on the Demo club page, or `axtime demo refresh`. This removes the demo club, as below, and adds it again straight away with today's dates, so today's event is today again and the PINs work for another week. The demo timer stops, and anyone using a demo login or PIN is signed out. Your own clubs are not touched. It takes as long as adding it.

## Removing it
**Remove the demo club** on the Demo club page (install owner only), or `axtime demo remove`. This deletes the demo club with its members, events, results, photos, logins and history, and signs out anyone using a demo login or PIN. Your own clubs are not touched. You can add the demo again any time; it comes back the same, with today's date.
