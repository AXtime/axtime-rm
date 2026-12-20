# Event-day backup

A laptop can die in the middle of a heat: a dropped cable, a flat battery, a spilled drink. This guide sets things up so the event carries on within a couple of minutes, with every run that was on screen.

There are three layers. Use the ones that fit your club:

| | What it saves | What it costs | Who it suits |
|---|---|---|---|
| **Daily backups** | Everything up to the start of the day | Nothing: on by itself | Every club, but on its own it loses the day |
| **USB live backup** | Everything, a moment behind the computer | One good USB stick, left plugged in | **Every club** |
| **Backup computer** | Everything, a fraction of a second behind | A second laptop or Pi on the same Wi-Fi | Bigger clubs, or any club that wants the shortest stop |

With the USB live backup, a failure stops the event for as long as it takes to plug the stick into another computer and restore (a few minutes). With a backup computer it stops for as long as it takes to move the timer cable and press **Take over** (about a minute). The USB stick is still worth having with a backup computer: it covers a Wi-Fi failure, and it is the copy you take home.

## Set up the USB live backup
Plug a good USB stick into the timing computer, then on **Server settings → Backups**, under **USB live backup**, choose **Use this drive**. It stays on for every event after that whenever the stick is plugged in. The details (folder names, a drive that isn't listed, removing it safely) are in [Backup and restore](backup-restore.md#usb-live-backup).

A red bar on every race-day screen says when the stick is pulled out, full or behind. Leave it alone until the event ends, then **Stop and remove safely**.

## Set up a backup computer
You need a second computer (any laptop or a Raspberry Pi) on the same Wi-Fi as the timing computer. It doesn't need a timer cable until it takes over.

### Start AXti.me on the spare
The backup computer runs the same AXti.me program as the timing computer. There is no separate backup program, command or setting to start: a new install becomes the backup computer when you choose **Be the backup computer** on its setup page, and from then on, every time AXti.me starts there, it carries on as the backup computer by itself.

So start it the way you would start AXti.me on any computer, but **don't fill in the setup wizard**:

- **Raspberry Pi:** follow the [Raspberry Pi quick start](raspberry-pi.md#quick-start) to the end of step 8 (`sudo ./axtime install-service`), and stop there: step 9's setup wizard is where you choose **Be the backup computer** instead. `axtime status` prints the Pi's address.
- **Laptop:** download it as in the [Quick start](quick-start.md) and install it as a service ([step 5 there](quick-start.md#5-start-it-with-the-computer-optional)), or start it by hand (`./axtime`, or double-click `axtime.exe`).

Install it as a service if you can. Then switching the spare on is all it takes on event morning: AXti.me starts with it, finds the timing computer again and catches up. Started by hand, it only copies while its window stays open, and someone has to remember to start it.

Open the spare's page **by its number address** (`http://192.168…:5181`, printed when it starts), from the spare itself or another device on the Wi-Fi. Not `axtime.local`: until the spare is paired, the timing computer answers that name too, so it may open the timing computer's page instead.

### Pair it
1. **On the spare:** on the setup page, under the setup form, choose **Be the backup computer**. It lists the AXti.me computers on the Wi-Fi and looks again every few seconds; pick the timing computer (or type its address, shown on its event page, if it isn't listed).
2. **On the timing computer:** a club admin, event admin or Time Keeper opens the live event's page (the install owner can also use **Server settings → Backups**) and chooses **Pair a backup computer**. It waits 10 minutes.
3. **Both screens show a six-digit number.** If they are the same, press **They match** on each. If they differ, press **They don't match**: something else answered, so start again.

That's all. The spare copies everything, then every change as it happens. It remembers the pair, so next time you only switch both on (with AXti.me started on each, which a service does by itself). Pair it once, at home or at a test day, not on the morning of an event.

A computer that already has data of its own (an old timing laptop) can be the backup computer too: on its **Backups** page choose **Make this the backup computer…** and type REPLACE. It keeps a backup of its own data first; see [Putting back the data of a replaced computer](#putting-back-the-data-of-a-replaced-computer).

### What you see
- **On the backup computer:** the live event's Time Keeper, read-only, under a **Backup computer** strip that says it is in sync. You can switch it to the Announcer screen. It can't be used to change anything: signing in says "This is the backup computer".
- **On the timing computer:** the **Backup computer** card (on the live event's page and the Backups page), the Server settings Overview tile and a chip on the Time Keeper show the backup's health. If contact is lost, a red **Backup: no contact** bar shows on every race-day screen until it comes back.

### Before each event
- **Both computers on, on the same Wi-Fi**, with the backup computer's strip saying it is in sync. Turn off the Wi-Fi router's "client isolation" ([Event-day network](event-network.md)).
- **Both clocks right, to the second if you can** (within 15 seconds of each other). After a takeover, the backup computer checks the timer's clock against its own to know whether cars that started before the switch can still finish on the timer; computers whose clocks disagree by more give those cars reruns instead. A laptop sets its clock from the internet; set it before you leave, or from a phone's hotspot. A Pi needs it set by hand at a field with no internet ([The clock](raspberry-pi.md#the-clock)).
- **The same AXti.me version on both.** A backup computer on a different version stops copying and says which computer to update. Upgrade at home, not on event morning.
- **Power for both**, and the backup computer's charger in the box.
- **The timer cable can reach the backup computer**, or the backup computer sits where the timing computer is.
- **The printed card** ([If the timing computer dies](timing-computer-dies-card.md)) in the timing box.

## When the timing computer dies
Hold cars at the start first. Then follow the path for what you have.

### With a backup computer: Take over
About 15 seconds after the timing computer goes quiet, the backup computer's strip turns red ("Lost contact with … If it has stopped, take over here") and beeps once.

1. Press **Take over…** on the backup computer.
2. Tick through the checklist: **Hold cars at the start**; **Make sure** the old computer **is off or unplugged** (so two computers never time at once); **Move the timer cable to this computer**. The timer is found by itself when the cable is plugged in, with the old computer's timer type and speed already filled in. With no timer, choose **No timer cable (Manual Timer)**.
3. Confirm with today's **Time Keeper PIN**, or **Sign in** with an account that may run timing.
4. Press **Take over now**. Its Time Keeper opens with every control.

If the old computer still answers but can't time (a frozen screen, a broken timer port), the strip offers "… can't time? Take over anyway", which asks you to type TAKE OVER.

Phones follow by themselves. Pages opened at `axtime.local` (as on PIN cards and QR codes) reach whichever computer is the main one. A page opened by its number moves after 10 seconds without the old computer and says "Switched to the backup computer". Workers stay signed in.

### With a USB stick: carry on on another computer
Take the stick out of the dead computer and plug it into any computer with AXti.me (the spare laptop, a Pi, a club member's laptop):
- **A new install:** the setup page says **Found a USB backup**. Choose **Restore it**, then sign in with an account from the timing computer.
- **A computer already in use:** **Server settings → Backups**, under **USB live backup**, **Restore** next to the stick, then type RESTORE. What was on it is kept as a backup first.
- **From a command line**, with AXti.me stopped: `axtime restore <drive>`.

Then move the timer cable, check the timer on the Time Keeper, and carry on. The stick carries on as this computer's live backup. More in [Backup and restore](backup-restore.md#carry-on-from-the-drive-on-another-computer).

### With neither: the last backup
Restore the newest `.axtbak` from the dead computer's backups (if you can still read its disk) or the one you downloaded after the last event ([Restore](backup-restore.md#restore)). It holds nothing from today, so registration and runs since the morning are gone: this is why the USB stick is worth it.

### After the switch: check the cars on course
Whichever path you took, the computer that carries on gives the timer back the cars that were on course, with the splits they had passed. If the timer console stayed on, a car that started before the switch finishes with its time as usual. If the console was turned off or restarted, its clock no longer fits, so those cars get a rerun rather than a wrong time.

Its Time Keeper opens with **Check these cars against the timer console**: the cars that were on course or next to start. For each one:
- **Enter time**: the console shows a time for it. The car finishes with that time and comes off course, so the next finish goes to the car behind it.
- **Give a rerun**: it was caught in the switch.
- **It's fine**: nothing to do.

A car the timer finishes after the switch drops off the list by itself. Ask the cone counters to call cones again for any car that finished during the switch.

## After the event
- **The old timing computer comes back as the backup computer.** When it starts again, or hears that the other one took over, it says so and follows the new main computer. Anything it saved that the new one never got is kept in a backup first ("Changes the new main computer never received" on the Backups page), so nothing is thrown away.
- **Switching back on purpose:** at a break, the main computer's **Backup computer** card has **Hand over to …**, which switches with nothing lost and no cars to check.
- **Unpair** on either computer when you no longer want the pair. A backup computer that is unpaired keeps its copy as a backup and becomes an empty install again.

## Which USB stick to buy
- **A small USB SSD or a solid, name-brand USB 3 stick** from a shop you trust. Giveaway and very cheap sticks are the ones that fail, and some are smaller than their label says.
- **64 GB or more** if your club takes event photos (a busy event with full-size photos is about 2 GB); 16 GB is plenty for data alone.
- **Format it exFAT**, so any Windows or Mac laptop can read it.
- **Short and sturdy**: it sits in a laptop at a windy, dusty field. A short cable or a stick that doesn't stick out far is less likely to be knocked out.
- **Two of them**, so one can go home after each event with the season on it.

The stick holds members' contact details: keep it as private as the laptop.

## Practise it: a drill
Run this once at a test day or the start of the season, with a few volunteers and a demo or test event, so the first time isn't a real failure. Time each step.

1. Pair the backup computer, plug a USB stick into the timing computer, and run a few cars with the timer.
2. With a car on course, **pull the timing computer's power** (and battery, if it has one).
3. On the backup computer, **Take over**, move the timer cable, and let the car on course finish. Check the **Check these cars** notice, and that phones and the Time Keeper's tablet moved by themselves.
4. Run a few more cars on the new main computer.
5. Take the USB stick (from the old timing computer) to a **third computer** and restore it there, to prove the stick works.
6. Switch the old computer back on and see it come back as the backup computer.

Note how long each step took, and anything that confused people. Tell us what didn't go well ([Asking for help](troubleshooting.md#asking-for-help)).

## Putting back the data of a replaced computer
**Make this the backup computer…** keeps the computer's own data as a backup in its `backups` folder ("Before this computer became a backup computer" on the Backups page). Backups hold neither photos nor the key that opens saved passwords (such as MotorsportReg's), so those are kept in the data folder under the backup's name: the `photos-<backup>` folder and the `secret.key.<backup>` file. To have that computer's own data back:

1. On it, **Unpair** (it keeps its copy of the other computer's data as a backup and becomes empty).
2. Stop AXti.me, then restore the backup: `axtime restore backups/<backup>.axtbak` from the data folder.
3. In the data folder, rename the `photos` folder (if there is one) out of the way, then rename `photos-<backup>` to `photos` and copy `secret.key.<backup>` over `secret.key`.
4. Start AXti.me again.

On a Pi the data folder is `/var/lib/axtime`; see [Getting at the data folder](raspberry-pi.md#getting-at-the-data-folder).
