// SPDX-License-Identifier: AGPL-3.0-only

// AXti.me fake timer: an ESP32 that sends the bytes a timing console sends, over USB serial, so
// RM's real serial path (USB port, serialport, the hardware manager, Server settings and the
// timer test page) can be tried with a device plugged in. It replays the timer fixtures RM's
// tests use, sends frames for buttons you press, or makes up endless event-day traffic.
// Control it from its web page over Wi-Fi, or with the BOOT button. See README.md.
//
// Arduino core for ESP32 3.x. No libraries beyond the core. The code is in this .cpp file rather
// than the sketch's .ino so the Arduino tools don't have to guess its function prototypes.

#include <Arduino.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>

#include "page.h"
#include "scenarios.h"
#include "timer_core.h"

using namespace ft;

// ---- Settings ----

static const uint32_t BAUD_RATES[] = {1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200};
static const char *const DEFAULT_AP_PASSWORD = "fake-timer";  // documented in README.md
static const char *const HOST_NAME = "fake-timer";            // http://fake-timer.local
static const uint8_t BUTTON_PIN = 0;                          // BOOT on most dev boards
// "pins" output: a second UART, for a USB-serial adapter of your own (3.3 V TTL).
static const int8_t PIN_TX = 17;
static const int8_t PIN_RX = 16;

struct Settings {
  Device device = Device::JaChrono;
  uint8_t splits = 0;
  uint32_t baud = 9600;
  uint16_t speed = 1;
  bool loop = false;
  bool pins = false;  // false: the board's USB port; true: PIN_TX/PIN_RX
  String ssid;
  String password;
  String apPassword = DEFAULT_AP_PASSWORD;
};

static Settings settings;
static Preferences prefs;
static WebServer server(80);

static bool validBaud(uint32_t baud) {
  for (uint32_t b : BAUD_RATES)
    if (b == baud) return true;
  return false;
}

static void loadSettings() {
  prefs.begin("faketimer", true);
  settings.device = static_cast<Device>(prefs.getUChar("device", 0) % DEVICE_COUNT);
  settings.splits = prefs.getUChar("splits", 0) % 3;
  settings.baud = prefs.getUInt("baud", 9600);
  if (!validBaud(settings.baud)) settings.baud = 9600;
  settings.speed = constrain(prefs.getUShort("speed", 1), 1, 100);
  settings.loop = prefs.getBool("loop", false);
  settings.pins = prefs.getBool("pins", false);
  settings.ssid = prefs.getString("ssid", "");
  settings.password = prefs.getString("pass", "");
  settings.apPassword = prefs.getString("appass", DEFAULT_AP_PASSWORD);
  if (settings.apPassword.length() < 8) settings.apPassword = DEFAULT_AP_PASSWORD;
  prefs.end();
}

static void saveSettings() {
  prefs.begin("faketimer", false);
  prefs.putUChar("device", static_cast<uint8_t>(settings.device));
  prefs.putUChar("splits", settings.splits);
  prefs.putUInt("baud", settings.baud);
  prefs.putUShort("speed", settings.speed);
  prefs.putBool("loop", settings.loop);
  prefs.putBool("pins", settings.pins);
  prefs.putString("ssid", settings.ssid);
  prefs.putString("pass", settings.password);
  prefs.putString("appass", settings.apPassword);
  prefs.end();
}

// ---- Serial out ----

static HardwareSerial &uart2 = Serial2;

static Stream &port() { return settings.pins ? static_cast<Stream &>(uart2) : Serial; }

static void openPort() {
#if !ARDUINO_USB_CDC_ON_BOOT
  // A native USB port (S2, S3) stays open: ending it would drop the device off the computer.
  Serial.end();
#endif
  uart2.end();
  if (settings.pins) {
    uart2.begin(settings.baud, SERIAL_8N1, PIN_RX, PIN_TX);
  } else {
    // On the board's USB port, the USB-serial chip turns this speed into the line's speed, so a
    // mismatch with RM's setting reads as garbage, like a real timer. On a board with native USB
    // (S2, S3 in TinyUSB mode) the speed is only what RM asked for.
    Serial.begin(settings.baud);
  }
}

// ---- What was sent and received ----

struct LogEntry {
  uint32_t at;
  bool in;
  uint8_t len;
  bool more;
  uint8_t bytes[24];
};
static const uint8_t LOG_SIZE = 40;
static LogEntry logRing[LOG_SIZE];
static uint32_t logCount = 0;  // entries ever written
static uint32_t bytesOut = 0;
static uint32_t bytesIn = 0;

static void logBytes(bool in, const uint8_t *bytes, size_t len) {
  LogEntry &e = logRing[logCount % LOG_SIZE];
  e.at = millis();
  e.in = in;
  e.len = len > sizeof(e.bytes) ? sizeof(e.bytes) : len;
  e.more = len > sizeof(e.bytes);
  memcpy(e.bytes, bytes, e.len);
  logCount++;
}

// ---- Modes ----

enum class Mode : uint8_t { Manual, Playing, Traffic };
static Mode mode = Mode::Manual;
static Manual manual;
static Display display;
static Player player;
static Traffic traffic;
static int16_t scenarioIndex = -1;
static uint32_t replayAt = 0;  // loop: when to play the scenario again (0 = not waiting)
static uint32_t clockOffset = 0;
static uint32_t ledOffAt = 0;
static String lastProblem;

/** The fake console's clock reading, ms, wrapped like the device's. */
static uint32_t deviceClock() {
  return static_cast<uint32_t>((static_cast<uint64_t>(clockOffset) + millis()) %
                               clockModulo(settings.device));
}

/** Where the display's timeline is: playback position, or millis in manual and traffic. */
static uint32_t timelineMs() { return mode == Mode::Playing ? player.position(millis()) : millis(); }

static void ledOn() {
#if defined(RGB_BUILTIN)
  rgbLedWrite(RGB_BUILTIN, 0, 24, 0);
  ledOffAt = millis() + 80;
#elif defined(LED_BUILTIN)
  digitalWrite(LED_BUILTIN, HIGH);
  ledOffAt = millis() + 80;
#endif
}

static void ledService() {
  if (ledOffAt && static_cast<int32_t>(millis() - ledOffAt) >= 0) {
#if defined(RGB_BUILTIN)
    rgbLedWrite(RGB_BUILTIN, 0, 0, 0);
#elif defined(LED_BUILTIN)
    digitalWrite(LED_BUILTIN, LOW);
#endif
    ledOffAt = 0;
  }
}

static void sendBytes(void *, const uint8_t *bytes, size_t len) {
  port().write(bytes, len);
  bytesOut += len;
  logBytes(false, bytes, len);
  display.feed(bytes, len, timelineMs());
  ledOn();
}

static const Sink SINK = {nullptr, sendBytes};

static void enterManual() {
  player.stop();
  replayAt = 0;
  mode = Mode::Manual;
  manual.setDevice(settings.device);
  display.reset(settings.device);
}

static bool doAction(Action a) {
  if (mode == Mode::Playing) {
    lastProblem = "Stop the scenario first";
    return false;
  }
  const char *why = nullptr;
  if (!manual.act(a, deviceClock(), SINK, &why)) {
    lastProblem = why ? why : "not sent";
    return false;
  }
  // A JaCircuits Normal console sends nothing at a start or a reset start: show it anyway.
  if (settings.device == Device::JaNormal && a == Action::Start) display.trackStart(timelineMs());
  if (settings.device == Device::JaNormal && a == Action::ResetStart) display.dropNewest();
  lastProblem = "";
  return true;
}

static void startScenario(int16_t index) {
  enterManual();
  const Scenario &s = SCENARIOS[index];
  scenarioIndex = index;
  display.reset(s.device);
  mode = Mode::Playing;
  player.start(&s, millis(), settings.speed);
}

static void startTraffic() {
  enterManual();
  mode = Mode::Traffic;
  traffic.start(millis(), settings.device == Device::JaChrono ? settings.splits : 0,
                esp_random());
}

// ---- Scoreboard bytes from RM (RA6X80: 0x80, digits last first, pad bytes, CR LF) ----

static uint8_t inLine[24];
static size_t inLen = 0;
static int32_t scoreboardMs = -1;
static uint32_t scoreboardCount = 0;

static void readPort() {
  uint8_t buf[32];
  size_t n = 0;
  while (port().available() && n < sizeof(buf)) buf[n++] = static_cast<uint8_t>(port().read());
  if (n == 0) return;
  bytesIn += n;
  logBytes(true, buf, n);
  for (size_t i = 0; i < n; i++) {
    if (buf[i] != 10) {
      if (inLen < sizeof(inLine)) inLine[inLen++] = buf[i];
      continue;
    }
    if (inLen >= 3 && inLine[0] == 0x80 && inLine[inLen - 1] == 13) {
      int32_t ms = 0;
      bool ok = true;
      for (size_t j = inLen - 2; j >= 1; j--) {
        if (inLine[j] == 30) continue;  // padding
        if (inLine[j] < '0' || inLine[j] > '9') {
          ok = false;
          break;
        }
        ms = ms * 10 + (inLine[j] - '0');
      }
      if (ok) {
        scoreboardMs = ms;
        scoreboardCount++;
      }
    }
    inLen = 0;
  }
}

// ---- Wi-Fi ----

// The board's own network is always on, so its page can always be reached at 192.168.4.1. With a
// network saved, it also joins that one (station); if that fails for 30 s it stops trying, so
// the retries don't keep moving its own network's channel, and the page says why.
static const uint32_t JOIN_TIMEOUT_MS = 30000;
static String apName;
static bool joining = false;
static uint32_t joinStartedAt = 0;
static String joinProblem;  // why the saved network couldn't be joined ("" when it was, or none)
// From the Wi-Fi driver while joining: the last disconnect reason, and whether it got as far as
// the network accepting it (so a failure after that is the router not giving an address).
static volatile uint8_t joinReason = 0;
static volatile bool joinAssociated = false;

/** Words for why a join failed, from the driver's reason code. */
static String joinFailure(uint8_t reason, bool associated) {
  switch (reason) {
    case WIFI_REASON_NO_AP_FOUND:
      return "network not found. The ESP32 only sees 2.4 GHz networks: check the name and that "
             "2.4 GHz is on";
    case WIFI_REASON_AUTH_FAIL:
    case WIFI_REASON_AUTH_EXPIRE:
    case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_HANDSHAKE_TIMEOUT:
      return "the password was refused (names and passwords are case-sensitive)";
    case WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY:
    case WIFI_REASON_NO_AP_FOUND_IN_AUTHMODE_THRESHOLD:
      return "its security isn't one the ESP32 can use (try WPA2, or WPA2/WPA3 mixed)";
    default:
      break;
  }
  if (associated) return "it joined, but the router gave it no address (DHCP)";
  return reason ? "no answer (reason " + String(reason) + ")" : "no answer";
}

static void startJoin() {
  if (settings.ssid.length() == 0) return;
  joinReason = 0;
  joinAssociated = false;
  joinProblem = "";
  // Older routers (WPA/TKIP) too; the core's default refuses anything below WPA2. An open
  // network only when no password is saved, so a look-alike open network can't take its place.
  WiFi.setMinSecurity(settings.password.length() ? WIFI_AUTH_WPA_PSK : WIFI_AUTH_OPEN);
  WiFi.setAutoReconnect(true);
  WiFi.begin(settings.ssid.c_str(), settings.password.c_str());
  joining = true;
  joinStartedAt = millis();
}

static void startWifi() {
  WiFi.persistent(false);
  WiFi.onEvent(
      [](arduino_event_id_t, arduino_event_info_t info) {
        joinReason = info.wifi_sta_disconnected.reason;
      },
      ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.onEvent([](arduino_event_id_t, arduino_event_info_t) { joinAssociated = true; },
               ARDUINO_EVENT_WIFI_STA_CONNECTED);
  // The name for the router's DHCP list has to be set before the station starts.
  WiFi.setHostname(HOST_NAME);
  WiFi.mode(settings.ssid.length() > 0 ? WIFI_AP_STA : WIFI_AP);

  uint8_t mac[6];
  WiFi.macAddress(mac);
  char name[32];
  snprintf(name, sizeof(name), "AXtime-fake-timer-%02X%02X", mac[4], mac[5]);
  apName = name;
  WiFi.softAP(name, settings.apPassword.c_str());

  MDNS.begin(HOST_NAME);
  MDNS.addService("http", "tcp", 80);
  startJoin();
}

static bool joined() { return settings.ssid.length() > 0 && WiFi.status() == WL_CONNECTED; }

static bool wasJoined = false;

static void wifiService() {
  if (wasJoined && !joined()) {
    // Lost the network (router restarted, out of range): auto-reconnect tries again, with the
    // same 30 s limit before it gives up.
    joining = true;
    joinStartedAt = millis();
    joinReason = 0;
    joinAssociated = false;
  }
  wasJoined = joined();
  if (!joining) return;
  if (wasJoined) {
    joining = false;
    joinProblem = "";
    return;
  }
  if (millis() - joinStartedAt >= JOIN_TIMEOUT_MS) {
    joining = false;
    joinProblem = joinFailure(joinReason, joinAssociated);
    WiFi.setAutoReconnect(false);
    WiFi.disconnect(false);  // stop trying; the board's own network stays on
  }
}

/** Forget the saved network (and the board's own network password) if BOOT is held for 2 s
 *  within 4 s of starting. Held at the moment of reset, BOOT starts the ESP32's flasher instead,
 *  so it's pressed just after. */
static void forgetWifiIfAsked() {
  const uint32_t start = millis();
  while (millis() - start < 4000) {
    if (digitalRead(BUTTON_PIN) == LOW) {
      const uint32_t down = millis();
      while (digitalRead(BUTTON_PIN) == LOW && millis() - down < 2000) delay(10);
      if (millis() - down >= 2000) {
        settings.ssid = "";
        settings.password = "";
        settings.apPassword = DEFAULT_AP_PASSWORD;
        saveSettings();
        for (int i = 0; i < 6; i++) {
          ledOn();
          delay(100);
          ledOffAt = millis();
          ledService();
          delay(100);
        }
        while (digitalRead(BUTTON_PIN) == LOW) delay(10);
        return;
      }
    }
    delay(10);
  }
}

// ---- Web API ----

static void jsonString(String &out, const char *s) {
  out += '"';
  for (; *s; s++) {
    const char c = *s;
    if (c == '"' || c == '\\') {
      out += '\\';
      out += c;
    } else if (static_cast<uint8_t>(c) < 32) {
      out += ' ';
    } else {
      out += c;
    }
  }
  out += '"';
}

static void sendJson(const String &body, int status = 200) {
  server.sendHeader("Cache-Control", "no-store");
  server.send(status, "application/json", body);
}

static void sendProblem(const String &message, int status = 400) {
  String body = "{\"error\":";
  jsonString(body, message.c_str());
  body += '}';
  sendJson(body, status);
}

static void handleState() {
  const uint32_t now = millis();
  const uint32_t at = timelineMs();
  String b;
  b.reserve(6000);
  b += "{\"mode\":";
  jsonString(b, mode == Mode::Playing ? "playing" : (mode == Mode::Traffic ? "traffic" : "manual"));
  b += ",\"device\":";
  jsonString(b, deviceId(settings.device));
  b += ",\"displayDevice\":";
  jsonString(b, deviceId(display.device()));
  b += ",\"splits\":" + String(settings.splits);
  b += ",\"baud\":" + String(settings.baud);
  b += ",\"speed\":" + String(settings.speed);
  b += ",\"loop\":" + String(settings.loop ? "true" : "false");
  b += ",\"output\":";
  jsonString(b, settings.pins ? "pins" : "usb");
  b += ",\"clock\":" + String(deviceClock());
  b += ",\"clockModulo\":" + String(clockModulo(settings.device));
  b += ",\"uptime\":" + String(now);
  b += ",\"scenario\":" + String(mode == Mode::Playing || replayAt ? scenarioIndex : -1);
  b += ",\"position\":" + String(mode == Mode::Playing ? at : 0);
  b += ",\"duration\":" + String(mode == Mode::Playing ? player.duration() : 0);
  b += ",\"trafficCars\":" + String(mode == Mode::Traffic ? traffic.cars() : 0);
  b += ",\"problem\":";
  jsonString(b, lastProblem.c_str());

  b += ",\"display\":{\"onCourse\":[";
  for (uint8_t i = 0; i < display.onCourse(); i++) {
    if (i) b += ',';
    b += String(at - display.startedAt(i));
  }
  b += "],\"lastMs\":" + String(display.lastMs());
  b += ",\"split1\":" + String(display.splitMs(0));
  b += ",\"split2\":" + String(display.splitMs(1));
  b += ",\"finishes\":" + String(display.finishes());
  b += ",\"frames\":" + String(display.frames());
  b += ",\"warnings\":" + String(display.warnings());
  b += ",\"unplugged\":" + String(display.disconnected() ? "true" : "false");
  b += ",\"event\":";
  jsonString(b, display.lastEvent());
  b += '}';

  b += ",\"scoreboard\":{\"ms\":" + String(scoreboardMs) + ",\"count\":" + String(scoreboardCount) + '}';
  b += ",\"bytesOut\":" + String(bytesOut) + ",\"bytesIn\":" + String(bytesIn);

  b += ",\"log\":[";
  const uint32_t first = logCount > LOG_SIZE ? logCount - LOG_SIZE : 0;
  for (uint32_t i = first; i < logCount; i++) {
    const LogEntry &e = logRing[i % LOG_SIZE];
    if (i != first) b += ',';
    b += "{\"n\":" + String(i) + ",\"ago\":" + String(now - e.at) + ",\"in\":" +
         String(e.in ? "true" : "false") + ",\"more\":" + String(e.more ? "true" : "false") +
         ",\"hex\":\"";
    for (uint8_t j = 0; j < e.len; j++) {
      char h[3];
      snprintf(h, sizeof(h), "%02x", e.bytes[j]);
      b += h;
    }
    b += "\"}";
  }
  b += ']';

  b += ",\"wifi\":{\"apName\":";
  jsonString(b, apName.c_str());
  b += ",\"apAddress\":";
  jsonString(b, WiFi.softAPIP().toString().c_str());
  b += ",\"saved\":";
  jsonString(b, settings.ssid.c_str());
  b += ",\"joined\":" + String(joined() ? "true" : "false");
  b += ",\"joining\":" + String(joining ? "true" : "false");
  b += ",\"address\":";
  jsonString(b, joined() ? WiFi.localIP().toString().c_str() : "");
  b += ",\"problem\":";
  jsonString(b, joinProblem.c_str());
  b += "}}";
  sendJson(b);
}

static void handleScenarios() {
  String b = "[";
  for (uint8_t i = 0; i < SCENARIO_COUNT; i++) {
    const Scenario &s = SCENARIOS[i];
    if (i) b += ',';
    b += "{\"index\":" + String(i) + ",\"name\":";
    jsonString(b, s.name);
    b += ",\"device\":";
    jsonString(b, deviceId(s.device));
    b += ",\"splits\":" + String(s.splits) + ",\"baud\":" + String(s.baud);
    b += ",\"reads\":" + String(s.count);
    b += ",\"duration\":" + String(s.count ? s.chunks[s.count - 1].t : 0);
    b += ",\"notes\":";
    jsonString(b, s.notes);
    b += '}';
  }
  b += ']';
  sendJson(b);
}

static void ok() { sendJson("{\"ok\":true}"); }

/**
 * Changes need the X-Fake-Timer header, which the page sends. Another web site can't add it
 * without asking first (CORS), and the board never says yes, so a page open in the browser can't
 * press the buttons.
 */
static bool fromPage() {
  if (server.header("X-Fake-Timer") == "1") return true;
  sendProblem("send the X-Fake-Timer: 1 header", 403);
  return false;
}

static void handleAction() {
  if (!fromPage()) return;
  Action a;
  if (!actionFromId(server.arg("action").c_str(), &a)) return sendProblem("unknown action");
  if (!doAction(a)) return sendProblem(lastProblem, 409);
  ok();
}

static void handlePlay() {
  if (!fromPage()) return;
  const long index = server.arg("scenario").toInt();
  if (!server.hasArg("scenario") || index < 0 || index >= SCENARIO_COUNT) {
    return sendProblem("unknown scenario");
  }
  if (server.hasArg("speed")) settings.speed = constrain(server.arg("speed").toInt(), 1, 100);
  startScenario(static_cast<int16_t>(index));
  ok();
}

static void handleStop() {
  if (!fromPage()) return;
  enterManual();
  ok();
}

static void handleTraffic() {
  if (!fromPage()) return;
  startTraffic();
  ok();
}

static void handleSettings() {
  if (!fromPage()) return;
  if (server.hasArg("device")) {
    Device d;
    if (!deviceFromId(server.arg("device").c_str(), &d)) return sendProblem("unknown timer");
    settings.device = d;
  }
  if (server.hasArg("splits")) {
    const long s = server.arg("splits").toInt();
    if (s < 0 || s > 2) return sendProblem("splits must be 0, 1 or 2");
    settings.splits = static_cast<uint8_t>(s);
  }
  bool reopen = false;
  if (server.hasArg("baud")) {
    const uint32_t baud = server.arg("baud").toInt();
    if (!validBaud(baud)) return sendProblem("unsupported speed");
    reopen = reopen || baud != settings.baud;
    settings.baud = baud;
  }
  if (server.hasArg("output")) {
    const String o = server.arg("output");
    if (o != "usb" && o != "pins") return sendProblem("output must be usb or pins");
    reopen = reopen || (o == "pins") != settings.pins;
    settings.pins = o == "pins";
  }
  if (server.hasArg("speed")) settings.speed = constrain(server.arg("speed").toInt(), 1, 100);
  if (server.hasArg("loop")) settings.loop = server.arg("loop") == "1";
  saveSettings();
  if (reopen) openPort();
  if (mode != Mode::Playing) {
    // A new timer type starts with nothing on course.
    if (manual.device() != settings.device) {
      if (mode == Mode::Traffic) startTraffic();
      else enterManual();
    }
  }
  ok();
}

static void handleClock() {
  if (!fromPage()) return;
  // Put the clock just before it wraps, to try RM's wraparound handling with a car on course.
  const uint32_t modulo = clockModulo(settings.device);
  const uint32_t inMs = constrain(server.arg("wrapIn").toInt(), 1000, 600000);
  const uint64_t target = modulo - inMs;
  clockOffset = static_cast<uint32_t>((target + modulo - (millis() % modulo)) % modulo);
  ok();
}

static void handleClearLog() {
  if (!fromPage()) return;
  logCount = 0;
  bytesOut = bytesIn = 0;
  scoreboardMs = -1;
  scoreboardCount = 0;
  display.reset(display.device());
  ok();
}

static void handleWifi() {
  if (!fromPage()) return;
  const String ssid = server.arg("ssid");
  const String pass = server.arg("password");
  const String apPass = server.arg("apPassword");
  if (ssid.length() > 32 || pass.length() > 63) return sendProblem("name or password too long");
  if (apPass.length() > 0 && (apPass.length() < 8 || apPass.length() > 63)) {
    return sendProblem("the board's own network needs a password of 8 to 63 characters");
  }
  settings.ssid = ssid;
  settings.password = pass;
  if (apPass.length() > 0) settings.apPassword = apPass;
  saveSettings();
  sendJson("{\"ok\":true,\"restarting\":true}");
  delay(500);
  ESP.restart();
}

static void startServer() {
  server.on("/", HTTP_GET, [] {
    server.sendHeader("Cache-Control", "no-store");
    server.send_P(200, "text/html; charset=utf-8", PAGE_HTML);
  });
  server.on("/api/state", HTTP_GET, handleState);
  server.on("/api/scenarios", HTTP_GET, handleScenarios);
  server.on("/api/action", HTTP_POST, handleAction);
  server.on("/api/play", HTTP_POST, handlePlay);
  server.on("/api/stop", HTTP_POST, handleStop);
  server.on("/api/traffic", HTTP_POST, handleTraffic);
  server.on("/api/settings", HTTP_POST, handleSettings);
  server.on("/api/clock", HTTP_POST, handleClock);
  server.on("/api/clear", HTTP_POST, handleClearLog);
  server.on("/api/wifi", HTTP_POST, handleWifi);
  server.onNotFound([] { sendProblem("not found", 404); });
  const char *headers[] = {"X-Fake-Timer"};
  server.collectHeaders(headers, 1);
  server.begin();
}

// ---- BOOT button: a press is a start when nothing is on course, otherwise a finish; a long
// press (over 0.8 s) always starts another car. ----

static bool buttonDown = false;
static uint32_t buttonSince = 0;

static void buttonService() {
  const bool down = digitalRead(BUTTON_PIN) == LOW;
  const uint32_t now = millis();
  if (down && !buttonDown) {
    buttonDown = true;
    buttonSince = now;
  } else if (!down && buttonDown) {
    buttonDown = false;
    const uint32_t held = now - buttonSince;
    if (held < 30) return;  // bounce
    if (mode == Mode::Playing) return;
    if (held >= 800 || display.onCourse() == 0) doAction(Action::Start);
    else doAction(Action::Finish);
  }
}

// ---- Arduino ----

void setup() {
  pinMode(BUTTON_PIN, INPUT_PULLUP);
#if defined(LED_BUILTIN) && !defined(RGB_BUILTIN)
  pinMode(LED_BUILTIN, OUTPUT);
#endif
  loadSettings();
  forgetWifiIfAsked();
  // Nothing else is ever printed on the serial port: RM reads every byte as timer data.
  openPort();
  clockOffset = esp_random() % clockModulo(Device::TLink);
  enterManual();
  startWifi();
  startServer();
}

void loop() {
  server.handleClient();
  wifiService();
  readPort();
  buttonService();
  ledService();
  const uint32_t now = millis();

  if (mode == Mode::Playing && !player.poll(now, SINK)) {
    // Back to the buttons, with the chosen timer type and an empty course (the scenario's
    // display ran on its own timeline and maybe another timer type).
    enterManual();
    if (settings.loop) replayAt = now + 3000;
  }
  if (replayAt && static_cast<int32_t>(now - replayAt) >= 0) {
    replayAt = 0;
    startScenario(scenarioIndex);
  }
  if (mode == Mode::Traffic) {
    Action due[4];
    const uint8_t n = traffic.poll(now, due, 4);
    for (uint8_t i = 0; i < n; i++) doAction(due[i]);
  }
  delay(1);
}
