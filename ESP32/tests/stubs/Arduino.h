#pragma once
#include <cstdint>
#include <cstdio>
#include <cstddef>
#include <cstring>
#include <string>

constexpr int LOW = 0, HIGH = 1, INPUT = 0, INPUT_PULLUP = 2, OUTPUT = 3, SERIAL_8N1 = 0, FALLING = 2;
#define IRAM_ATTR
extern uint32_t testNow;
extern int testGpio[40];
extern int testGas;
inline uint32_t millis() { return testNow; }
inline uint32_t micros() { return testNow * 1000; }
inline int digitalPinToInterrupt(int pin) { return pin; }
inline void attachInterrupt(int, void (*)(), int) {}
inline int digitalRead(int pin) { return testGpio[pin]; }
inline void digitalWrite(int pin, int value) { testGpio[pin] = value; }
inline int analogRead(int) { return testGas; }
inline void pinMode(int, int) {}
inline void analogReadResolution(int) {}
struct MockSerial {
  std::string tx;
  void begin(int, int = SERIAL_8N1) {}
  template<typename... Args>
  void printf(const char* format, Args... args) {
    char text[160];
    snprintf(text, sizeof(text), format, args...);
    tx += text;
  }
  int available() { return 0; }
  int read() { return -1; }
  int availableForWrite() { return 64; }
  size_t write(const uint8_t* data, size_t size) {
    tx.append(reinterpret_cast<const char*>(data), size);
    return size;
  }
};
extern MockSerial Serial;
