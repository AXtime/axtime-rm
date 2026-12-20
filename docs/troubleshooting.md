# Troubleshooting

## Start with `axtime doctor`
```bash
axtime doctor            # an installed service's data: sudo axtime doctor on Linux, --service on Windows
```
It prints a report to paste when asking for help: version, data folder, database, whether the port is free, the addresses phones should use, serial ports and, on Linux, the `dialout` group. It changes nothing.

## Common problems
| Problem | What to do |
|---|---|
| "Port 5181 is in use" | AXti.me is already running (maybe as a service: open the address it shows), or another program uses the port. Set another `"port"` in `axtime.config.json`. |
| Phones can't open the page | Same Wi-Fi as the computer? Router "client isolation" off? On Windows, allow AXti.me through the firewall for private networks (`install-service` adds the rule itself). Try the `192.168…` address rather than `axtime.local`. |
| `axtime.local` doesn't open on a phone | Some Android phones don't support it. Use the QR code or the number. |
| Forgot the password | On the AXti.me computer: `axtime reset-password <username>` (add `--club <short name>` if two clubs have that user). It prints a temporary password. |
| Serial port "permission denied" | See [Timing hardware](timing-hardware.md#raspberry-pi-and-linux-permission). |
| "The database is at schema version N, but this version only knows up to M" | It was opened by a newer AXti.me. Use that version, or restore a backup made by this one. |
| The Mac or Windows won't open the program | See [Quick start, step 2](quick-start.md#2-start-it). |
| A red bar says the USB backup stopped, is full or behind | Plug the stick back in (it catches up by itself), or free space on it. **Turn off** on the Backups page hides the bar if you mean to run without it. See [USB live backup](backup-restore.md#usb-live-backup). |
| **Be the backup computer** doesn't list the timing computer | Both on the same Wi-Fi? Router "client isolation" off? Is AXti.me running on the timing computer? Type the timing computer's address (shown on its event page) instead. In 3.0.0-alpha.8 and earlier, a spare with more than one network (a Pi with Ethernet and Wi-Fi) or a network with no gateway only looked on one of them: typing the address works there too. The spare must be a new install; one with data of its own uses **Make this the backup computer…** on its Backups page. |
| The pairing numbers don't match | Press **They don't match** on both and start again. Something else answered: check you picked the right computer. |
| **Backup: no contact** on the timing computer | The backup computer is off, asleep, on another network or can't be reached. Wake it (turn off sleep on battery), check the Wi-Fi, and the bar goes once it is heard from. `axtime doctor` on either says whether its partner answers. |
| The backup computer says to update one of the computers | The two run different versions of AXti.me. Update the older one to the same version ([Upgrading](upgrading.md)). |
| Signing in on the backup computer says "This is the backup computer" | That is on purpose: it changes nothing while it follows the main computer. Use the main computer, or **Take over** if the main computer has stopped ([Event-day backup](event-day-backup.md#when-the-timing-computer-dies)). |
| After a takeover or a USB restore, the cars on course got a rerun | The timer console was turned off or restarted (its clock started again), or the two computers' clocks were more than 15 seconds apart. If the console shows a time for a car, enter it on the run. Set both clocks before the event. |

## Logs
`logs/axtime.log` in the data folder (the last few files are kept). Set `"logLevel": "debug"` in `axtime.config.json` for more detail, and back to `"info"` after.

## Asking for help
Open an issue at https://github.com/AXtime/axtime-rm/issues with the `axtime doctor` report and what you did. Don't attach backups or logs with members' details.
