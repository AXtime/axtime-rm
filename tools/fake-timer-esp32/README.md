# Fake timer (ESP32)

An ESP32 board that pretends to be a timing console. Plug it into the computer running RM, and it sends the same bytes a JaCircuits Chrono, JaCircuits Normal or TLink Direct sends, over a real USB serial port. That tests the parts of RM the unit tests can't: the USB port and its driver, `serialport`, opening the port at the right speed, the hardware manager, **Server settings → Timing hardware**, the event's Hardware page and the **Timer test** page (`/timer-test`).

You control it from a web page on the board, over Wi-Fi: timer buttons (Start, Finish, splits, resets, unplug), a console-style display of what it sent, the recorded streams RM's tests use, and the bytes going each way.

> **The bytes are derived, not captured.** The streams come from the timer fixtures in [`server/test/fixtures/hardware`](../../server/test/fixtures/hardware/README.md), which follow the formats rm 2.3.7 read. If RM works with the fake timer, it reads what rm read; a real timer can still differ. Real captures (the timer test page) are the check on that.

> **Never leave it plugged into a timing laptop at a real event.** Anyone who can reach its Wi-Fi can send finishes, and its own network's password (`fake-timer`) is printed here: change it on the page if others are around.

## What you need

- An **ESP32 DevKit V1** (ESP32-WROOM-32 with a CP2102 or CH340 USB-serial chip), the board this is built and tested for. Others work too:
  - any classic ESP32 dev board (choose your board in the Arduino IDE instead),
  - an **ESP32-S3** board on its native USB port (see [Native USB boards](#native-usb-boards-s3-s2)).
- A USB cable that carries data (some only charge).
- If the computer doesn't show a new serial port when you plug the board in, the driver for the chip printed next to the USB socket: CP210x (Silicon Labs) or CH340 (WCH). Recent macOS and Windows have both.

## Put the firmware on the board

### From a browser (no software to install)

1. Get the firmware: the [Fake timer workflow](https://github.com/AXtime/axtime-rm/actions/workflows/fake-timer.yml) on GitHub builds it for every change. Open the latest run, download **fake-timer-esp32-devkit-v1**, and unzip it to get `fake_timer.ino.merged.bin`.
2. In Chrome or Edge on a computer, open Espressif's web flasher, [espressif.github.io/esptool-js](https://espressif.github.io/esptool-js/).
3. Plug in the board, press **Connect**, and pick its port.
4. Set **Flash Address** to `0x0`, choose the `.bin` file, and press **Program**. If it can't connect, hold the board's **BOOT** button while it says "Connecting…".
5. Press the board's **EN** (reset) button when it's done.

### With the Arduino IDE

1. Install the [Arduino IDE](https://www.arduino.cc/en/software) 2.
2. **Settings → Additional boards manager URLs:** add `https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json`.
3. **Boards Manager:** install **esp32 by Espressif Systems**, version 3.3 or later (CI builds with 3.3.13).
4. Open `tools/fake-timer-esp32/fake_timer/fake_timer.ino`.
5. **Tools → Board:** *DOIT ESP32 DEVKIT V1*. **Tools → Port:** the board's port.
6. Press **Upload**. Hold **BOOT** if it stops at "Connecting…".

No libraries are needed beyond the ESP32 core.

### With arduino-cli

```sh
arduino-cli core install esp32:esp32 --additional-urls https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json
arduino-cli compile --fqbn esp32:esp32:esp32doit-devkit-v1 tools/fake-timer-esp32/fake_timer
arduino-cli upload --fqbn esp32:esp32:esp32doit-devkit-v1 -p /dev/cu.usbserial-0001 tools/fake-timer-esp32/fake_timer
```

## Open its page

The first time, the board makes its own Wi-Fi network:

- **Network:** `AXtime-fake-timer-XXXX` (the last characters come from the board)
- **Password:** `fake-timer`
- **Page:** [http://192.168.4.1](http://192.168.4.1)

To reach it from your usual network too, fill in **Wi-Fi** at the bottom of the page and press **Save and restart**. The board then joins that network as well, and the page is also at [http://fake-timer.local](http://fake-timer.local) (or the address your router gave it). Its own network stays on either way, so http://192.168.4.1 always works. If it can't join within 30 seconds, it stops trying, and its page says why (network not found, password refused, security it can't use, or no address from the router). You can also change its own network's password there.

**Forget the saved network** (and put its own network's password back to `fake-timer`): press and hold **BOOT** for 2 seconds just after the board starts, within its first 4 seconds; its light blinks. Don't hold BOOT while pressing **EN**, which starts the ESP32's flasher instead.

If it won't join your network:
- The ESP32 only uses **2.4 GHz** Wi-Fi. A network that is 5 GHz only isn't found; one name for both bands works if 2.4 GHz is on.
- **WPA3-only** networks may refuse it; WPA2, or WPA2/WPA3 mixed, works. Enterprise (802.1X) and guest networks with a sign-in page don't.
- Names and passwords are case-sensitive.

The page needs nothing from the internet.

## Use it with RM

1. Plug the board into the computer running RM.
2. In RM, open **Server settings → Timing hardware** (or the event's **Hardware** page), and choose:
   - **Port:** the board (`/dev/cu.usbserial-…` or `/dev/cu.wchusbserial-…` on a Mac, `/dev/ttyUSB0` on Linux or a Pi, `COM3` or similar on Windows),
   - **Timer:** the same type as on the fake timer's page (**Timer settings**),
   - **Speed:** the same as on the fake timer's page (9600 unless you changed it).
3. Press **Start** and **Finish** on the fake timer's page (or the board's **BOOT** button). The Time Keeper sees the car start and finish, and the fake timer's display shows the time RM should get.

To watch the raw bytes without setting up an event, open **Timer test** (`/timer-test`, or `node server/src/cli.js timer-test`), pick the port and watch the frames arrive.

### On the page

- **Display:** what a console would show: the last time, cars on course with their running time, splits, the clock, and the last scoreboard time RM sent back (when RM's scoreboard output is on, see below). It's worked out from the bytes the board sent, the way RM works it out.
- **Timer buttons:** one frame each. Buttons the chosen timer doesn't have are greyed out (TLink has no reset frames; only JaCircuits Chrono sends splits; JaCircuits Normal sends nothing at a start because the console times the car itself and sends the time at the finish).
  - **Make up traffic** sends an endless made-up event day: a car every 15 to 30 seconds, each 40 to 60 seconds, up to three on course, with splits on JaCircuits Chrono. Leave it running to soak-test the port.
  - **Clock wraps in 30 s** sets the console's clock just short of where it rolls over (999999 → 000000 on JaCircuits), to try a car on course across the wrap.
- **Play a recorded stream:** every timer fixture RM's tests use, sent with its original timing, or up to 100 times faster. Pick **Play again** to loop it.
- **Timer settings:** timer type, splits for the traffic, serial speed, and where to send (the USB port, or pins, below). Settings are kept when the board restarts.
- **Bytes on the port:** the last 40 reads each way, as text and hex.

The **BOOT** button: a press is Start when no car is on course and Finish otherwise; holding it for a second starts another car.

### Things to try

| Try | What RM should do |
|---|---|
| Ten runs from the recordings, at 10× | Ten finishes with the times in the fixture |
| A different serial speed on the fake timer than in RM | Garbled frames and the "wrong speed" hint, no made-up times |
| Pull the USB cable out with a car on course, plug it back in | The Hardware page says disconnected, then picks the port up again |
| **Unplug (248)** (JaCircuits) | The timer reported disconnected (byte 248 is what a JaCircuits console sends when its cable is pulled); cars on course are dropped |
| **Clock wraps in 30 s**, then a run across it | The right time across the wrap |
| **Make up traffic** overnight, with the event's splits set like the fake timer's | No warnings, every finish paired with its start |
| RM's **Scoreboard** set to RA6X80 | After each finish the page shows **Scoreboard** with the time RM sent back |
| **Line noise** | A warning, nothing else |

## Good to know

- **The DevKit V1 restarts when a program opens its port** on some computers (its USB chip's control lines are wired to reset). The ESP32 then prints a few lines at 115200 baud before the fake timer starts, which RM may show as one unreadable frame. The Wi-Fi page comes back a few seconds later. To avoid it, send on the pins instead (next point).
- **Pins output:** **Send on → Pins TX 17 / RX 16** sends on GPIO 17 (and reads GPIO 16), for your own 3.3 V USB-serial adapter: board GPIO 17 to the adapter's RX, GPIO 16 to its TX, GND to GND. That is how most clubs connect a real timer (timer → RS-232 → USB adapter), so it tests the adapter's driver too. Never connect real RS-232 levels to the board's pins.
- **Serial speed** is a real line speed on the DevKit V1 and on the pins, so a mismatch with RM looks like a real mismatch.

### Native USB boards (S3, S2)

On an ESP32-S3 (or S2) plugged in by its native USB port, the board is the USB serial device itself, with no USB-serial chip. In the Arduino IDE choose **USB Mode: USB-OTG (TinyUSB)** and **USB CDC On Boot: Enabled**. There's no line speed on such a port: whatever speed RM opens it at works, so you can't test a wrong speed. It also doesn't restart when RM opens the port. CI builds this variant too (**fake-timer-esp32-s3-native-usb**).

## Changing it

| File | What |
|---|---|
| `fake_timer/fake_timer.ino` | The sketch to open in the Arduino IDE (the code is in the `.cpp` files) |
| `fake_timer/app.cpp` | Wi-Fi, the web server and its API, the serial port, the BOOT button |
| `fake_timer/timer_core.cpp` | The frames, the display, playback and traffic: no Arduino code, so it's tested on a computer |
| `page.html` | The web page |
| `fake_timer/scenarios.h`, `fake_timer/page.h` | **Generated**, don't edit |
| `test/host_test.cpp` | Tests of `timer_core` against the fixtures |

After changing a fixture or `page.html`, rebuild the generated files (a test in `npm test` fails until you do):

```sh
node scripts/build-fake-timer.js
```

To build a club's real capture into the board as well, name it: `node scripts/build-fake-timer.js path/to/cap-….axtcap`. Don't commit that unless the capture has become a fixture.

The host tests need a C++ compiler (`c++`, `g++` or `clang++`):

```sh
sh tools/fake-timer-esp32/test/run.sh
```

The [Fake timer workflow](../../.github/workflows/fake-timer.yml) runs them and builds the firmware for the DevKit V1 and an S3 when anything here, the fixtures or the generator changes.

### Web API

The page uses these; `curl` can too. Bodies are form fields (`application/x-www-form-urlencoded`), and every `POST` needs the header `X-Fake-Timer: 1`, so another web site open in your browser can't press the buttons.

| Request | Does |
|---|---|
| `GET /api/state` | Everything the page shows |
| `GET /api/scenarios` | The recorded streams |
| `POST /api/action` `action=start\|finish\|split1\|split2\|resetStart\|resetFinish\|disconnect\|error\|battery\|noise` | Sends one frame (409 if the timer has no such frame) |
| `POST /api/play` `scenario=<index>` `[speed=1..100]` | Plays a stream |
| `POST /api/stop` | Stops playback or traffic |
| `POST /api/traffic` | Starts made-up traffic |
| `POST /api/settings` `[device] [splits] [baud] [output=usb\|pins] [speed] [loop=0\|1]` | Changes and keeps settings |
| `POST /api/clock` `wrapIn=<ms>` | Clock wraps after that long |
| `POST /api/clear` | Clears the byte log and counts |
| `POST /api/wifi` `ssid` `password` `[apPassword]` | Saves Wi-Fi and restarts |

For example: `curl -H 'X-Fake-Timer: 1' -d action=start http://fake-timer.local/api/action`.
