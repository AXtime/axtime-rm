// SPDX-License-Identifier: AGPL-3.0-only

// The fake timer's logic, with no Arduino code, so the host test (test/host_test.cpp) can build
// it with g++ on any computer. The byte formats are the ones RM 3 reads
// (server/test/fixtures/hardware/README.md and scripts/derive-hardware-fixtures.js):
//   JaCircuits: a flag byte, 6 ASCII digits, CR LF. Byte 248 alone = timer unplugged.
//     Chrono: A start, B finish, C/D split 1/2, S reset start, 128 time (digits reversed).
//     Normal: only 128 time frames (the console timed the car); 000000 = reset finish.
//   TLink: 10 ASCII characters and CR: A/B + 9-digit stamp, <sensor>E<code>0000000 error,
//     ZB + 8 battery digits.
// Clock stamps count milliseconds and wrap at 10^6 (JaCircuits) or 10^9 (TLink).

#pragma once

#include <stddef.h>
#include <stdint.h>

namespace ft {

enum class Device : uint8_t { JaChrono = 0, JaNormal = 1, TLink = 2 };
constexpr uint8_t DEVICE_COUNT = 3;

/** The device id RM uses (`jacircuits-chrono`, ...). */
const char *deviceId(Device d);
/** Words for the web page. */
const char *deviceName(Device d);
/** Where the device's clock wraps: 10^6 or 10^9. */
uint32_t clockModulo(Device d);
/** Device from its RM id, or false. */
bool deviceFromId(const char *id, Device *out);

constexpr uint8_t JA_DISCONNECTED = 248;
constexpr uint8_t JA_TIME_FLAG = 128;

/** One frame's bytes. The longest is 11 (TLink); noise can be up to 16. */
struct Frame {
  uint8_t bytes[16];
  uint8_t len;
};

/** JaCircuits frame: flag, the stamp on 6 digits, CR LF. */
Frame jaFrame(uint8_t flag, uint32_t stamp);
/** JaCircuits time frame: 128, ms on 6 digits reversed, CR LF. ms must be under 1,000,000. */
Frame jaTimeFrame(uint32_t ms);
/** TLink frame: a flag letter, the stamp on 9 digits, CR. */
Frame tlinkStampFrame(char flag, uint32_t stamp);
/** TLink frame from 10 characters, then CR. */
Frame tlinkTextFrame(const char *text10);

/** What a person (or the traffic generator) does at the timer. */
enum class Action : uint8_t {
  Start,
  Finish,
  Split1,
  Split2,
  ResetStart,
  ResetFinish,
  Disconnect,
  Error,
  Battery,
  Noise,
};
constexpr uint8_t ACTION_COUNT = 10;
const char *actionId(Action a);
bool actionFromId(const char *id, Action *out);

/** Where frames go. `emit` gets each frame in order. */
struct Sink {
  void *ctx;
  void (*emit)(void *ctx, const uint8_t *bytes, size_t len);
};

/**
 * The console in manual mode: turns actions into the frames the device would send. Chrono and
 * TLink only send clock stamps (RM pairs starts with finishes); a JaCircuits Normal console times
 * each car itself, so it keeps its own list of cars on course.
 */
class Manual {
 public:
  void setDevice(Device d);
  Device device() const { return device_; }
  /**
   * Sends what `a` makes the device send at clock reading `clockMs` (already wrapped).
   * Returns false, with a reason in `why`, when this device has no such message.
   */
  bool act(Action a, uint32_t clockMs, const Sink &out, const char **why);

 private:
  Device device_ = Device::JaChrono;
  // JaCircuits Normal only: start clock readings of cars on course, oldest first.
  uint32_t normalStarts_[8] = {};
  uint8_t normalCount_ = 0;
  uint32_t noiseSeed_ = 0x2545F491u;
};

/**
 * What a timer console's display would show, read back from the bytes sent, so the web page
 * shows what RM should see. Times come from the stamps in the frames, like RM computes them.
 */
class Display {
 public:
  static constexpr uint8_t MAX_ON_COURSE = 8;

  void reset(Device d);
  Device device() const { return device_; }
  /** Feeds bytes sent at device time `nowMs` (ms on the playback or manual timeline). */
  void feed(const uint8_t *bytes, size_t len, uint32_t nowMs);
  /** A start the device didn't send (JaCircuits Normal times cars itself). */
  void trackStart(uint32_t nowMs) { pushStart(0, nowMs); }
  /** A reset start the device didn't send (JaCircuits Normal). */
  void dropNewest() {
    if (count_ > 0) count_--;
  }

  uint8_t onCourse() const { return count_; }
  /** When (device timeline ms) the i-th car on course started, oldest first. */
  uint32_t startedAt(uint8_t i) const { return startedAt_[i]; }
  /** Last finished time in ms, or -1 when none (or it was reset). */
  int32_t lastMs() const { return lastMs_; }
  /** Last split time, from the oldest car on course's start (a guide only), or -1. */
  int32_t splitMs(uint8_t index) const { return index < 2 ? split_[index] : -1; }
  uint32_t finishes() const { return finishes_; }
  uint32_t frames() const { return frames_; }
  uint32_t warnings() const { return warnings_; }
  /** Short words about the last frame, for the page (`start`, `finish 45.123`, ...). */
  const char *lastEvent() const { return lastEvent_; }
  bool disconnected() const { return disconnected_; }

 private:
  void frame(const uint8_t *f, size_t len, uint32_t nowMs);
  void pushStart(uint32_t stamp, uint32_t nowMs);
  void finish(uint32_t stamp);
  static bool digits(const uint8_t *p, size_t n, uint32_t *out);

  Device device_ = Device::JaChrono;
  uint8_t line_[24] = {};
  size_t lineLen_ = 0;
  uint32_t stamps_[MAX_ON_COURSE] = {};
  uint32_t startedAt_[MAX_ON_COURSE] = {};
  uint8_t count_ = 0;
  // The last finished car's start, so a reset finish can put it back on course.
  uint32_t lastStartStamp_ = 0;
  uint32_t lastStartedAt_ = 0;
  bool canUndoFinish_ = false;
  int32_t lastMs_ = -1;
  int32_t split_[2] = {-1, -1};
  uint32_t finishes_ = 0;
  uint32_t frames_ = 0;
  uint32_t warnings_ = 0;
  bool disconnected_ = false;
  char lastEvent_[32] = "";
};

/** One serial read of a recorded stream: when, and which bytes of the scenario's blob. */
struct Chunk {
  uint32_t t;
  uint32_t off;
  uint16_t len;
};

/** A recorded byte stream (one `.axtcap` file), built into the firmware by the generator. */
struct Scenario {
  const char *name;
  const char *notes;
  Device device;
  uint8_t splits;
  uint32_t baud;
  const Chunk *chunks;
  uint16_t count;
  const uint8_t *blob;
};

/** Plays a scenario in real time (or faster), each chunk at its `t`. */
class Player {
 public:
  /** Starts at `nowMs` (millis), `speed` times real time (1 to 100). */
  void start(const Scenario *s, uint32_t nowMs, uint16_t speed);
  void stop() { scenario_ = nullptr; }
  bool playing() const { return scenario_ != nullptr; }
  const Scenario *scenario() const { return scenario_; }
  /** Sends every chunk that is due. Returns true while there is more to play. */
  bool poll(uint32_t nowMs, const Sink &out);
  /** Where playback is on the scenario's timeline, in ms. */
  uint32_t position(uint32_t nowMs) const;
  uint32_t duration() const;
  uint16_t next() const { return next_; }

 private:
  const Scenario *scenario_ = nullptr;
  uint32_t startedAt_ = 0;
  uint16_t speed_ = 1;
  uint16_t next_ = 0;
};

/**
 * Endless made-up event-day traffic: a car starts every `gapMs`, each takes a random 40–60 s,
 * up to `maxOnCourse` at once, with splits on JaCircuits Chrono. For long soak tests of the port.
 */
class Traffic {
 public:
  void start(uint32_t clockMs, uint8_t splits, uint32_t seed);
  /** The actions due by `clockMs` (monotonic, unwrapped), at most `max`, in order. */
  uint8_t poll(uint32_t clockMs, Action *actions, uint8_t max);
  uint32_t cars() const { return cars_; }

 private:
  uint32_t rand();
  struct Car {
    uint32_t split1, split2, finish;
    bool s1, s2;
  };
  Car cars_on_[4] = {};
  uint8_t onCourse_ = 0;
  uint32_t nextStart_ = 0;
  uint32_t cars_ = 0;
  uint8_t splits_ = 0;
  uint32_t seed_ = 1;
};

}  // namespace ft
