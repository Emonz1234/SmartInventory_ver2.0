#pragma once
#include "Arduino.h"
extern int driveCount, lastPulse;
struct Servo {
  bool attachedFlag = false;
  bool attached() const { return attachedFlag; }
  void attach(int, int, int) { attachedFlag = true; }
  void detach() { attachedFlag = false; }
  void setPeriodHertz(int) {}
  void writeMicroseconds(int pulse) { lastPulse = pulse; ++driveCount; }
};
