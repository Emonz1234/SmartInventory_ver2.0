#pragma once

#include <Arduino.h>
#include <ESP32Servo.h>
#include <WiFi.h>
#include <cstring>
#include <cstdlib>

#ifndef WIFI_SSID
#define WIFI_SSID "SmartInventory"
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD "12345678"
#endif
#ifndef LOCAL_RACK
#error "Set LOCAL_RACK to 2 or 3 in the PlatformIO environment"
#endif

namespace SlaveFW {
constexpr uint8_t SERVO_PIN = 13;
constexpr uint8_t LIMIT_OPEN = 32;
constexpr uint8_t LIMIT_CLOSE = 33;
constexpr int OPEN_ANGLE = 100;
constexpr int CLOSE_ANGLE = 10;
constexpr uint32_t MOVE_TIMEOUT_MS = 7000;
constexpr uint32_t HEARTBEAT_TIMEOUT_MS = 6000;
constexpr uint32_t RECONNECT_INTERVAL_MS = 3000;
constexpr size_t MAX_FRAME_LEN = 160;

WiFiClient client;
Servo servo;

enum State : uint8_t {
  UNKNOWN,
  CLOSED,
  OPENING,
  OPENED,
  CLOSING,
  STOPPED,
  ERROR
};

State state = UNKNOWN;
const char* fault = nullptr;
uint32_t moveAt = 0;
uint32_t lastMasterAt = 0;
uint32_t lastReconnectAt = 0;
char rx[MAX_FRAME_LEN];
size_t rxLen = 0;
bool rxOverflow = false;
char lastId[40] = "";
char motionId[40] = "";
char lastReply[MAX_FRAME_LEN] = "";

const char* name(State s) {
  static const char* names[] = {
    "UNKNOWN", "CLOSED", "OPENING", "OPENED", "CLOSING", "STOPPED", "ERROR"
  };
  return names[(uint8_t)s];
}

bool openOn() { return digitalRead(LIMIT_OPEN) == LOW; }
bool closeOn() { return digitalRead(LIMIT_CLOSE) == LOW; }

void stopServo() {
  if (servo.attached()) servo.detach();
}

void sendLine(const char* line) {
  if (client && client.connected()) {
    client.print(line);
    client.print('\n');
  }
}

void emitState(const char* id) {
  char out[MAX_FRAME_LEN];
  snprintf(out, sizeof(out), "STATE %s %d %s", id, LOCAL_RACK, name(state));
  sendLine(out);
}

void sendError(const char* id, const char* code) {
  char out[MAX_FRAME_LEN];
  snprintf(out, sizeof(out), "ERROR %s %d %s", id, LOCAL_RACK, code);
  sendLine(out);
}

void latch(const char* code, const char* id) {
  const bool changed = state != ERROR || fault == nullptr || strcmp(fault, code) != 0;
  stopServo();
  fault = code;
  state = ERROR;
  if (changed) {
    sendError(id, code);
    emitState(id);
  }
}

State physical() {
  if (openOn() && closeOn()) return ERROR;
  if (openOn()) return OPENED;
  if (closeOn()) return CLOSED;
  return UNKNOWN;
}

void updateMotion() {
  const char* activeId = motionId[0] ? motionId : (lastId[0] ? lastId : "0");
  if (openOn() && closeOn()) {
    latch("LIMIT_CONFLICT", activeId);
    return;
  }
  if (state != OPENING && state != CLOSING) return;

  if (state == OPENING && openOn()) {
    stopServo();
    state = OPENED;
    emitState(activeId);
    motionId[0] = '\0';
    return;
  }
  if (state == CLOSING && closeOn()) {
    stopServo();
    state = CLOSED;
    emitState(activeId);
    motionId[0] = '\0';
    return;
  }

  if (millis() - moveAt >= MOVE_TIMEOUT_MS) {
    latch(state == OPENING ? "OPEN_TIMEOUT" : "CLOSE_TIMEOUT", activeId);
  }
}

void rememberReply(const char* id, const char* reply) {
  snprintf(lastId, sizeof(lastId), "%s", id);
  snprintf(lastReply, sizeof(lastReply), "%s", reply);
}

void acknowledge(const char* id, const char* action) {
  char out[MAX_FRAME_LEN];
  snprintf(out, sizeof(out), "ACK %s %d %s", id, LOCAL_RACK, action);
  rememberReply(id, out);
  sendLine(out);
}

void handle(const char* line) {
  char id[40], action[20], extra;
  int rack = 0;
  if (sscanf(line, "CMD %39s %d %19s %c", id, &rack, action, &extra) != 3 || rack != LOCAL_RACK) {
    sendError("0", "INVALID_COMMAND");
    return;
  }

  lastMasterAt = millis();
  if (strcmp(action, "PING") == 0) {
    char out[32];
    snprintf(out, sizeof(out), "PONG %d", LOCAL_RACK);
    sendLine(out);
    return;
  }

  // Duplicate command IDs are idempotent: never start the same movement twice.
  if (strcmp(id, lastId) == 0 && lastReply[0]) {
    sendLine(lastReply);
    return;
  }

  if (strcmp(action, "STATUS") == 0) {
    if (openOn() && closeOn()) {
      latch("LIMIT_CONFLICT", id);
    } else if (state != OPENING && state != CLOSING && state != ERROR) {
      state = physical();
    }
    char out[MAX_FRAME_LEN];
    snprintf(out, sizeof(out), "STATE %s %d %s", id, LOCAL_RACK, name(state));
    rememberReply(id, out);
    sendLine(out);
    return;
  }

  if (strcmp(action, "STOP") == 0) {
    stopServo();
    motionId[0] = '\0';
    if (state != ERROR) state = STOPPED;
    acknowledge(id, "STOP");
    emitState(id);
    return;
  }

  if (strcmp(action, "RESET") == 0) {
    stopServo();
    motionId[0] = '\0';
    if (openOn() && closeOn()) {
      latch("LIMIT_CONFLICT", id);
      return;
    }
    fault = nullptr;
    state = physical();
    acknowledge(id, "RESET");
    emitState(id);
    return;
  }

  const bool opening = strcmp(action, "OPEN") == 0;
  const bool closing = strcmp(action, "CLOSE") == 0;
  if (!opening && !closing) {
    sendError(id, "INVALID_COMMAND");
    return;
  }

  if (openOn() && closeOn()) {
    latch("LIMIT_CONFLICT", id);
    return;
  }
  if (fault != nullptr || state == ERROR) {
    sendError(id, fault ? fault : "RACK_ERROR");
    return;
  }
  if (state == OPENING || state == CLOSING) {
    sendError(id, "BUSY");
    return;
  }

  if ((opening && openOn()) || (closing && closeOn())) {
    state = opening ? OPENED : CLOSED;
    acknowledge(id, action);
    emitState(id);
    return;
  }

  acknowledge(id, action);
  snprintf(motionId, sizeof(motionId), "%s", id);
  state = opening ? OPENING : CLOSING;
  moveAt = millis();
  emitState(id);
  servo.setPeriodHertz(50);
  servo.attach(SERVO_PIN, 500, 2400);
  servo.write(opening ? OPEN_ANGLE : CLOSE_ANGLE);
}

void setup() {
  pinMode(LIMIT_OPEN, INPUT_PULLUP);
  pinMode(LIMIT_CLOSE, INPUT_PULLUP);
  state = physical();

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  WiFi.persistent(false);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastReconnectAt = millis();
}

void loop() {
  const uint32_t now = millis();
  updateMotion();

  // Detect a lost heartbeat even when the TCP client has already disconnected.
  if ((state == OPENING || state == CLOSING) &&
      now - lastMasterAt > HEARTBEAT_TIMEOUT_MS) {
    latch("COMMUNICATION_LOST", motionId[0] ? motionId : (lastId[0] ? lastId : "0"));
  }

  if (!client.connected()) {
    client.stop();
    if (now - lastReconnectAt >= RECONNECT_INTERVAL_MS) {
      lastReconnectAt = now;
      if (WiFi.status() == WL_CONNECTED) {
        IPAddress masterIP(192, 168, 4, 1);
        if (client.connect(masterIP, 3333, 500)) {
          client.setNoDelay(true);
          lastMasterAt = now;
          char hello[40];
          snprintf(hello, sizeof(hello), "HELLO %d", LOCAL_RACK);
          sendLine(hello);
        }
      } else {
        WiFi.reconnect();
      }
    }
  } else {
    while (client.available()) {
      const char c = (char)client.read();
      if (c == '\n') {
        if (rxOverflow) {
          sendError("0", "INVALID_COMMAND");
        } else {
          rx[rxLen] = '\0';
          handle(rx);
        }
        rxLen = 0;
        rxOverflow = false;
      } else if (c != '\r' && rxLen < MAX_FRAME_LEN - 1 && !rxOverflow) {
        rx[rxLen++] = c;
      } else {
        rxOverflow = true;
      }
    }
  }

  delay(1);
}
} // namespace SlaveFW

void setup() { SlaveFW::setup(); }
void loop() { SlaveFW::loop(); }
