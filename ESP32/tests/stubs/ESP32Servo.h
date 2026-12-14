#pragma once
#include "Arduino.h"
extern int driveCount;
struct Servo {
  bool attachedFlag = false;
  bool attached() const { return attachedFlag; }
  void attach(int, int, int) { attachedFlag = true; }
  void detach() { attachedFlag = false; }
  void setPeriodHertz(int) {}
  void write(int) { ++driveCount; }
  void writeMicroseconds(int pulse) { if (pulse != 1500) ++driveCount; }
};
