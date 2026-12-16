// SPDX-License-Identifier: AGPL-3.0-only

// Tests of the fake timer's logic on a computer, no ESP32 needed. From the repository root:
//   sh tools/fake-timer-esp32/test/run.sh
// CI runs it (.github/workflows/fake-timer.yml).

#include <stdio.h>
#include <string.h>

#include <string>
#include <vector>

#include "scenarios.h"
#include "timer_core.h"

using namespace ft;

static int failures = 0;

#define CHECK(cond)                                                \
  do {                                                             \
    if (!(cond)) {                                                 \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);      \
      failures++;                                                  \
    }                                                              \
  } while (0)

static std::string str(const Frame &f) { return std::string(f.bytes, f.bytes + f.len); }

struct Capture {
  std::vector<uint8_t> bytes;
  std::vector<std::vector<uint8_t>> frames;
  Display *display = nullptr;
  uint32_t now = 0;
};

static void capture(void *ctx, const uint8_t *bytes, size_t len) {
  Capture *c = static_cast<Capture *>(ctx);
  c->bytes.insert(c->bytes.end(), bytes, bytes + len);
  c->frames.emplace_back(bytes, bytes + len);
  if (c->display) c->display->feed(bytes, len, c->now);
}

static const Scenario *find(const char *name) {
  for (uint8_t i = 0; i < SCENARIO_COUNT; i++)
    if (strcmp(SCENARIOS[i].name, name) == 0) return &SCENARIOS[i];
  printf("FAIL: no scenario %s\n", name);
  failures++;
  return nullptr;
}

static void testFrames() {
  CHECK(str(jaFrame('A', 101000)) == "A101000\r\n");
  CHECK(str(jaFrame('B', 7)) == "B000007\r\n");
  CHECK(str(jaTimeFrame(45123)) == std::string("\x80") + "321540\r\n");
  CHECK(str(jaTimeFrame(0)) == std::string("\x80") + "000000\r\n");
  CHECK(str(tlinkStampFrame('A', 123)) == "A000000123\r");
  CHECK(str(tlinkTextFrame("AE30000000")) == "AE30000000\r");
  CHECK(clockModulo(Device::JaChrono) == 1000000u);
  CHECK(clockModulo(Device::TLink) == 1000000000u);
  Device d;
  CHECK(deviceFromId("tlink-direct", &d) && d == Device::TLink);
  CHECK(!deviceFromId("nope", &d));
  Action a;
  CHECK(actionFromId("resetFinish", &a) && a == Action::ResetFinish);
  CHECK(!actionFromId("explode", &a));
}

// Every scenario plays back exactly the fixture's bytes, each read no earlier than its time.
static void testPlayerReplaysEveryFixture() {
  CHECK(SCENARIO_COUNT >= 14);
  for (uint8_t i = 0; i < SCENARIO_COUNT; i++) {
    const Scenario &s = SCENARIOS[i];
    std::vector<uint8_t> expected;
    for (uint16_t j = 0; j < s.count; j++) {
      expected.insert(expected.end(), s.blob + s.chunks[j].off,
                      s.blob + s.chunks[j].off + s.chunks[j].len);
    }
    Capture c;
    Sink sink{&c, capture};
    Player p;
    const uint32_t start = 4294960000u;  // millis() wraps during playback
    p.start(&s, start, 10);
    uint32_t now = start;
    size_t emittedBefore = 0;
    uint16_t lastNext = 0;
    bool late = false;
    while (p.poll(now, sink)) {
      // Chunks sent in this poll were due: their t is at most the position.
      for (uint16_t j = lastNext; j < p.next(); j++) {
        if (s.chunks[j].t > p.position(now)) late = true;
      }
      lastNext = p.next();
      emittedBefore = c.bytes.size();
      now += 7;
    }
    (void)emittedBefore;
    CHECK(!late);
    CHECK(c.bytes == expected);
    CHECK(!p.playing());
  }
}

static std::vector<int32_t> finishesOf(const Scenario &s) {
  Display d;
  d.reset(s.device);
  std::vector<int32_t> out;
  for (uint16_t j = 0; j < s.count; j++) {
    const uint32_t before = d.finishes();
    d.feed(s.blob + s.chunks[j].off, s.chunks[j].len, s.chunks[j].t);
    if (d.finishes() != before) out.push_back(d.lastMs());
  }
  return out;
}

// The display reads the same times RM's tests expect (the fixtures' .truth.json).
static void testDisplayReadsFixtures() {
  const int32_t tenRuns[] = {45123, 46874, 44012, 51230, 47999, 43567, 49001, 45500, 46250, 44444};
  if (const Scenario *s = find("jacircuits-chrono/ten-runs")) {
    std::vector<int32_t> got = finishesOf(*s);
    CHECK(got == std::vector<int32_t>(tenRuns, tenRuns + 10));
  }
  if (const Scenario *s = find("tlink-direct/ten-runs-and-battery")) {
    CHECK(finishesOf(*s) == std::vector<int32_t>(tenRuns, tenRuns + 10));
  }
  if (const Scenario *s = find("jacircuits-chrono/clock-wraparound")) {
    CHECK(finishesOf(*s) == (std::vector<int32_t>{45678, 45000}));
  }
  if (const Scenario *s = find("tlink-direct/clock-wraparound")) {
    CHECK(finishesOf(*s) == (std::vector<int32_t>{45000}));
  }
}

static void testManualChrono() {
  Manual m;
  m.setDevice(Device::JaChrono);
  Capture c;
  Sink sink{&c, capture};
  const char *why = nullptr;
  CHECK(m.act(Action::Start, 101000, sink, &why));
  CHECK(m.act(Action::Split1, 120000, sink, &why));
  CHECK(m.act(Action::Finish, 146123, sink, &why));
  CHECK(m.act(Action::ResetStart, 150000, sink, &why));
  CHECK(m.act(Action::ResetFinish, 150000, sink, &why));
  CHECK(m.act(Action::Disconnect, 150000, sink, &why));
  CHECK(!m.act(Action::Error, 150000, sink, &why) && why != nullptr);
  CHECK(c.frames.size() == 6);
  CHECK(std::string(c.frames[0].begin(), c.frames[0].end()) == "A101000\r\n");
  CHECK(std::string(c.frames[1].begin(), c.frames[1].end()) == "C120000\r\n");
  CHECK(std::string(c.frames[2].begin(), c.frames[2].end()) == "B146123\r\n");
  CHECK(std::string(c.frames[3].begin(), c.frames[3].end()) == "S150000\r\n");
  CHECK(c.frames[4][0] == JA_TIME_FLAG);
  CHECK(c.frames[5].size() == 1 && c.frames[5][0] == JA_DISCONNECTED);
}

static void testManualNormalTimesAcrossTheWrap() {
  Manual m;
  m.setDevice(Device::JaNormal);
  Capture c;
  Sink sink{&c, capture};
  const char *why = nullptr;
  CHECK(!m.act(Action::Finish, 1000, sink, &why));  // no car on course
  CHECK(m.act(Action::Start, 999000, sink, &why));  // sends nothing
  CHECK(c.frames.empty());
  CHECK(m.act(Action::Finish, 500, sink, &why));  // clock wrapped: 1.5 s
  CHECK(c.frames.size() == 1 && str(jaTimeFrame(1500)) ==
                                    std::string(c.frames[0].begin(), c.frames[0].end()));
  CHECK(!m.act(Action::Split1, 600, sink, &why));
}

static void testManualTLink() {
  Manual m;
  m.setDevice(Device::TLink);
  Capture c;
  Sink sink{&c, capture};
  const char *why = nullptr;
  CHECK(m.act(Action::Start, 999999990u, sink, &why));
  CHECK(m.act(Action::Error, 0, sink, &why));
  CHECK(m.act(Action::Battery, 0, sink, &why));
  CHECK(!m.act(Action::ResetFinish, 0, sink, &why));
  CHECK(!m.act(Action::Disconnect, 0, sink, &why));
  CHECK(std::string(c.frames[0].begin(), c.frames[0].end()) == "A999999990\r");
  CHECK(std::string(c.frames[1].begin(), c.frames[1].end()) == "AE30000000\r");
  CHECK(c.frames[2].size() == 11 && c.frames[2][0] == 'Z' && c.frames[2][1] == 'B');
}

static void testDisplayResets() {
  Display d;
  d.reset(Device::JaChrono);
  Capture c;
  c.display = &d;
  Sink sink{&c, capture};
  Manual m;
  m.setDevice(Device::JaChrono);
  const char *why = nullptr;
  c.now = 1000;
  m.act(Action::Start, 1000, sink, &why);
  c.now = 2000;
  m.act(Action::Start, 2000, sink, &why);
  CHECK(d.onCourse() == 2);
  m.act(Action::ResetStart, 2500, sink, &why);  // the newest car is cancelled
  CHECK(d.onCourse() == 1 && d.startedAt(0) == 1000);
  m.act(Action::Finish, 46000, sink, &why);
  CHECK(d.lastMs() == 45000 && d.onCourse() == 0);
  m.act(Action::ResetFinish, 46100, sink, &why);  // the car is back on course
  CHECK(d.lastMs() == -1 && d.onCourse() == 1 && d.startedAt(0) == 1000);
  m.act(Action::Finish, 47000, sink, &why);
  CHECK(d.lastMs() == 46000);
  m.act(Action::Finish, 48000, sink, &why);
  CHECK(d.warnings() == 1);
  m.act(Action::Disconnect, 48000, sink, &why);
  CHECK(d.disconnected());
  m.act(Action::Noise, 48000, sink, &why);
  CHECK(d.warnings() == 2 && !d.disconnected());
}

// An hour of made-up traffic reads back cleanly: every finish pairs with a start, splits come
// in order, never more than three cars on course.
static void testTraffic() {
  for (Device dev : {Device::JaChrono, Device::TLink}) {
    Display d;
    d.reset(dev);
    Manual m;
    m.setDevice(dev);
    Traffic t;
    Capture c;
    c.display = &d;
    Sink sink{&c, capture};
    t.start(0, dev == Device::JaChrono ? 2 : 0, 12345);
    uint32_t maxOnCourse = 0;
    for (uint32_t now = 0; now < 3600000; now += 50) {
      Action due[4];
      const uint8_t n = t.poll(now, due, 4);
      c.now = now;
      for (uint8_t i = 0; i < n; i++) {
        const char *why = nullptr;
        CHECK(m.act(due[i], now % clockModulo(dev), sink, &why));
      }
      if (d.onCourse() > maxOnCourse) maxOnCourse = d.onCourse();
    }
    CHECK(t.cars() > 100);
    CHECK(d.warnings() == 0);
    CHECK(d.finishes() + d.onCourse() == t.cars());
    CHECK(maxOnCourse >= 2 && maxOnCourse <= 3);
    CHECK(d.lastMs() >= 40000 && d.lastMs() < 120000);
  }
}

// TLink's all-zero start (after a power cycle) is no car, as RM reads it.
static void testTLinkZeroStartIsNoCar() {
  Display d;
  d.reset(Device::TLink);
  const Frame zero = tlinkStampFrame('A', 0);
  d.feed(zero.bytes, zero.len, 1000);
  CHECK(d.onCourse() == 0 && d.warnings() == 1);
  const Frame start = tlinkStampFrame('A', 5000);
  const Frame finish = tlinkStampFrame('B', 50000);
  d.feed(start.bytes, start.len, 5000);
  d.feed(finish.bytes, finish.len, 50000);
  CHECK(d.lastMs() == 45000 && d.onCourse() == 0);
  if (const Scenario *s = find("tlink-direct/errors-and-duplicates")) {
    Display e;
    e.reset(s->device);
    for (uint16_t j = 0; j < s->count; j++) {
      e.feed(s->blob + s->chunks[j].off, s->chunks[j].len, s->chunks[j].t);
    }
    CHECK(e.onCourse() == 0);
  }
}

int main() {
  testTLinkZeroStartIsNoCar();
  testFrames();
  testPlayerReplaysEveryFixture();
  testDisplayReadsFixtures();
  testManualChrono();
  testManualNormalTimesAcrossTheWrap();
  testManualTLink();
  testDisplayResets();
  testTraffic();
  if (failures) {
    printf("%d check(s) failed\n", failures);
    return 1;
  }
  printf("fake timer host tests passed (%u scenarios)\n", SCENARIO_COUNT);
  return 0;
}
