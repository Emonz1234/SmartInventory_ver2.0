#pragma once
#include <Arduino.h>
#include <ESP32Servo.h>
#include "firmware_protocol.h"

namespace Firmware {
class Actuator {
  Servo servo;
public:
  void begin() {
    pinMode(OpenLimit, INPUT_PULLUP);
    pinMode(CloseLimit, INPUT_PULLUP);
    servo.setPeriodHertz(ServoHz);
    stop();
  }
  void drive(bool open) {
    if (!servo.attached()) servo.attach(ServoPin, ServoMin, SlaveServoMax);
    servo.write(open ? OpenAngle : CloseAngle);
  }
  void stop() {
    if (servo.attached()) servo.detach();
  }
};

class MotionController {
  Actuator actuator;
  uint32_t started = 0;
  bool verifying = false;
public:
  Limits limits;
  Motion motion = Motion::Idle;
  const char* fault = nullptr;
  void begin() { actuator.begin(); }
  void latch(const char* code) {
    actuator.stop();
    fault = code;
    motion = Motion::Fault;
  }
  void stop() {
    actuator.stop();
    if (!fault) motion = Motion::Stopped;
  }
  bool reset() {
    if (moving(motion) || !endpoint(limits.stable)) return false;
    fault = nullptr;
    motion = Motion::Idle;
    return true;
  }
  const char* start(bool opening, uint32_t now) {
    if (fault) return fault;
    if (moving(motion)) return "BUSY";
    if (motion == Motion::Stopped) return "RECOVERY_REQUIRED";
    const auto target = opening ? Position::Opened : Position::Closed;
    if (!endpoint(limits.stable)) return "POSITION_UNKNOWN";
    if (limits.stable == target) return nullptr;
    started = now;
    verifying = false;
    motion = opening ? Motion::Opening : Motion::Closing;
    actuator.drive(opening);
    return nullptr;
  }
  void tick(uint32_t now) {
    limits.sample(digitalRead(OpenLimit) == LOW, digitalRead(CloseLimit) == LOW, now);
    if (limits.raw == Position::Invalid) latch("LIMIT_CONFLICT");
    if (!moving(motion)) return;
    const auto target = motion == Motion::Opening ? Position::Opened : Position::Closed;
    if (limits.raw == target && !verifying) {
      actuator.stop();
      verifying = true;
    }
    if (verifying && limits.stable == target) motion = Motion::Idle;
    else if (elapsed(now, started, SlaveMotionTimeout))
      latch(motion == Motion::Opening ? "OPEN_TIMEOUT" : "CLOSE_TIMEOUT");
  }
};
}
