# Help us support your timer

AXti.me RM reads the timers clubs use (see [Timing hardware](timing-hardware.md)), but every timer, console setting and USB cable behaves a little differently, and we can't own them all. If your club records what its timer sends and shares it with us, we can check RM against your exact setup, and add timers RM doesn't read yet.

There are two ways to help:

- **A timer test**, before an event or on a club night: about 20 minutes, with someone at the timer and someone walking through the eyes. RM asks for one thing at a time.
- **An event recording**, after an event: RM sends what the timer sent all day, with the run times it accepted. Nothing extra to do on the day.

Either way, you can **download a zip** and email it to us at captures@axti.me, or, when this RM is connected to your club on live.axti.me (**Club settings**, **live.axti.me**), press **Send to AXti.me**, which uploads it there with your club's key. An RM that isn't connected shows **Download and email** instead: it saves the zip and opens an email to captures@axti.me with the details filled in, and you attach the zip.

## What we get, and what we do with it

A recording holds the bytes the timer sent, the steps and notes you typed, and for an event recording, each run's number, times, cones and penalty. It has **no names, car numbers or classes**. Please don't type names in the notes either.

Recordings sent to live.axti.me stay private there: only the AXti.me developers can see them. They're not posted on GitHub or anywhere public. When you send one, you agree that it **may be used, anonymized, as test data** for AXti.me RM. If a recording shows something RM should handle, a developer may turn it into a test in the RM source code, with anything that could identify your club taken out.

When you send, you get a **receipt** (like `CAP-7K3Q-M9XA`). Quote it if you write to us about that recording.

## A timer test

You don't need to set up a club first. On a fresh install, RM opens the timer test only on the computer it runs on. Once it's set up, it needs the timing permission for the live event's club (club admins and Time Keepers have it); with no event live, only the owner can open it.

1. Plug in the timer and start RM. To test on a computer that runs RM for your club without touching its data, start it with `axtime timer-test` instead: it uses a throwaway data folder and opens the page for you.
2. Open **Timer test**: from the link at the bottom of the club's Hardware page, or go to `/timer-test`.
3. Choose **Guided test**, the serial port, your timer console and the interface mode it's set to (in the console's setup menu), and the timer type. If your console isn't listed, pick the closest one and say what it is in the notes.
4. Press **Start recording**. If RM's timing was using that port, it pauses until you stop.
5. Work through the steps. Each one says what to do, for example "Run one car (or walk) through the start eye, then the finish eye". Press **Done** when you've done it, **Skip** if you can't, or **Something else happened** and say what. After a run in the display check, type the time the timer's display shows.
6. If a Race America RA6X80 scoreboard hangs off the timer, tick the box that says so before you start, and do the **Scoreboard** steps too: RM sends a time to the board as each step begins, and you type what the board shows.
7. Use **Record a button** for any console button RM doesn't ask about: its label, whether you held Shift, what it does, and whether anything came through.
8. Press **Stop and save**. RM shows a short report: which steps went as expected, and anything odd it noticed in the bytes.
9. Press **Download the zip**, or tick the box and press **Send to AXti.me** (or **Download and email**, when this RM isn't connected to your club on live.axti.me).

Only do the steps with **no car on the course**. A test isn't for a live event: timing is paused while it records.

**Just watch and record the port** is the other choice on the same page. It shows every byte as it arrives, with no steps, which is handy for a timer RM doesn't read at all. Add notes as you go ("pressed Reset on the console") so we know what each burst of bytes was.

## An event recording

RM keeps a recording of everything the timer sends during an event when **Keep recordings of what the timer sends** is on in the timer settings on the Hardware page. It's on unless someone turned it off. RM keeps only the newest few recordings, so send it within a day or two of the event.

After the event:

1. Open the event, then **Raw times**.
2. Under the list, find **Send this event's timer recording to AXti.me** and press **Show**. It says how many recordings it found from that day, and how many runs and timer times go with them.
3. Press **Download the zip**, or tick the box and press **Send to AXti.me** (or **Download and email**). Add a note if a time looked wrong that day: which run, and what happened.

Club and event admins of that club see the card; volunteers signed in with an event PIN don't, because sending speaks for the club. RM sends only the part of each recording from while the timer fed this event (from 15 minutes before its first time to 15 minutes after its last), so another club's event on the same computer stays out. If the card says there's no recording, the timer didn't send times through RM for this event (times typed in the Time Keeper or the manual timer don't count), or the recordings were turned off or have since been replaced by newer ones.

## If sending doesn't work

Sending needs the internet on the RM computer at that moment. If it can't reach live.axti.me, or live is busy, the page says so: download the zip instead and email it to us, or send it later from the same page. A recording is limited to 5 MB when sent; for a bigger one the page says so, and it has to go as a zip by email.

Sending needs this RM to be connected to the club on live.axti.me, so live knows which club sent each recording, and it speaks for the club, so only the club's admins can send (on a computer with two clubs connected, the timer test always emails, since a recording doesn't say which club made it) (`axtime timer-test`, which runs with no club, always offers Download and email). It is also off when live.axti.me is turned off for that computer (the `AXTIME_LIVE_ENABLED=0` setting). Either way, use **Download and email**.
