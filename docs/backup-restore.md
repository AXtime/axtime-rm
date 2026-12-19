# Backup and restore

A backup is one `.axtbak` file with every club's events, results, members and course maps. Photo files are too big for it: the USB live backup copies them (below), and **Check photos** can download an event's photos as a zip.

## Automatic backups
AXti.me makes a backup by itself:
- once a day while it runs,
- before it upgrades the database to a new version (see [Upgrading](upgrading.md)),
- before every restore.

The newest 14 of those are kept in the `backups` folder of the data folder. Backups you make yourself are never deleted.

## Make one and keep it safe
Sign in as the install owner and open **Server settings → Backups** (Server settings is on the club list and at the bottom of the club home; its Overview also has **Make a backup now**). **Make a backup now**, then **Download** it, and copy it to a USB stick or another computer after each event. From a command line: `axtime backup --out <file>`.

Backups hold members' contact details, so only the install owner can make, download or restore them. Keep the files as private as the computer.

## USB live backup
A backup made once a day can't save the runs of the day it fails. (For a second computer that takes over within a minute, see [Event-day backup](event-day-backup.md).) The USB live backup keeps a copy of everything on a USB drive as it happens, a moment behind the computer, so another computer can carry on from the drive.

1. Plug in a good USB stick or a small USB SSD, formatted **exFAT** (any Windows or Mac laptop can then read it). Any name works.
2. On the **Backups** page, under **USB live backup**, check **Folder on the drive** (`AXtime Backup` unless you type another; `Club/Live backup` makes a folder inside another), then choose **Use this drive** next to the drive.
3. Leave it plugged in. AXti.me remembers the drive and folder on this computer and carries on whenever it is plugged in.

**Drive not listed?** Open **Drive not listed? Type a folder's whole path** and type the folder, for example `/media/pi/STICK/AXtime Backup`, `/Volumes/STICK/AXtime Backup` or `E:\AXtime Backup`. The drive must be there already; the last folder is made if it isn't. A folder already holding other files is refused (AXti.me keeps the `photos` and `uploads` folders in it the same as the computer's, which would remove files that aren't its own), and so is one inside AXti.me's own data folder. A folder on the same disk as AXti.me's data works, but the page warns that it won't help if that disk fails.

The folder gets the copy (`axtime-live.db`), the course maps, a `photos` folder (event and car photos, the full-size originals too, one folder per event) and a `README.txt`. Photos take room: a busy event with originals is about 2 GB, so use a drive with space for the season. Photos are copied a little at a time between changes to the data, so they never hold the data back, and they always leave room on the drive for the data: a drive too full for the photos says so with the red bar. **Stop and remove safely** makes sure the data is on the drive; photos still waiting are copied the next time it is plugged in. It holds members' contact details: keep it as safe as the computer.

If the drive is pulled out, fills up, stops working or falls behind, a red bar says so on every race-day screen until it is fixed. Plug it back in and it catches up by itself. Before taking it out, choose **Stop and remove safely** so everything is on it. **Turn off** stops copying and leaves the drive as it is. The event home's **USB backup** line and `axtime doctor` show how it is going.

A drive with another computer's live backup on it is not overwritten until someone chooses **Replace the backup on it**.

On a Raspberry Pi without a desktop, `axtime install-service` sets up the Pi to mount any exFAT or FAT USB drive for AXti.me by itself: one named **AXTIME** at `/media/axtime-backup`, any other at `/run/media/system/<its name>`. On a Linux computer with a desktop, the desktop mounts drives for the person signed in, where the `axtime` service may not be allowed to write, so name the drive **AXTIME** there (or type a folder the service can write to). Run `sudo axtime install-service` again after upgrading from 3.0.0-alpha.7 or earlier to get the new rule.

### Carry on from the drive on another computer
If the computer running the event dies, plug its drive into another computer with AXti.me on it:
- **A new install** (nothing set up yet): the setup page says **Found a USB backup**. Choose **Restore it**, then sign in with an account from the backup. Or choose **Start fresh instead**.
- **A computer already in use**: on the **Backups** page, under **USB live backup**, choose **Restore** next to the drive, then type RESTORE. A backup in a folder someone named is found too, up to three folders down from the top of the drive. What is there now is saved as a "Before a restore" backup first. Each drive says which computer wrote its backup and when, so check it is the one you mean.
- **From a command line**, with AXti.me stopped: `axtime restore <drive>` (or the backup folder, or the `axtime-live.db` in it).

A restore also copies the drive's photos onto the computer, keeping photos already there, so a drive with many photos takes a while longer. The drive is only read: if it was pulled out in the middle of a write, the copy taken off it is rolled back to the last whole change. After a restore from the page or the setup, the drive carries on as this computer's live backup (with a fresh copy). The Time Keeper then lists the cars that were on course or next to start, to check against the timer console (**Enter time**, **Give a rerun** or **It's fine**); see [Event-day backup](event-day-backup.md#after-the-switch-check-the-cars-on-course).

## Restore
On the **Backups** page, choose **Restore** next to a backup, or **Restore from a file…**, then type RESTORE. AXti.me:
1. checks the file (and refuses one from a newer version of AXti.me),
2. saves what is there now as a "Before a restore" backup, so you can undo,
3. puts the backup's data in place, upgrading it if it came from an older version,
4. reloads every open screen.

Users and passwords come from the backup too, so sign in again with an account that was in it.

From a command line (stop AXti.me first): `axtime restore <file>`.

## Moving to another computer
Make a backup on the old computer, start AXti.me on the new one, finish its setup wizard with any club name and password, then restore the backup there. Backups move between Windows, Mac and Pi.
