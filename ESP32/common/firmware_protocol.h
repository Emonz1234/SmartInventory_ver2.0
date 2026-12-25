#pragma once
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

namespace Firmware {
constexpr int MasterRack = 1;
constexpr int MaxRacks = 6;
constexpr int FrameSize = 160;
constexpr int RxBudget = 64;
constexpr int IdSize = 65;
constexpr uint32_t Heartbeat = 500;
constexpr uint32_t LinkTimeout = 2500;
constexpr uint32_t IpcLinkTimeout = 5000;
constexpr uint32_t AckTimeout = 1800;
constexpr uint32_t SlaveMotionTimeout = 7000;
constexpr uint32_t StepTimeout = 10500;
constexpr uint32_t Debounce = 25;
constexpr uint16_t Port = 3333;
constexpr int ServoPin = 13, OpenLimit = 32, CloseLimit = 33;
constexpr int Led = 26, Buzzer = 25, Gas = 34, Dht = 18, Ir = 23;
constexpr int GasThreshold = 2000;
// Continuous-rotation SG90 (360 degrees): the pulse sets direction and speed, never an angle.
// Only a limit switch or a stop ends the motion. Calibrate ServoSpeed for about 3 s of travel.
constexpr int ServoNeutral = 1500, ServoSpeed = 100;
constexpr int ServoHz = 50, ServoMin = 500, SlaveServoMax = 2400;
constexpr uint32_t AlivePeriod = 100;  // USB log only: its last line marks when the Slave lost power.
constexpr uint32_t GasPeriod = 100, DhtPeriod = 2000, ReconnectPeriod = 3000;
constexpr int ConnectTimeout = 500;
#ifndef SLAVE_IR_PIN
#define SLAVE_IR_PIN -1
#endif
constexpr int SlaveIrPin = SLAVE_IR_PIN;
constexpr int MasterIp[4] = {192, 168, 4, 1};
#ifndef WIFI_SSID
#define WIFI_SSID "SmartInventory"
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD "12345678"
#endif

inline bool elapsed(uint32_t now, uint32_t since, uint32_t interval) {
  return now - since >= interval;
}
inline bool eq(const char* a, const char* b) { return strcmp(a, b) == 0; }
inline bool validId(const char* id) {
  const size_t size = strlen(id);
  if (!size || size >= IdSize || eq(id, "-")) return false;
  for (const char* p = id; *p; ++p) {
    const char c = *p;
    if (!(c >= 'a' && c <= 'z') && !(c >= 'A' && c <= 'Z') &&
        !(c >= '0' && c <= '9') && c != '-' && c != '_') return false;
  }
  return true;
}
inline int rackNumber(const char* text) {
  return text[0] >= '1' && text[0] <= '0' + MaxRacks && !text[1] ? text[0] - '0' : 0;
}

struct LineReader {
  char line[FrameSize];
  size_t size = 0;
  bool invalid = false;
  void reset() { size = 0; invalid = false; }
  template<typename Callback>
  void push(int byte, Callback accept) {
    if (byte == '\n') {
      if (size && line[size - 1] == '\r') --size;
      line[size] = 0;
      accept(invalid || !size ? nullptr : line);
      reset();
      return;
    }
    if (invalid || size == sizeof(line) - 1 ||
        (byte != '\r' && byte != '\t' && (byte < 32 || byte > 126)) ||
        (size && line[size - 1] == '\r')) {
      invalid = true;
      return;
    }
    line[size++] = static_cast<char>(byte);
  }
};

inline bool split(char* line, const char** fields, size_t count) {
  if (!line) return false;
  char* token = line;
  for (size_t i = 0; i < count; ++i) {
    token += strspn(token, " \t");
    if (!*token) return false;
    fields[i] = token;
    token += strcspn(token, " \t");
    if (*token) *token++ = 0;
  }
  return !token[strspn(token, " \t")];
}

enum class Position { Unknown, Closed, Opened, Invalid };
enum class Motion { Idle, Opening, Closing, Stopped, Fault };
inline const char* positionName(Position value) {
  static const char* names[] = {"UNKNOWN", "CLOSED", "OPENED", "INVALID"};
  return names[static_cast<int>(value)];
}
inline const char* motionName(Motion value) {
  static const char* names[] = {"IDLE", "OPENING", "CLOSING", "STOPPED", "FAULT"};
  return names[static_cast<int>(value)];
}
inline bool endpoint(Position value) {
  return value == Position::Closed || value == Position::Opened;
}
inline bool moving(Motion value) {
  return value == Motion::Opening || value == Motion::Closing;
}

struct Limits {
  Position raw = Position::Unknown;
  Position stable = Position::Unknown;
  uint32_t changed = 0;
  void sample(bool open, bool close, uint32_t now) {
    const auto next = open ? (close ? Position::Invalid : Position::Opened)
                           : (close ? Position::Closed : Position::Unknown);
    if (next != raw) {
      raw = next;
      changed = now;
      stable = Position::Unknown;
    }
    if (elapsed(now, changed, Debounce)) stable = raw;
  }
};

struct Request {
  char id[IdSize]{};
  int rack = 0;
  char action[12]{};
  const char* result = nullptr;
  const char* error = nullptr;
  bool accepted = false;
  bool matches(int address, const char* verb) const { return rack == address && eq(action, verb); }
  void assign(const char* key, int address, const char* verb) {
    *this = Request{};
    snprintf(id, sizeof(id), "%s", key);
    snprintf(action, sizeof(action), "%s", verb);
    rack = address;
  }
};

template<size_t Capacity>
struct History {
  struct Entry {
    Request request;
    char error[32]{};
  };
  Entry records[Capacity];
  size_t next = 0;
  const Request* find(const char* id) const {
    for (const auto& entry : records) if (eq(entry.request.id, id)) return &entry.request;
    return nullptr;
  }
  void save(const Request& entry) {
    auto& slot = records[next];
    slot.request = entry;
    if (entry.error) {
      snprintf(slot.error, sizeof(slot.error), "%s", entry.error);
      slot.request.error = slot.error;
    }
    next = (next + 1) % Capacity;
  }
};

}
