#pragma once
#include "Arduino.h"
constexpr int WIFI_AP = 1, WIFI_STA = 2, WL_CONNECTED = 3;
struct IPAddress { IPAddress(int, int, int, int) {} };
struct WiFiClient {
  int descriptor = -1;
  bool connected() const { return descriptor >= 0; }
  explicit operator bool() const { return connected(); }
  void setNoDelay(bool) {}
  int fd() const { return descriptor; }
  void stop() { descriptor = -1; }
  int available() const { return 0; }
  int read() const { return -1; }
  bool connect(const IPAddress&, int, int) { descriptor = 4; return true; }
};
struct WiFiServer {
  WiFiClient incoming;
  explicit WiFiServer(int) {}
  void begin() {}
  void setNoDelay(bool) {}
  WiFiClient available() { auto value = incoming; incoming.stop(); return value; }
};
struct MockWifi {
  void mode(int) {}
  void setSleep(bool) {}
  void setAutoReconnect(bool) {}
  void persistent(bool) {}
  int status() const { return WL_CONNECTED; }
  void begin(const char*, const char*) {}
  void softAPConfig(const IPAddress&, const IPAddress&, const IPAddress&) {}
  void softAP(const char*, const char*, int, bool, int) {}
};
extern MockWifi WiFi;
