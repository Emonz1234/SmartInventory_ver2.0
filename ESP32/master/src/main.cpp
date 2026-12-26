#include <Arduino.h>
#include <DHT.h>
#include <WiFi.h>
#include <cmath>
#include "master_network.h"
#include "sequence_planner.h"

using namespace Firmware;
using namespace MasterNet;

DHT dht(Dht, DHT11);
LineReader serialReader;
History<16> history;
History<8> statusHistory;
Request active;
Plan plan;
Position stepBaseline[MaxRacks + 1]{};
int stepIndex = 0;
char stepId[IdSize]{};
uint32_t sequenceAt = 0, stepAt = 0, ipcAt = 0, gasAt = 0, dhtAt = 0;
enum class MasterState { Initializing, Idle, Executing, Stopping, RecoveryRequired, Recovering };
MasterState masterState = MasterState::Initializing;
uint32_t faultStopAt = 0;
bool stepAck = false, stepState = false, ipcAlive = false, alarmLatched = false;

bool recoveryRequired() { return masterState != MasterState::Idle && masterState != MasterState::Executing; }
const char* interlock = nullptr;
char ipcSession[IdSize]{};
const char* stepError = nullptr;
char remoteError[32]{};
int gasValue = 0;
char controlIds[MaxRacks + 1][IdSize]{};
bool controlAck[MaxRacks + 1]{};
bool controlState[MaxRacks + 1]{};
bool controlDone[MaxRacks + 1]{};

struct SerialOutput {
  char data[32][224];
  unsigned head = 0, count = 0, offset = 0;
  bool overflow = false;
  template<typename... Args>
  void emit(const char* format, Args... args) {
    if (count == 32) { overflow = true; return; }
    snprintf(data[(head + count) % 32], sizeof(data[0]), format, args...);
    ++count;
  }
  void emit(const char* line) { emit("%s", line); }
  void flush() {
    if (!count) return;
    const int available = Serial.availableForWrite();
    if (available <= 0) return;
    const size_t remaining = strlen(data[head]) - offset;
    const size_t amount = remaining < static_cast<size_t>(available) ? remaining : available;
    offset += Serial.write(reinterpret_cast<const uint8_t*>(data[head] + offset), amount);
    if (!data[head][offset]) { head = (head + 1) % 32; --count; offset = 0; }
  }
} output;

bool isMove(const Request& request) { return eq(request.action, "OPEN") || eq(request.action, "CLOSE"); }

const char* display(Position position, Motion motion) {
  if (motion == Motion::Fault || position == Position::Invalid) return "ERROR";
  if (motion != Motion::Idle) return motionName(motion);
  return positionName(position);
}

bool fresh(const Peer* peer) {
  return peer && peer->ready && !elapsed(millis(), peer->responseAt, LinkTimeout);
}

void emitState(const char* id, int rack) {
  const char* state = "UNKNOWN";
  if (rack != MasterRack) {
    auto* peer = peerFor(rack);
    if (fresh(peer)) state = display(peer->position, peer->motion);
  }
  output.emit("STATE %s %d %s\n", id, rack, state);
}

void replay(const Request& request) {
  if (request.accepted) output.emit("ACK %s %d %s\n", request.id, request.rack, request.action);
  if (request.error) output.emit("ERROR %s %d %s\n", request.id, request.rack, request.error);
  if (request.result) output.emit("RESULT %s %d %s\n", request.id, request.rack, request.result);
}

void finish(const char* result, const char* error = nullptr) {
  active.result = result;
  active.error = error;
  if (error) output.emit("ERROR %s %d %s\n", active.id, active.rack, error);
  output.emit("RESULT %s %d %s\n", active.id, active.rack, result);
  history.save(active);
  active = Request{};
  stepId[0] = 0;
}

void stopAll() {
  for (auto& peer : peers) {
    if (!peer.rack || !peer.client.connected()) continue;
    char id[IdSize];
    makeId(id, sizeof(id));
    command(peer, id, "STOP");
  }
}

void fail(const char* code, const char* result = "FAILED") {
  masterState = MasterState::Stopping;
  faultStopAt = millis();
  if (!eq(code, "STOPPED")) alarmLatched = true;
  stopAll();
  if (active.id[0]) finish(result, code);
}

void MasterNet::onLost(int rack, const char* reason) {
  output.emit("STATE - %d UNKNOWN\n", rack);
  output.emit("ERROR - %d %s\n", rack, reason);
  fail(reason);
}

const char* groupState(Position* positions, bool resetting = false) {
  for (int rack = FirstMobile; rack <= RackCount; ++rack) {
    const auto* peer = peerFor(rack);
    if (!fresh(peer)) return "SLAVE_OFFLINE";
    if (peer->presence == Presence::Detected) return "PERSON_DETECTED";
    if (AutomaticMovementEnabled && peer->presence != Presence::Clear) return "GUARD_UNKNOWN";
    const Motion motion = peer->motion;
    const Position position = peer->position;
    if (moving(motion)) return "BUSY";
    if (!resetting && motion != Motion::Idle) return "RECOVERY_REQUIRED";
    if (!endpoint(position)) return "POSITION_UNKNOWN";
    positions[rack] = position;
  }
  return nullptr;
}

void MasterNet::onFrame(Peer& peer, const char* kind, const char* id, const char* value) {
  const bool probed = eq(id, peer.probe);
  // "-" is pushed by the Slave on its own; only a probe reply proves the link is alive.
  if (eq(kind, "STATE") && (probed || (peer.ready && eq(id, "-")))) {
    if (!snapshot(peer, value)) return;
    if (probed) {
      const bool wasReady = peer.ready;
      peer.responseAt = millis();
      peer.ready = true;
      if (!wasReady) emitState("-", peer.rack);
    }
    if (peer.presence == Presence::Detected && active.id[0] && !eq(active.action, "STOP")) {
      fail("PERSON_DETECTED");
      return;
    }
    if (peer.motion == Motion::Fault &&
        (masterState == MasterState::Idle || masterState == MasterState::Executing ||
         masterState == MasterState::Recovering)) {
      output.emit("ERROR - %d %s\n", peer.rack, peer.fault);
      fail(peer.fault);
    }
    return;
  }
  if (eq(id, "-") && eq(kind, "ERROR") && eq(value, "LIMIT_CONFLICT")) {
    output.emit("ERROR - %d LIMIT_CONFLICT\n", peer.rack);
    fail("LIMIT_CONFLICT");
    return;
  }
  if (!active.id[0]) return;
  const bool movement = isMove(active);
  const int rack = peer.rack;
  if (movement) {
    if (stepIndex >= plan.count || plan.racks[stepIndex] != rack || !eq(id, stepId)) return;
  } else if (!controlIds[rack][0] || !eq(id, controlIds[rack]) || controlDone[rack]) return;

  bool& acknowledged = movement ? stepAck : controlAck[rack];
  bool& matchedState = movement ? stepState : controlState[rack];
  const char* verb = movement ? (plan.destination[rack] == Position::Opened ? "OPEN" : "CLOSE") : active.action;
  if (eq(kind, "ACK") && eq(value, verb)) acknowledged = true;
  if (eq(kind, "ERROR") && validId(value) && strlen(value) < sizeof(remoteError)) {
    snprintf(remoteError, sizeof(remoteError), "%s", value);
    stepError = remoteError;
  }
  if (eq(kind, "STATE") && snapshot(peer, value)) {
    matchedState = movement ? peer.motion == Motion::Idle && peer.position == plan.destination[rack]
                   : eq(verb, "RESET") ? peer.motion == Motion::Idle && endpoint(peer.position)
                   : !moving(peer.motion);
    emitState(active.id, rack);
  }
  if (!eq(kind, "RESULT")) return;
  if (!eq(value, "SUCCESS") || !acknowledged || !matchedState) {
    fail(stepError ? stepError : "SEQUENCE_FAILED");
    return;
  }
  if (movement) {
    stepBaseline[rack] = plan.destination[rack];
    ++stepIndex;
    stepId[0] = 0;
  } else controlDone[rack] = true;
}

void updateSafety() {
  const uint32_t now = millis();
  if (elapsed(now, gasAt, GasPeriod)) {
    gasAt = now;
    gasValue = analogRead(Gas);
  }
  const char* danger = EstopPin >= 0 && digitalRead(EstopPin) == LOW ? "ESTOP_ACTIVE" :
                       gasValue >= GasThreshold ? "GAS_ALERT" :
                       digitalRead(Ir) == LOW ? "PERSON_DETECTED" : nullptr;
  const bool idlePresence = danger && eq(danger, "PERSON_DETECTED") && !active.id[0];
  if (danger && danger != interlock && !idlePresence) {
    output.emit("ERROR - %d %s\n", MasterRack, danger);
    fail(danger);
  }
  interlock = danger;
  if (ipcAlive && elapsed(now, ipcAt, IpcLinkTimeout)) {
    ipcAlive = false;
    fail("HEARTBEAT_TIMEOUT");
  }
  if (output.overflow) {
    output.overflow = false;
    ipcAlive = false;
    if (!recoveryRequired() || active.id[0]) fail("COMMUNICATION_LOST");
  }
  const bool faultLed = alarmLatched ? now % FaultLedPeriod < FaultLedPeriod / 2 : recoveryRequired();
  digitalWrite(Led, faultLed ? HIGH : LOW);
  const bool warning = active.id[0] && isMove(active);
  if (MotionLedPin >= 0) {
    const bool flash = (now - sequenceAt) % MotionLedPeriod < MotionLedPeriod / 2;
    digitalWrite(MotionLedPin, warning && flash ? HIGH : LOW);
  }
  digitalWrite(Buzzer, alarmLatched || (interlock && !idlePresence) ||
               (warning && !elapsed(now, sequenceAt, PreMotionBuzzer)) ? HIGH : LOW);
}

void runSequence(uint32_t now) {
  if (!active.id[0]) {
    if (masterState == MasterState::Stopping) {
      bool stopped = true;
      for (int rack = FirstMobile; rack <= RackCount; ++rack) {
        auto* peer = peerFor(rack);
        if (!fresh(peer) || moving(peer->motion) || now - peer->responseAt >= now - faultStopAt) {
          stopped = false;
          break;
        }
      }
      if (stopped || elapsed(now, faultStopAt, StepTimeout)) masterState = MasterState::RecoveryRequired;
    }
    return;
  }
  if (!eq(active.action, "STOP") && (!ipcAlive || interlock)) {
    fail(interlock ? interlock : "HEARTBEAT_TIMEOUT");
    return;
  }
  if (elapsed(now, sequenceAt, SequenceTimeout)) { fail("SEQUENCE_TIMEOUT"); return; }
  if (!isMove(active)) {
    bool complete = true;
    for (int rack = FirstMobile; rack <= RackCount; ++rack) {
      if (controlDone[rack]) continue;
      complete = false;
      if (!controlAck[rack] && elapsed(now, sequenceAt, AckTimeout)) {
        fail("ACK_TIMEOUT");
        return;
      }
    }
    if (!complete && elapsed(now, sequenceAt, StepTimeout)) { fail("STEP_TIMEOUT"); return; }
    if (complete) {
      if (eq(active.action, "RESET")) {
        Position positions[MaxRacks + 1]{};
        const char* error = interlock ? interlock : groupState(positions);
        Plan check;
        if (!error) error = planEndpoints(positions, RackCount, MasterRack, false, check);
        if (error) { fail(error); return; }
        masterState = MasterState::Idle;
        alarmLatched = false;
      } else masterState = MasterState::RecoveryRequired;
      finish("SUCCESS");
    }
    return;
  }
  if (!elapsed(now, sequenceAt, PreMotionWarning)) return;
  if (stepId[0]) {
    const int rack = plan.racks[stepIndex];
    for (int other = FirstMobile; other <= RackCount; ++other) {
      auto* peer = peerFor(other);
      if (!fresh(peer)) { fail("SLAVE_OFFLINE"); return; }
      if (AutomaticMovementEnabled && peer->presence != Presence::Clear) {
        fail(peer->presence == Presence::Detected ? "PERSON_DETECTED" : "GUARD_UNKNOWN");
        return;
      }
      if (other == rack) continue;
      if (peer->motion != Motion::Idle ||
          peer->position != stepBaseline[other]) {
        fail("POSITION_CHANGED");
        return;
      }
    }
    if (stepId[0] && elapsed(now, stepAt, !stepAck ? AckTimeout : StepTimeout))
      fail(!stepAck ? "ACK_TIMEOUT" : "STEP_TIMEOUT");
    return;
  }
  Position positions[MaxRacks + 1]{};
  const char* error = interlock ? interlock : groupState(positions);
  if (error) { fail(error); return; }
  for (int rack = FirstMobile; stepIndex && rack <= RackCount; ++rack) {
    if (positions[rack] != stepBaseline[rack]) { fail("POSITION_CHANGED"); return; }
  }
  Plan remaining;
  error = planEndpoints(positions, RackCount, active.rack, eq(active.action, "OPEN"), remaining);
  if (error || remaining.count != plan.count - stepIndex) {
    fail(error ? error : "SEQUENCE_FAILED");
    return;
  }
  for (int rack = FirstMobile; rack <= RackCount; ++rack) {
    if (remaining.destination[rack] != plan.destination[rack]) { fail("SEQUENCE_FAILED"); return; }
  }
  for (int index = 0; index < remaining.count; ++index) {
    if (remaining.racks[index] != plan.racks[stepIndex + index]) { fail("SEQUENCE_FAILED"); return; }
  }
  if (!remaining.count) {
    masterState = MasterState::Idle;
    finish("SUCCESS");
    return;
  }

  const int rack = plan.racks[stepIndex];
  const bool opening = plan.destination[rack] == Position::Opened;
  memcpy(stepBaseline, positions, sizeof(stepBaseline));
  stepAt = now;
  stepAck = false;
  stepState = false;
  stepError = nullptr;
  makeId(stepId, sizeof(stepId));
  if (!command(*peerFor(rack), stepId, opening ? "OPEN" : "CLOSE")) fail("COMMUNICATION_LOST");
}

void handleSerial(char* line) {
  if (line && eq(line, "PING")) {
    ipcAt = millis();
    ipcAlive = ipcSession[0];
    output.emit("PONG\n");
    output.emit("CAP V2 %d %s %08lx%08lx %s\n", RackCount,
                AutomaticMovementEnabled ? "CABINET" : "MONITOR",
                (unsigned long)boot[0], (unsigned long)boot[1],
                recoveryRequired() ? "RECOVERY_REQUIRED" : "READY");
    return;
  }
  if (line && strncmp(line, "HELLO ", 6) == 0 && validId(line + 6)) {
    if (ipcSession[0] && !eq(ipcSession, line + 6)) {
      ipcAlive = false;
      fail("COMMUNICATION_LOST", "ABORTED");
    }
    snprintf(ipcSession, sizeof(ipcSession), "%s", line + 6);
    for (auto& peer : peers) peer.reported = Presence::Unknown;
    return;
  }
  const char* fields[4];
  if (!split(line, fields, 4) || !eq(fields[0], "CMD") ||
      !validId(fields[1]) || strlen(fields[3]) >= sizeof(Request::action)) {
    output.emit("ERROR - 0 INVALID_FRAME\n");
    return;
  }
  const char* id = fields[1];
  const int rack = rackNumber(fields[2]);
  const char* action = fields[3];
  const Request* prior = eq(active.id, id) ? &active : history.find(id);
  if (!prior) prior = statusHistory.find(id);
  if (prior) {
    if (prior->matches(rack, action)) {
      if (prior->accepted && eq(action, "STATUS")) {
        output.emit("ACK %s %d STATUS\n", id, rack);
        emitState(id, rack);
        output.emit("RESULT %s %d SUCCESS\n", id, rack);
      } else replay(*prior);
    }
    else {
      output.emit("ERROR %s %d DUPLICATE_ID_CONFLICT\n", id, rack);
      output.emit("RESULT %s %d REJECTED\n", id, rack);
    }
    if (rack == MasterRack && eq(action, "STOP") && !eq(active.action, "STOP"))
      fail("STOPPED", "ABORTED");
    return;
  }
  Request request;
  request.assign(id, rack, action);
  const bool stop = eq(action, "STOP"), reset = eq(action, "RESET"), status = eq(action, "STATUS");
  Position positions[MaxRacks + 1]{};
  if (!rack || rack > RackCount) request.error = "INVALID_ADDRESS";
  else if (!isMove(request) && !stop && !reset && !status) request.error = "UNSUPPORTED_ACTION";
  else if ((reset || stop) && rack != MasterRack) request.error = "INVALID_ADDRESS";
  else if (!status && !stop && !ipcAlive) request.error = "HEARTBEAT_TIMEOUT";
  else if (!status && !stop && active.id[0]) request.error = "BUSY";
  else if (isMove(request) && !AutomaticMovementEnabled) request.error = "UNSUPPORTED_ACTION";
  else if ((isMove(request) || reset) && interlock) request.error = interlock;
  else if (isMove(request) && recoveryRequired()) request.error = "RECOVERY_REQUIRED";
  else if (isMove(request) || reset) {
    request.error = groupState(positions, reset);
    if (!request.error && masterState == MasterState::Stopping) request.error = "BUSY";
    Plan check;
    if (!request.error)
      request.error = planEndpoints(positions, RackCount, rack, isMove(request) && eq(action, "OPEN"),
                                    isMove(request) ? plan : check);
  }
  if (request.error || status) {
    request.accepted = !request.error;
    request.result = request.error ? "REJECTED" : "SUCCESS";
    if (status) statusHistory.save(request);
    else history.save(request);
    if (status && !request.error) {
      output.emit("ACK %s %d STATUS\n", id, rack);
      emitState(id, rack);
      output.emit("RESULT %s %d SUCCESS\n", id, rack);
    } else replay(request);
    return;
  }
  if (stop) {
    masterState = MasterState::Stopping;
    if (active.id[0]) finish("ABORTED", "STOPPED");
  }
  active = request;
  active.accepted = true;
  replay(active);
  sequenceAt = millis();
  stepIndex = 0;
  stepError = nullptr;
  if (isMove(active)) {
    masterState = MasterState::Executing;
    return;
  }
  if (reset) masterState = MasterState::Recovering;
  bool offline = false;
  for (int remote = FirstMobile; remote <= RackCount; ++remote) {
    controlAck[remote] = controlState[remote] = controlDone[remote] = false;
    auto* peer = peerFor(remote);
    if (!peer) { offline = true; continue; }
    makeId(controlIds[remote], sizeof(controlIds[remote]));
    if (!command(*peer, controlIds[remote], action)) offline = true;
  }
  if (offline) fail("SLAVE_OFFLINE");
}

void updateLighting() {
  Position positions[MaxRacks + 1]{};
  Plan check;
  const bool uncertain = recoveryRequired() || active.id[0] || groupState(positions) ||
                         planEndpoints(positions, RackCount, MasterRack, false, check);
  for (int aisle = 0; aisle < AisleCount; ++aisle) {
    if (AislePins[aisle] < 0) continue;
    const int left = aisle + MasterRack;
    const bool open = positions[left] != Position::Opened && positions[left + 1] == Position::Opened;
    digitalWrite(AislePins[aisle], uncertain || open ? HIGH : LOW);
  }
}

void telemetry(uint32_t now) {
  if (active.id[0] || output.count >= 24 || !elapsed(now, dhtAt, DhtPeriod)) return;
  dhtAt = now;
  const float humidity = dht.readHumidity();
  const float temperature = dht.readTemperature();
  const bool valid = std::isfinite(humidity) && std::isfinite(temperature);
  // Between the two levels, and while the DHT fails, each warning keeps its last state.
  static bool hot = false, humid = false;
  if (valid) {
    hot = temperature >= DhtTemperatureWarning || (hot && temperature > DhtTemperatureClear);
    humid = humidity >= DhtHumidityWarning || (humid && humidity > DhtHumidityClear);
  }
  const bool dhtWarning = hot || humid;
  char tempText[24] = "null", humidityText[24] = "null";
  if (valid) {
    snprintf(tempText, sizeof(tempText), "%.1f", temperature);
    snprintf(humidityText, sizeof(humidityText), "%.1f", humidity);
  }
  output.emit("{\"type\":\"telemetry\",\"rack_id\":1,\"temperature\":%s,\"humidity\":%s,"
              "\"gas\":%d,\"gas_alert\":%s,\"infrared_detected\":%s,\"dht_valid\":%s,\"dht_warning\":%s}\n",
              tempText, humidityText, gasValue,
              gasValue >= GasThreshold ? "true" : "false",
              digitalRead(Ir) == LOW ? "true" : "false", valid ? "true" : "false", dhtWarning ? "true" : "false");
}

// Rack 1 telemetry never covers the Slave sensors. Also runs during a sequence.
void reportPresence() {
  for (auto& peer : peers) {
    if (output.count >= 24) return;
    if (!fresh(&peer) || peer.presence == Presence::Unknown || peer.presence == peer.reported) continue;
    peer.reported = peer.presence;
    output.emit("{\"type\":\"telemetry\",\"rack_id\":%d,\"infrared_detected\":%s}\n",
                peer.rack, peer.presence == Presence::Detected ? "true" : "false");
  }
}

void setup() {
  Serial.begin(115200, SERIAL_8N1);
  pinMode(Led, OUTPUT);
  if (EstopPin >= 0) pinMode(EstopPin, INPUT_PULLUP);
  if (MotionLedPin >= 0) pinMode(MotionLedPin, OUTPUT);
  for (int aisle = 0; aisle < AisleCount; ++aisle) {
    if (AislePins[aisle] >= 0) pinMode(AislePins[aisle], OUTPUT);
  }
  pinMode(Buzzer, OUTPUT);
  pinMode(Gas, INPUT);
  pinMode(Ir, INPUT_PULLUP);
  analogReadResolution(12);
  gasValue = analogRead(Gas);
  dht.begin();
  MasterNet::begin();
  masterState = MasterState::RecoveryRequired;
}

void loop() {
  updateSafety();
  MasterNet::loop();
  for (int budget = 0; budget < RxBudget && Serial.available(); ++budget)
    serialReader.push(Serial.read(), handleSerial);
  updateSafety();
  runSequence(millis());
  updateLighting();
  reportPresence();
  telemetry(millis());
  output.flush();
}
