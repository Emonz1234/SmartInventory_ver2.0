#pragma once
#include "motion_controller.h"
#include "tcp_transport.h"

static_assert(LOCAL_RACK >= 2 && LOCAL_RACK <= Firmware::MaxRacks, "Invalid Slave address");

namespace SlaveFW {
using namespace Firmware;
WiFiClient client;
MotionController motor;
LineReader reader;
History<12> history;
Request active;
char session[IdSize]{};
uint32_t lastHeartbeat = 0, reconnectAt = 0, aliveAt = 0, presenceAt = 0;
bool requiresReset = true, sentDetected = false;

void emit(const char* kind, const char* id, const char* value) {
  if (!session[0] || !client.connected()) return;
  char line[FrameSize];
  snprintf(line, sizeof(line), "%s %s %s %d %s\n", kind, session, id, LOCAL_RACK, value);
  sendTcp(client, line);
}

bool personDetected() {
  return SlaveIrPin >= 0 && digitalRead(SlaveIrPin) == LOW;
}

void state(const char* id) {
  char value[64];
  snprintf(value, sizeof(value), "%s,%s,%s,%s", positionName(motor.limits.stable),
           motionName(motor.motion), motor.fault ? motor.fault : "-",
           SlaveIrPin < 0 ? "UNKNOWN" : personDetected() ? "DETECTED" : "CLEAR");
  emit("STATE", id, value);
}

void reply(const Request& request) {
  if (request.accepted) emit("ACK", request.id, request.action);
  if (request.error) emit("ERROR", request.id, request.error);
  if (!request.result || eq(request.result, "SUCCESS")) state(request.id);
  if (request.result) emit("RESULT", request.id, request.result);
}

void finishActive(const char* result, const char* error) {
  active.result = result;
  active.error = error;
  history.save(active);
  if (error) emit("ERROR", active.id, error);
  state(active.id);
  emit("RESULT", active.id, result);
  active = Request{};
}

void handle(char* line) {
  const char* fields[5];
  if (!split(line, fields, 5) || !validId(fields[1]) ||
      !validId(fields[2]) || rackNumber(fields[3]) != LOCAL_RACK) {
    emit("ERROR", "-", "INVALID_FRAME");
    return;
  }
  const char* id = fields[2];
  const char* action = fields[4];
  if (!session[0]) {
    if (eq(fields[0], "HELLO_ACK") && eq(action, "V2")) {
      snprintf(session, sizeof(session), "%s", fields[1]);
      lastHeartbeat = millis();
      history = History<12>{};
    }
    return;
  }
  if (!eq(fields[0], "CMD") || !eq(fields[1], session)) return;
  if (eq(action, "PING")) {
    lastHeartbeat = millis();
    emit("PONG", id, "V2");
    return;
  }
  if (eq(action, "STATUS")) {
    state(id);
    return;
  }
  const Request* prior = eq(active.id, id) ? &active : history.find(id);
  if (prior) {
    if (prior->matches(LOCAL_RACK, action)) reply(*prior);
    else {
      emit("ERROR", id, "DUPLICATE_ID_CONFLICT");
      emit("RESULT", id, "REJECTED");
    }
    if (eq(action, "STOP") && !requiresReset) {
      motor.stop();
      requiresReset = true;
      if (active.id[0]) finishActive("ABORTED", "STOPPED");
    }
    return;
  }
  Request request;
  request.assign(id, LOCAL_RACK, action);
  const uint32_t now = millis();
  motor.tick(now);
  if (eq(action, "STOP")) {
    motor.stop();
    requiresReset = true;
    if (active.id[0]) finishActive("ABORTED", "STOPPED");
  } else if (eq(action, "RESET")) {
    if (personDetected()) request.error = "PERSON_DETECTED";
    else if (active.id[0] || !motor.reset())
      request.error = motor.fault ? motor.fault : "RECOVERY_REQUIRED";
    else requiresReset = false;
  } else if (eq(action, "OPEN") || eq(action, "CLOSE")) {
    request.error = active.id[0] ? "BUSY" :
                    requiresReset ? "RECOVERY_REQUIRED" :
                    personDetected() ? "PERSON_DETECTED" : motor.start(eq(action, "OPEN"), now);
  } else {
    request.error = "UNSUPPORTED_ACTION";
  }
  if (!request.error && moving(motor.motion)) {
    active = request;
    active.accepted = true;
    reply(active);
    return;
  }
  request.accepted = !request.error;
  request.result = request.error ? "REJECTED" : "SUCCESS";
  history.save(request);
  reply(request);
}

void setup() {
  Serial.begin(115200);
  motor.begin();
  if (SlaveIrPin >= 0) {
    pinMode(SlaveIrPin, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(SlaveIrPin), onSignal, FALLING);
  }
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  WiFi.persistent(false);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  reconnectAt = millis() - ReconnectPeriod;
}

void loop() {
  const uint32_t now = millis();
  const char* oldFault = motor.fault;
  const bool connected = client.connected();
  if (!connected || elapsed(now, lastHeartbeat, LinkTimeout)) {
    if (active.id[0]) motor.latch(connected ? "HEARTBEAT_TIMEOUT" : "COMMUNICATION_LOST",
                                 micros() - (now - lastHeartbeat) * 1000);
    requiresReset = true;
    client.stop();
    session[0] = 0;
    reader.reset();
  }
  if (moving(motor.motion) && personDetected()) {
    motor.latch("PERSON_DETECTED", signalUs);
    requiresReset = true;
  }
  motor.tick(now);
  if (active.id[0] && !moving(motor.motion))
    finishActive(motor.fault ? "FAILED" : "SUCCESS", motor.fault);
  else if (motor.fault && oldFault != motor.fault) {
    emit("ERROR", "-", motor.fault);
    state("-");
  }
  if (elapsed(now, aliveAt, AlivePeriod)) {
    aliveAt = now;
    Serial.printf("ALIVE %d ms=%lu %s %s %s\n", LOCAL_RACK, (unsigned long)now, positionName(motor.limits.stable),
                  motionName(motor.motion), motor.fault ? motor.fault : "-");
  }
  if (!client.connected()) {
    if (elapsed(now, reconnectAt, ReconnectPeriod) && WiFi.status() == WL_CONNECTED) {
      reconnectAt = now;
      if (client.connect(IPAddress(MasterIp[0], MasterIp[1], MasterIp[2], MasterIp[3]), Port, ConnectTimeout)) {
        client.setNoDelay(true);
        lastHeartbeat = millis();
        char hello[24];
        snprintf(hello, sizeof(hello), "HELLO %d V2\n", LOCAL_RACK);
        sendTcp(client, hello);
      }
    }
    return;
  }
  // Do not wait for the next probe: another rack may be moving. Debounce limits a chattering sensor.
  const bool detected = personDetected();
  if (session[0] && detected != sentDetected && elapsed(now, presenceAt, Debounce)) {
    sentDetected = detected;
    presenceAt = now;
    state("-");
  }
  for (int budget = 0; budget < RxBudget && client.available(); ++budget)
    reader.push(client.read(), handle);
}
}

void setup() { SlaveFW::setup(); }
void loop() { SlaveFW::loop(); }
