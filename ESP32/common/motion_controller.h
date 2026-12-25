#pragma once
#include <Arduino.h>
#include <ESP32Servo.h>
#include "firmware_protocol.h"

namespace Firmware {
// Time of the last falling edge on a limit switch or IR input, for protection reaction measurements.
static volatile uint32_t signalUs = 0;
static void IRAM_ATTR onSignal() { signalUs = micros(); }

class Actuator {
  Servo servo;
public:
  void begin() {
    pinMode(OpenLimit, INPUT_PULLUP);
    pinMode(CloseLimit, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(OpenLimit), onSignal, FALLING);
    attachInterrupt(digitalPinToInterrupt(CloseLimit), onSignal, FALLING);
    servo.setPeriodHertz(ServoHz);
    stop();
  }
  void drive(bool open) {
    if (!servo.attached()) servo.attach(ServoPin, ServoMin, SlaveServoMax);
    servo.writeMicroseconds(ServoNeutral + (open ? ServoSpeed : -ServoSpeed));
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
  // sinceUs: when the cause began; the USB log shows how long the servo pulse outlived it.
  void latch(const char* code, uint32_t sinceUs) {
    const bool wasMoving = moving(motion);
    actuator.stop();
    const uint32_t stopUs = micros();
    if (wasMoving)
      Serial.printf("TRIP %s signal_us=%lu stop_us=%lu delta_us=%lu\n", code, (unsigned long)sinceUs,
                    (unsigned long)stopUs, (unsigned long)(stopUs - sinceUs));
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
    if (limits.raw == Position::Invalid) latch("LIMIT_CONFLICT", signalUs);
    if (!moving(motion)) return;
    const auto target = motion == Motion::Opening ? Position::Opened : Position::Closed;
    if (limits.raw == target && !verifying) {
      actuator.stop();
      verifying = true;
    }
    if (verifying && limits.stable == target) motion = Motion::Idle;
    else if (elapsed(now, started, SlaveMotionTimeout))
      latch(motion == Motion::Opening ? "OPEN_TIMEOUT" : "CLOSE_TIMEOUT", micros() - (now - started) * 1000);
  }
};
}
