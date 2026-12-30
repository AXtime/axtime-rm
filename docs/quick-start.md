# Quick start

AXti.me RM is one program. It runs on a Windows or Mac laptop or a Raspberry Pi at the event, and phones open it over the event Wi-Fi. It never needs the internet.

## 1. Download
From the [Releases page](https://github.com/AXtime/axtime-rm/releases), download the file for your computer:

| Computer | File |
|---|---|
| Windows 10 or 11 (64-bit) | `axtime-<version>-win-x64.zip` |
| Mac with Apple silicon (M1 and later) | `axtime-<version>-darwin-arm64.zip` |
| Mac with an Intel processor | `axtime-<version>-darwin-x64.zip` |
| Raspberry Pi 4 or 5 (64-bit Raspberry Pi OS) | `axtime-<version>-linux-arm64.tar.gz` |
| Linux PC | `axtime-<version>-linux-x64.tar.gz` |

To check the download, compare its SHA-256 with the line in `SHA256SUMS` on the same page (`certutil -hashfile <file> SHA256` on Windows, `shasum -a 256 <file>` on a Mac, `sha256sum <file>` on Linux).

Unzip it into a folder of its own, not Downloads, so RM isn't lost when Downloads gets cleaned out:

- **Windows:** right-click the zip, choose **Extract All**, and change the folder it offers to `C:\AXtime`.
- **Mac:** double-click the zip (Safari may have unzipped it already), then move the folder in **Terminal**:
  ```bash
  mkdir -p ~/axtime
  mv ~/Downloads/axtime-<version>-darwin-arm64 ~/axtime/
  ```
  On an Intel Mac the name ends in `darwin-x64`.
- **Raspberry Pi and Linux:** the commands in step 2 do it.

You get a folder named after the version. It holds `axtime` (`axtime.exe` on Windows), the license and `START-HERE.txt`. Your club's data is kept [somewhere else](#where-things-are), so a new version goes beside the old one.

## 2. Start it

**Windows:** in `C:\AXtime`, open the `axtime-<version>-win-x64` folder and double-click `axtime.exe`. Windows may say it "protected your PC": choose **More info**, then **Run anyway** (the program is not code-signed yet). When Windows Firewall asks, allow **private networks** so phones can connect.

**Mac:** in Terminal, `cd ~/axtime/axtime-<version>-darwin-arm64` and run `./axtime`. If macOS says it can't check the developer, open **System Settings → Privacy & Security** and choose **Open Anyway**, or run `xattr -d com.apple.quarantine axtime` once. This is needed only the first time: the Mac build is not signed with a paid Apple Developer ID, only ad hoc. Building from source ([CONTRIBUTING.md](../CONTRIBUTING.md)) avoids the prompt, since macOS only checks downloaded files.

**Raspberry Pi:** follow the [Raspberry Pi quick start](raspberry-pi.md#quick-start), every command from making a folder to starting at boot.

**Linux PC:**
```bash
mkdir -p ~/axtime
tar -xzf ~/Downloads/axtime-<version>-linux-x64.tar.gz -C ~/axtime
cd ~/axtime/axtime-<version>-linux-x64
./axtime
```

It prints the addresses it answers on, for example:
```
Open AXti.me RM at:
  http://localhost:5181
  http://192.168.8.20:5181
  http://axtime.local:5181 (on phones and computers that support it)
```

## 3. Set it up
Open `http://localhost:5181` on the same computer. The first time, a setup wizard asks for your club's name and the owner's username and password. Write the password down: `axtime reset-password <username>` is the only way back in without it.

Going to start it with the computer ([step 5](#5-start-it-with-the-computer-optional))? On a Pi, Linux or Windows, do step 5 first and the setup after it: the service keeps its data in its own folder, so a setup done before would not be in it.

To look around before your first event, choose **Try the demo club** on the last setup screen: a made-up club with a season of results and a live event you can run with the demo timer. It sits beside your club and is removed in one click. See [the demo club](demo.md).

## 4. Phones
Phones join the same Wi-Fi as the laptop or Pi (see [Event-day network](event-network.md)), then open the address with the `192.168…` number, or scan the QR code on the event's page. Most iPhones, Macs and Windows laptops also open `http://axtime.local:5181`.

## 5. Start it with the computer (optional)
So nobody has to start AXti.me at the event:

| Computer | Command |
|---|---|
| Raspberry Pi / Linux | `sudo ./axtime install-service` |
| Mac | `./axtime install-service` (starts when you sign in) |
| Windows | `axtime.exe install-service` in a Command Prompt opened with **Run as administrator** |

It copies the program to a fixed place and starts it now, at every start and after a crash. `axtime status` shows whether it is running and where to open it, and `axtime stop`, `axtime start` and `axtime restart` control it (with `sudo` on a Pi or Linux, from an administrator Command Prompt on Windows). `uninstall-service` undoes it and leaves your data alone. As a service, the data lives in `/var/lib/axtime` (Pi, Linux) or `C:\ProgramData\AXtime` (Windows); on a Mac in `~/Library/Application Support/AXtime`.

> [!WARNING]
> **On a Pi, Linux or Windows, install the service before you do the setup in step 3.** The service keeps its data in another folder than AXti.me started by hand (`~/.local/share/axtime` on a Pi or Linux, `%LOCALAPPDATA%\AXtime` on Windows), so a club set up before installing the service won't be in it: the service starts with the setup wizard again. Nothing is lost. On a Pi, [move it into the service](raspberry-pi.md#moving-data-from-a-hand-started-copy-into-the-service) with `axtime backup` and `axtime restore`. A Mac uses the same folder either way.

## Where things are
| | |
|---|---|
| Data (database, settings, course maps, logs, backups) | Windows `%LOCALAPPDATA%\AXtime`, Mac `~/Library/Application Support/AXtime`, Linux `~/.local/share/axtime` (or the service folders above). `--data-dir <folder>` picks another. |
| Settings file | `axtime.config.json` in the data folder: `port`, `host`, `logLevel`, `mdnsName`, and `liveUrl` (the live results server, `https://live.axti.me` unless set; also `AXTIME_LIVE_URL`), `liveEnabled` (`false` hides every live.axti.me prompt and card and sends nothing, for a computer that should stay fully offline; also `AXTIME_LIVE_ENABLED=0`), `msrEnabled` (MotorsportReg import, off until it is checked against MSR's current API; also `AXTIME_MSR_ENABLED=1`), `rateLimit` (API requests a minute from one phone or computer that isn't logged in, 300 unless set; raise it if many phones reach RM through one router that shares a single address, `0` turns every limit off; also `AXTIME_RATE_LIMIT`), `sessionRateLimit` (API requests a minute for one logged-in volunteer, 600 unless set; also `AXTIME_SESSION_RATE_LIMIT`), and `socketsPerAddress` (live connections open at once from one address, 20 unless set, roughly one per browser tab; raise it with `rateLimit` for a shared router; also `AXTIME_SOCKETS_PER_ADDRESS`). For a demo or test server, `dailyBackups` (also `AXTIME_DAILY_BACKUPS=0` or `1`) overrides the **Daily backup** switch on the Backups page |
| Health check | `axtime doctor` ([Troubleshooting](troubleshooting.md)) |
| Backups | [Backup and restore](backup-restore.md) |
| A new release | [Upgrading](upgrading.md) |
| Coming from RM 2.x | [Moving from RM 2.x](moving-from-rm2.md) |
| Timers | [Timing hardware](timing-hardware.md) |
| Raspberry Pi | [Raspberry Pi guide](raspberry-pi.md) |
