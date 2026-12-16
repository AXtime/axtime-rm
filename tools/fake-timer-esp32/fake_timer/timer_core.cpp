// SPDX-License-Identifier: AGPL-3.0-only

#include "timer_core.h"

#include <string.h>

namespace ft {

namespace {

constexpr uint8_t CR = 13;
constexpr uint8_t LF = 10;

const char *const DEVICE_IDS[DEVICE_COUNT] = {"jacircuits-chrono", "jacircuits-normal",
                                              "tlink-direct"};
const char *const DEVICE_NAMES[DEVICE_COUNT] = {"JaCircuits Chrono", "JaCircuits Normal",
                                                "TLink Direct"};
const char *const ACTION_IDS[ACTION_COUNT] = {"start",      "finish",      "split1",
                                              "split2",     "resetStart",  "resetFinish",
                                              "disconnect", "error",       "battery",
                                              "noise"};

void putDigits(uint8_t *out, uint32_t value, uint8_t width) {
  for (int i = width - 1; i >= 0; i--) {
    out[i] = static_cast<uint8_t>('0' + value % 10);
    value /= 10;
  }
}

void emitFrame(const Sink &out, const Frame &f) { out.emit(out.ctx, f.bytes, f.len); }

uint32_t wrapDiff(uint32_t later, uint32_t earlier, uint32_t modulo) {
  return later >= earlier ? later - earlier : later + modulo - earlier;
}

}  // namespace

const char *deviceId(Device d) { return DEVICE_IDS[static_cast<uint8_t>(d) % DEVICE_COUNT]; }
const char *deviceName(Device d) { return DEVICE_NAMES[static_cast<uint8_t>(d) % DEVICE_COUNT]; }
uint32_t clockModulo(Device d) { return d == Device::TLink ? 1000000000u : 1000000u; }

bool deviceFromId(const char *id, Device *out) {
  for (uint8_t i = 0; i < DEVICE_COUNT; i++) {
    if (strcmp(id, DEVICE_IDS[i]) == 0) {
      *out = static_cast<Device>(i);
      return true;
    }
  }
  return false;
}

const char *actionId(Action a) { return ACTION_IDS[static_cast<uint8_t>(a) % ACTION_COUNT]; }

bool actionFromId(const char *id, Action *out) {
  for (uint8_t i = 0; i < ACTION_COUNT; i++) {
    if (strcmp(id, ACTION_IDS[i]) == 0) {
      *out = static_cast<Action>(i);
      return true;
    }
  }
  return false;
}

Frame jaFrame(uint8_t flag, uint32_t stamp) {
  Frame f{};
  f.bytes[0] = flag;
  putDigits(f.bytes + 1, stamp % 1000000u, 6);
  f.bytes[7] = CR;
  f.bytes[8] = LF;
  f.len = 9;
  return f;
}

Frame jaTimeFrame(uint32_t ms) {
  Frame f = jaFrame(JA_TIME_FLAG, ms % 1000000u);
  // The digits go last first.
  for (int i = 0; i < 3; i++) {
    uint8_t t = f.bytes[1 + i];
    f.bytes[1 + i] = f.bytes[6 - i];
    f.bytes[6 - i] = t;
  }
  return f;
}

Frame tlinkStampFrame(char flag, uint32_t stamp) {
  Frame f{};
  f.bytes[0] = static_cast<uint8_t>(flag);
  putDigits(f.bytes + 1, stamp % 1000000000u, 9);
  f.bytes[10] = CR;
  f.len = 11;
  return f;
}

Frame tlinkTextFrame(const char *text10) {
  Frame f{};
  memcpy(f.bytes, text10, 10);
  f.bytes[10] = CR;
  f.len = 11;
  return f;
}

// ---- Manual ----

void Manual::setDevice(Device d) {
  device_ = d;
  normalCount_ = 0;
}

bool Manual::act(Action a, uint32_t clockMs, const Sink &out, const char **why) {
  static const char *const NOT_ON_THIS_DEVICE = "this timer has no such message";
  *why = nullptr;
  const bool ja = device_ != Device::TLink;

  switch (a) {
    case Action::Start:
      if (device_ == Device::JaChrono) emitFrame(out, jaFrame('A', clockMs));
      else if (device_ == Device::TLink) emitFrame(out, tlinkStampFrame('A', clockMs));
      else {
        // A Normal console sends nothing at the start; it times the car itself.
        if (normalCount_ == sizeof(normalStarts_) / sizeof(normalStarts_[0])) {
          *why = "too many cars on course";
          return false;
        }
        normalStarts_[normalCount_++] = clockMs;
      }
      return true;

    case Action::Finish:
      if (device_ == Device::JaChrono) {
        emitFrame(out, jaFrame('B', clockMs));
        return true;
      }
      if (device_ == Device::TLink) {
        emitFrame(out, tlinkStampFrame('B', clockMs));
        return true;
      }
      if (normalCount_ == 0) {
        *why = "no car on course";
        return false;
      }
      {
        uint32_t ms = wrapDiff(clockMs, normalStarts_[0], 1000000u);
        memmove(normalStarts_, normalStarts_ + 1, (normalCount_ - 1) * sizeof(uint32_t));
        normalCount_--;
        emitFrame(out, jaTimeFrame(ms));
      }
      return true;

    case Action::Split1:
    case Action::Split2:
      if (device_ != Device::JaChrono) {
        *why = "only JaCircuits Chrono sends splits";
        return false;
      }
      emitFrame(out, jaFrame(a == Action::Split1 ? 'C' : 'D', clockMs));
      return true;

    case Action::ResetStart:
      if (device_ == Device::JaChrono) {
        emitFrame(out, jaFrame('S', clockMs));
        return true;
      }
      if (device_ == Device::JaNormal && normalCount_ > 0) {
        normalCount_--;  // the console forgets its newest start; nothing is sent
        return true;
      }
      *why = NOT_ON_THIS_DEVICE;
      return false;

    case Action::ResetFinish:
      if (!ja) {
        *why = NOT_ON_THIS_DEVICE;
        return false;
      }
      emitFrame(out, jaTimeFrame(0));
      return true;

    case Action::Disconnect:
      if (!ja) {
        *why = NOT_ON_THIS_DEVICE;
        return false;
      }
      {
        const uint8_t b = JA_DISCONNECTED;
        out.emit(out.ctx, &b, 1);
      }
      return true;

    case Action::Error:
      if (ja) {
        *why = "only TLink sends error frames";
        return false;
      }
      emitFrame(out, tlinkTextFrame("AE30000000"));
      return true;

    case Action::Battery:
      if (ja) {
        *why = "only TLink sends battery levels";
        return false;
      }
      emitFrame(out, tlinkTextFrame("ZB98765439"));
      return true;

    case Action::Noise: {
      // Port noise: a few bytes that are no frame, then the frame terminator so it ends.
      Frame f{};
      f.len = 6;
      for (uint8_t i = 0; i < 5; i++) {
        noiseSeed_ ^= noiseSeed_ << 13;
        noiseSeed_ ^= noiseSeed_ >> 17;
        noiseSeed_ ^= noiseSeed_ << 5;
        uint8_t b = static_cast<uint8_t>(noiseSeed_);
        if (b == CR || b == LF || b == JA_DISCONNECTED) b = '?';
        f.bytes[i] = b;
      }
      f.bytes[5] = ja ? LF : CR;
      emitFrame(out, f);
      return true;
    }
  }
  *why = NOT_ON_THIS_DEVICE;
  return false;
}

// ---- Display ----

void Display::reset(Device d) {
  *this = Display();
  device_ = d;
}

bool Display::digits(const uint8_t *p, size_t n, uint32_t *out) {
  uint32_t v = 0;
  for (size_t i = 0; i < n; i++) {
    if (p[i] < '0' || p[i] > '9') return false;
    v = v * 10 + (p[i] - '0');
  }
  *out = v;
  return true;
}

void Display::feed(const uint8_t *bytes, size_t len, uint32_t nowMs) {
  const uint8_t end = device_ == Device::TLink ? CR : LF;
  for (size_t i = 0; i < len; i++) {
    const uint8_t b = bytes[i];
    if (device_ != Device::TLink && b == JA_DISCONNECTED) {
      lineLen_ = 0;
      count_ = 0;
      canUndoFinish_ = false;
      disconnected_ = true;
      frames_++;
      strcpy(lastEvent_, "unplugged (248)");
      continue;
    }
    if (b == end) {
      size_t n = lineLen_;
      if (n > 0 && line_[n - 1] == CR) n--;
      frame(line_, n, nowMs);
      lineLen_ = 0;
      continue;
    }
    if (lineLen_ < sizeof(line_)) line_[lineLen_++] = b;
  }
}

void Display::pushStart(uint32_t stamp, uint32_t nowMs) {
  if (count_ == MAX_ON_COURSE) {
    // Like a console with a full memory: the oldest car is forgotten.
    memmove(stamps_, stamps_ + 1, (MAX_ON_COURSE - 1) * sizeof(uint32_t));
    memmove(startedAt_, startedAt_ + 1, (MAX_ON_COURSE - 1) * sizeof(uint32_t));
    count_--;
  }
  stamps_[count_] = stamp;
  startedAt_[count_] = nowMs;
  count_++;
}

void Display::finish(uint32_t stamp) {
  if (count_ == 0) {
    warnings_++;
    strcpy(lastEvent_, "finish with no car");
    return;
  }
  lastMs_ = static_cast<int32_t>(wrapDiff(stamp, stamps_[0], clockModulo(device_)));
  lastStartStamp_ = stamps_[0];
  lastStartedAt_ = startedAt_[0];
  canUndoFinish_ = true;
  memmove(stamps_, stamps_ + 1, (count_ - 1) * sizeof(uint32_t));
  memmove(startedAt_, startedAt_ + 1, (count_ - 1) * sizeof(uint32_t));
  count_--;
  finishes_++;
  strcpy(lastEvent_, "finish");
}

void Display::frame(const uint8_t *f, size_t n, uint32_t nowMs) {
  frames_++;
  disconnected_ = false;
  uint32_t value = 0;
  if (device_ == Device::TLink) {
    if (n == 10 && (f[0] == 'A' || f[0] == 'B') && digits(f + 1, 9, &value)) {
      if (f[0] == 'A' && value == 0) {
        // An all-zero start is what TLink sends after a power cycle; RM ignores it (invalid start).
        warnings_++;
        strcpy(lastEvent_, "invalid start (0)");
        return;
      }
      if (f[0] == 'A') {
        // TLink resends the last start after a sensor error; a repeat of the newest stamp is not
        // a second car.
        if (count_ > 0 && stamps_[count_ - 1] == value) {
          strcpy(lastEvent_, "repeated start");
          return;
        }
        pushStart(value, nowMs);
        strcpy(lastEvent_, "start");
      } else {
        finish(value);
      }
      return;
    }
    if (n == 10 && f[1] == 'E') strcpy(lastEvent_, "sensor error");
    else if (n == 10 && f[0] == 'Z' && f[1] == 'B') strcpy(lastEvent_, "battery levels");
    else if (n == 10 && f[0] == 'Z' && f[1] == 'W') strcpy(lastEvent_, "integrity");
    else {
      warnings_++;
      strcpy(lastEvent_, "unreadable frame");
    }
    return;
  }

  if (n != 7 || !digits(f + 1, 6, &value)) {
    warnings_++;
    strcpy(lastEvent_, "unreadable frame");
    return;
  }
  switch (f[0]) {
    case 'A':
      pushStart(value, nowMs);
      split_[0] = split_[1] = -1;
      strcpy(lastEvent_, "start");
      return;
    case 'B':
      finish(value);
      return;
    case 'C':
    case 'D':
      if (count_ == 0) {
        warnings_++;
        strcpy(lastEvent_, "split with no car");
        return;
      }
      split_[f[0] - 'C'] =
          static_cast<int32_t>(wrapDiff(value, stamps_[0], clockModulo(device_)));
      strcpy(lastEvent_, f[0] == 'C' ? "split 1" : "split 2");
      return;
    case 'S':
      if (count_ > 0) count_--;
      strcpy(lastEvent_, "reset start");
      return;
    case JA_TIME_FLAG: {
      // Digits arrive last first.
      uint32_t ms = 0;
      for (int i = 6; i >= 1; i--) ms = ms * 10 + (f[i] - '0');
      if (ms == 0) {
        if (canUndoFinish_ && device_ == Device::JaChrono) {
          memmove(stamps_ + 1, stamps_, (MAX_ON_COURSE - 1) * sizeof(uint32_t));
          memmove(startedAt_ + 1, startedAt_, (MAX_ON_COURSE - 1) * sizeof(uint32_t));
          stamps_[0] = lastStartStamp_;
          startedAt_[0] = lastStartedAt_;
          if (count_ < MAX_ON_COURSE) count_++;
        }
        canUndoFinish_ = false;
        lastMs_ = -1;
        strcpy(lastEvent_, "reset finish");
        return;
      }
      if (device_ == Device::JaNormal) {
        // The console timed the oldest car on course, if it was tracked (trackStart).
        if (count_ > 0) {
          memmove(stamps_, stamps_ + 1, (count_ - 1) * sizeof(uint32_t));
          memmove(startedAt_, startedAt_ + 1, (count_ - 1) * sizeof(uint32_t));
          count_--;
        }
        lastMs_ = static_cast<int32_t>(ms);
        finishes_++;
        strcpy(lastEvent_, "finish");
      } else {
        strcpy(lastEvent_, "display time");
      }
      return;
    }
    default:
      warnings_++;
      strcpy(lastEvent_, "unknown frame");
  }
}

// ---- Player ----

void Player::start(const Scenario *s, uint32_t nowMs, uint16_t speed) {
  scenario_ = s;
  startedAt_ = nowMs;
  speed_ = speed < 1 ? 1 : (speed > 100 ? 100 : speed);
  next_ = 0;
}

uint32_t Player::position(uint32_t nowMs) const {
  if (!scenario_) return 0;
  return static_cast<uint32_t>(static_cast<uint64_t>(nowMs - startedAt_) * speed_);
}

uint32_t Player::duration() const {
  return scenario_ && scenario_->count ? scenario_->chunks[scenario_->count - 1].t : 0;
}

bool Player::poll(uint32_t nowMs, const Sink &out) {
  if (!scenario_) return false;
  const uint32_t at = position(nowMs);
  while (next_ < scenario_->count && scenario_->chunks[next_].t <= at) {
    const Chunk &c = scenario_->chunks[next_++];
    out.emit(out.ctx, scenario_->blob + c.off, c.len);
  }
  if (next_ >= scenario_->count) {
    scenario_ = nullptr;
    return false;
  }
  return true;
}

// ---- Traffic ----

uint32_t Traffic::rand() {
  seed_ ^= seed_ << 13;
  seed_ ^= seed_ >> 17;
  seed_ ^= seed_ << 5;
  return seed_;
}

void Traffic::start(uint32_t clockMs, uint8_t splits, uint32_t seed) {
  *this = Traffic();
  seed_ = seed ? seed : 1;
  splits_ = splits > 2 ? 2 : splits;
  nextStart_ = clockMs + 2000;
}

uint8_t Traffic::poll(uint32_t clockMs, Action *actions, uint8_t max) {
  uint8_t n = 0;
  while (n < max) {
    // The earliest thing due: the next start, or a split or finish of a car on course.
    uint32_t best = UINT32_MAX;
    int kind = -1;  // 0 start, 1 split1, 2 split2, 3 finish
    int who = -1;
    if (onCourse_ < 3) {
      best = nextStart_;
      kind = 0;
    }
    for (uint8_t i = 0; i < onCourse_; i++) {
      const Car &c = cars_on_[i];
      if (splits_ >= 1 && !c.s1 && c.split1 < best) best = c.split1, kind = 1, who = i;
      if (splits_ >= 2 && !c.s2 && c.split2 < best) best = c.split2, kind = 2, who = i;
      if ((splits_ < 1 || c.s1) && (splits_ < 2 || c.s2) && c.finish < best) {
        best = c.finish, kind = 3, who = i;
      }
    }
    if (kind < 0 || best > clockMs) break;

    if (kind == 0) {
      const uint32_t run = 40000 + rand() % 20000;
      // Finishes stay in start order, at least 1.5 s apart, so cars don't pass each other.
      uint32_t finish = best + run;
      if (onCourse_ > 0 && finish < cars_on_[onCourse_ - 1].finish + 1500) {
        finish = cars_on_[onCourse_ - 1].finish + 1500;
      }
      Car c{};
      c.finish = finish;
      c.split1 = best + (finish - best) / 3;
      c.split2 = best + (finish - best) * 2 / 3;
      if (onCourse_ > 0) {
        const Car &p = cars_on_[onCourse_ - 1];
        if (c.split1 <= p.split1) c.split1 = p.split1 + 500;
        if (c.split2 <= p.split2) c.split2 = p.split2 + 500;
      }
      cars_on_[onCourse_++] = c;
      cars_++;
      nextStart_ = best + 15000 + rand() % 15000;
      actions[n++] = Action::Start;
    } else if (kind == 1) {
      cars_on_[who].s1 = true;
      actions[n++] = Action::Split1;
    } else if (kind == 2) {
      cars_on_[who].s2 = true;
      actions[n++] = Action::Split2;
    } else {
      // Only the oldest car can be due to finish (finishes are in start order).
      memmove(cars_on_, cars_on_ + 1, (onCourse_ - 1) * sizeof(Car));
      onCourse_--;
      actions[n++] = Action::Finish;
    }
  }
  return n;
}

}  // namespace ft
