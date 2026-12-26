#include <cassert>
#include <string>
#define SLAVE_IR_PIN 27
#include "../master/src/main.cpp"

#define LOCAL_RACK 2
#define setup slaveSetup
#define loop slaveLoop
#include "../common/slave_firmware.h"
#undef setup
#undef loop

uint32_t testNow = 0;
int testGpio[40];
int testGas = 0, driveCount = 0, lastPulse = 0;
MockSerial Serial;
MockWifi WiFi;
std::string socketTx[16];

void serialFrame(const std::string& value) {
  for (char byte : value) serialReader.push(byte, handleSerial);
}

void peerFrame(Peer& peer, const std::string& value) {
  for (char byte : value)
    peer.reader.push(byte, [&](char* line) { frame(peer, line); });
}

void slaveFrame(const std::string& value) {
  for (char byte : value) SlaveFW::reader.push(byte, SlaveFW::handle);
}

std::string serialOutput() {
  while (output.count) output.flush();
  std::string text;
  text.swap(Serial.tx);
  return text;
}

bool contains(const std::string& text, const char* value) {
  return text.find(value) != std::string::npos;
}

void testPlannerAndFraming() {
  int valid = 0, transitions = 0, longest = 0;
  constexpr unsigned combinations = 1u << SlaveCount;
  for (unsigned bits = 0; bits < combinations; ++bits) {
    Position positions[MaxRacks + 1]{};
    for (int rack = FirstMobile; rack <= RackCount; ++rack)
      positions[rack] = bits & (1u << (rack - FirstMobile)) ? Position::Opened : Position::Closed;
    bool monotonic = true;
    for (int rack = FirstMobile + 1; rack <= RackCount; ++rack) {
      if (positions[rack - 1] == Position::Opened && positions[rack] == Position::Closed)
        monotonic = false;
    }
    Plan close;
    const char* error = planEndpoints(positions, RackCount, MasterRack, false, close);
    assert((error == nullptr) == monotonic);
    if (error) continue;
    ++valid;
    Plan openOne, openTwo;
    assert(!planEndpoints(positions, RackCount, 1, true, openOne));
    assert(!planEndpoints(positions, RackCount, 2, true, openTwo));
    assert(openOne.count == openTwo.count);
    for (int rack = FirstMobile; rack <= RackCount; ++rack)
      assert(openOne.destination[rack] == openTwo.destination[rack]);
    assert(eq(planEndpoints(positions, RackCount, RackCount + 1, true, openOne), "INVALID_ADDRESS"));

    for (int aisle = 0; aisle <= AisleCount; ++aisle) {
      ++transitions;
      Plan plan;
      assert(!planEndpoints(positions, RackCount, aisle + 1, aisle != 0, plan));
      int changes = 0;
      for (int rack = FirstMobile; rack <= RackCount; ++rack) {
        const auto expected = aisle && rack >= aisle + 1 ? Position::Opened : Position::Closed;
        assert(plan.destination[rack] == expected);
        changes += positions[rack] != expected;
      }
      assert(plan.count == changes);
      if (plan.count > longest) longest = plan.count;
      Position actual[MaxRacks + 1];
      memcpy(actual, positions, sizeof(actual));
      int previous = 0;
      for (int index = 0; index < plan.count; ++index) {
        const int rack = plan.racks[index];
        const bool opening = plan.destination[rack] == Position::Opened;
        assert(rack >= FirstMobile && rack <= RackCount);
        assert(!previous || (opening ? rack < previous : rack > previous));
        assert(actual[rack] != plan.destination[rack]);
        actual[rack] = plan.destination[rack];
        previous = rack;
        Plan check;
        assert(!planEndpoints(actual, RackCount, MasterRack, false, check));
      }
      for (int rack = FirstMobile; rack <= RackCount; ++rack)
        assert(actual[rack] == plan.destination[rack]);
    }
  }
  assert(valid == RackCount && transitions == RackCount * RackCount && longest == SlaveCount);
  Position unknown[MaxRacks + 1]{};
  Plan check;
  assert(eq(planEndpoints(unknown, RackCount, 1, true, check), "POSITION_UNKNOWN"));
  printf("%d racks: %u vectors, %d valid, %d transitions, maximum %d steps\n",
         RackCount, combinations, valid, transitions, longest);
  assert(elapsed(10, UINT32_MAX - 14, 25));
  assert(!elapsed(9, UINT32_MAX - 14, 25));

  LineReader reader;
  int good = 0, bad = 0;
  auto accept = [&](char* line) {
    if (line) { assert(eq(line, "PING")); ++good; }
    else ++bad;
  };
  for (char byte : std::string("PI")) reader.push(byte, accept);
  assert(!good);
  for (char byte : std::string("NG\r\nPING\nPI\rNG\n")) reader.push(byte, accept);
  assert(good == 2 && bad == 1);
  for (char byte : std::string(FrameSize + 4, 'x') + "\nPING\n") reader.push(byte, accept);
  assert(good == 3 && bad == 2);
  reader.push('P', accept);
  reader.reset();
  for (char byte : std::string("PING\n")) reader.push(byte, accept);
  assert(good == 4);
}

void testTelemetry() {
  telemetry(DhtPeriod);
  assert(contains(serialOutput(), "\"dht_warning\":false"));
  dht.temperature = DhtTemperatureWarning;
  telemetry(2 * DhtPeriod);
  assert(contains(serialOutput(), "\"dht_warning\":true"));
  dht.temperature = std::nanf("");
  telemetry(3 * DhtPeriod);
  const auto invalid = serialOutput();
  assert(contains(invalid, "\"temperature\":null"));
  assert(contains(invalid, "\"dht_valid\":false"));
  assert(contains(invalid, "\"dht_warning\":true"));
  uint32_t step = 3;
  auto warns = [&](float temperature, float humidity) {
    dht.temperature = temperature;
    dht.humidity = humidity;
    telemetry(++step * DhtPeriod);
    return contains(serialOutput(), "\"dht_warning\":true");
  };
  assert(warns(33.1f, 50) && warns(34.9f, 50));
  assert(!warns(33, 50) && !warns(34.9f, 79.9f));
  assert(warns(25, 80) && warns(25, 75.1f) && warns(25, 79.9f));
  assert(!warns(25, 75) && !warns(34.9f, 79.9f));
}

void testMotion() {
  MotionController motor;
  motor.begin();
  testGpio[OpenLimit] = testGpio[CloseLimit] = HIGH;
  motor.tick(0);
  assert(eq(motor.start(true, 0), "POSITION_UNKNOWN"));
  testGpio[CloseLimit] = LOW;
  motor.tick(1);
  motor.tick(25);
  assert(!endpoint(motor.limits.stable));
  motor.tick(26);
  assert(motor.limits.stable == Position::Closed);
  assert(!motor.start(true, 26));
  assert(lastPulse == ServoNeutral + ServoSpeed);
  testGpio[CloseLimit] = HIGH;
  testGpio[OpenLimit] = LOW;
  motor.tick(27);
  assert(moving(motor.motion));
  testGpio[OpenLimit] = HIGH;
  motor.tick(28);
  testGpio[OpenLimit] = LOW;
  motor.tick(29);
  motor.tick(54);
  assert(motor.motion == Motion::Idle && motor.limits.stable == Position::Opened);
  const int drives = driveCount;
  assert(!motor.start(true, 54) && driveCount == drives);
  MotionController bootOpened;
  bootOpened.begin();
  bootOpened.tick(0);
  bootOpened.tick(Debounce);
  assert(bootOpened.limits.stable == Position::Opened && bootOpened.motion == Motion::Idle);
  testGpio[CloseLimit] = LOW;
  motor.tick(55);
  assert(eq(motor.fault, "LIMIT_CONFLICT") && !motor.reset());
  testGpio[CloseLimit] = HIGH;
  motor.tick(56);
  motor.tick(81);
  assert(motor.reset());
  assert(!motor.start(false, 81));
  motor.stop();
  assert(motor.motion == Motion::Stopped && eq(motor.start(false, 82), "RECOVERY_REQUIRED"));
  assert(motor.reset());
  assert(!motor.start(false, 82));
  assert(lastPulse == ServoNeutral - ServoSpeed);
  motor.tick(82 + SlaveMotionTimeout);
  assert(eq(motor.fault, "CLOSE_TIMEOUT"));
}

void connectPeer(Peer& peer, int address, int fd) {
  peer = Peer{};
  peer.client.descriptor = fd;
  peer.responseAt = millis();
  peerFrame(peer, "HELLO " + std::to_string(address) + " V2\r\n");
  assert(peer.rack == address && !peer.ready);
  makeId(peer.probe, sizeof(peer.probe));
  peerFrame(peer, std::string("STATE ") + peer.session + " " + peer.probe + " " +
                    std::to_string(address) + " CLOSED,IDLE,-\n");
  assert(peer.ready);
}

void remoteReply(Peer& peer, const std::string& id, const char* kind, const char* value) {
  peerFrame(peer, std::string(kind) + " " + peer.session + " " + id + " " +
                  std::to_string(peer.rack) + " " + value + "\n");
}

void completeReset(const std::string& id) {
  serialFrame("CMD " + id + " 1 RESET\n");
  for (int i = 0; i < SlaveCount; ++i) {
    auto& peer = peers[i];
    const std::string step = controlIds[peer.rack];
    remoteReply(peer, step, "ACK", "RESET");
    remoteReply(peer, step, "STATE", "CLOSED,IDLE,-");
    remoteReply(peer, step, "RESULT", "SUCCESS");
  }
  runSequence(testNow);
  assert(!recoveryRequired() && contains(serialOutput(), ("RESULT " + id + " 1 SUCCESS").c_str()));
}

void probeAll(const char* value) {
  for (int i = 0; i < SlaveCount; ++i) remoteReply(peers[i], peers[i].probe, "STATE", value);
}

// Every Slave reports that it stopped, so the Master leaves Stopping.
void settle() {
  ++testNow;
  probeAll("CLOSED,IDLE,-");
  runSequence(testNow);
  assert(masterState == MasterState::RecoveryRequired);
}

// Below the commissioning lock: OPEN is active and the first Slave has its step.
void startVirtualOpen(const char* id) {
  Position positions[MaxRacks + 1]{};
  assert(!groupState(positions) && !planEndpoints(positions, RackCount, 1, true, plan));
  active.assign(id, 1, "OPEN");
  masterState = MasterState::Executing;
  sequenceAt = testNow;
  stepIndex = 0;
  testNow += PreMotionWarning;
  runSequence(testNow);
  assert(stepId[0]);
}

void testMaster() {
  testGpio[Ir] = testGpio[EstopPin] = HIGH;
  const int drives = driveCount;
  setup();
  serialFrame("HELLO ipc-host\nPING\nCMD missing 1 RESET\n");
  auto replies = serialOutput();
  assert(contains(replies, ("CAP V2 " + std::to_string(RackCount) + " MONITOR").c_str()));
  assert(contains(replies, "ERROR missing 1 SLAVE_OFFLINE"));

  auto& extra = peers[SlaveCount];
  extra.client.descriptor = 12;
  peerFrame(extra, "HELLO " + std::to_string(RackCount + 1) + " V2\n");
  assert(!extra.client.connected() && !extra.rack);
  for (int rack = FirstMobile; rack <= RackCount; ++rack)
    connectPeer(peers[rack - FirstMobile], rack, rack);
  extra.client.descriptor = 12;
  peerFrame(extra, "HELLO 2 V2\n");
  assert(!extra.client.connected() && !extra.rack);
  assert(peerFor(2) == &peers[0]);

  peers[0].position = Position::Opened;
  serialFrame("CMD invalid 1 RESET\n");
  assert(contains(serialOutput(), "ERROR invalid 1 RECOVERY_REQUIRED"));
  peers[0].position = Position::Closed;
  completeReset("reset");
  serialFrame("CMD locked 2 OPEN\nCMD range " + std::to_string(RackCount + 1) + " OPEN\n");
  replies = serialOutput();
  assert(contains(replies, "ERROR locked 2 UNSUPPORTED_ACTION"));
  const int invalidAddress = RackCount < MaxRacks ? RackCount + 1 : 0;
  assert(contains(replies, ("ERROR range " + std::to_string(invalidAddress) + " INVALID_ADDRESS").c_str()));

  // Exercise the controller below the commissioning lock with virtual peers.
  startVirtualOpen("virtual");
  auto& last = peers[SlaveCount - 1];
  const std::string id = stepId;
  assert(!id.empty() && plan.racks[0] == RackCount);
  remoteReply(last, last.probe, "PONG", "V2");
  assert(last.responseAt != testNow);
  peerFrame(last, "RESULT wrong-session " + id + " " + std::to_string(RackCount) + " SUCCESS\n");
  remoteReply(last, "old-id", "RESULT", "SUCCESS");
  remoteReply(last, id, "ACK", "OPEN");
  remoteReply(last, id, "STATE", "OPENED,IDLE,-");
  assert(stepIndex == 0);
  remoteReply(last, id, "RESULT", "SUCCESS");
  runSequence(testNow);
  assert(stepIndex == 1 && stepId[0]);
  peers[0].client.stop();
  MasterNet::loop();
  assert(recoveryRequired() && !active.id[0]);
  assert(contains(serialOutput(), "RESULT virtual 1 FAILED"));
  serialFrame("CMD lost-reset 1 RESET\n");
  assert(contains(serialOutput(), "ERROR lost-reset 1 SLAVE_OFFLINE"));
  assert(driveCount == drives);
}

// Fresh links, no interlock, READY. GPIO 27 is the Master E-stop and the Slave IR in one testGpio array.
void readyCabinet(const std::string& id) {
  testGpio[Ir] = testGpio[EstopPin] = HIGH;
  for (int rack = FirstMobile; rack <= RackCount; ++rack)
    connectPeer(peers[rack - FirstMobile], rack, rack);
  serialFrame("PING\n");
  updateSafety();
  fail("STOPPED");
  settle();
  completeReset(id);
}

void testEstop() {
  static_assert(EstopPin == 27 && MotionLedPin == 32 && AislePins[0] == 19 && AislePins[1] == 21, "Wiring");
  readyCabinet("estop-ready");

  // Pressed while idle.
  testGpio[EstopPin] = LOW;
  updateSafety();
  assert(recoveryRequired() && contains(serialOutput(), "ERROR - 1 ESTOP_ACTIVE"));
  settle();
  serialFrame("CMD estop-held 1 RESET\n");
  assert(contains(serialOutput(), "ERROR estop-held 1 ESTOP_ACTIVE"));
  testGpio[EstopPin] = HIGH;
  updateSafety();
  runSequence(testNow);
  assert(recoveryRequired());
  completeReset("estop-idle");

  // Pressed while a rack is moving: every Slave gets STOP at once.
  startVirtualOpen("estop-run");
  for (auto& tx : socketTx) tx.clear();
  testGpio[EstopPin] = LOW;
  updateSafety();
  assert(!active.id[0] && contains(serialOutput(), "RESULT estop-run 1 FAILED"));
  for (int rack = FirstMobile; rack <= RackCount; ++rack) assert(contains(socketTx[rack], " STOP\n"));

  // Releasing it resumes nothing; motion needs a new RESET.
  for (auto& tx : socketTx) tx.clear();
  testGpio[EstopPin] = HIGH;
  updateSafety();
  settle();
  testNow += PreMotionWarning;
  updateSafety();
  runSequence(testNow);
  assert(recoveryRequired() && !active.id[0]);
  for (const auto& tx : socketTx) assert(tx.empty());
}

std::string presenceLine(int rack, const char* detected) {
  return "{\"type\":\"telemetry\",\"rack_id\":" + std::to_string(rack) +
         ",\"infrared_detected\":" + detected + "}\n";
}

std::string presenceOutput() {
  serialOutput();
  reportPresence();
  return serialOutput();
}

void testSlavePresence() {
  readyCabinet("ir-ready");
  std::string everyClear;
  for (int rack = FirstMobile; rack <= RackCount; ++rack) everyClear += presenceLine(rack, "false");
  assert(presenceOutput().empty());  // STATE without IR is UNKNOWN
  probeAll("CLOSED,IDLE,-,CLEAR");
  assert(presenceOutput() == everyClear);
  assert(presenceOutput().empty());

  for (int i = 0; i < SlaveCount; ++i) {
    auto& peer = peers[i];
    remoteReply(peer, peer.probe, "STATE", "CLOSED,IDLE,-,DETECTED");
    assert(presenceOutput() == presenceLine(peer.rack, "true"));
    remoteReply(peer, peer.probe, "STATE", "CLOSED,IDLE,-,UNKNOWN");
    assert(presenceOutput().empty());
    remoteReply(peer, peer.probe, "STATE", "CLOSED,IDLE,-,CLEAR");
    assert(presenceOutput() == presenceLine(peer.rack, "false"));
  }

  // A reconnected IPC gets every known value; a stale link reports nothing.
  serialFrame("HELLO ipc-host\n");
  assert(presenceOutput() == everyClear);
  testNow += LinkTimeout;
  serialFrame("HELLO ipc-host\n");
  assert(presenceOutput().empty());

  // A person in any aisle stops the rack that is moving, also when another Slave sees them.
  for (int i = 0; i < SlaveCount; ++i) {
    readyCabinet("ir-move" + std::to_string(i));
    startVirtualOpen("ir-run");
    auto& watcher = peers[i];
    if (plan.racks[0] == watcher.rack) {
      const std::string step = stepId;
      remoteReply(watcher, step, "ACK", "OPEN");
      remoteReply(watcher, step, "STATE", "OPENED,IDLE,-,CLEAR");
      remoteReply(watcher, step, "RESULT", "SUCCESS");
      runSequence(testNow);
    }
    assert(stepId[0] && plan.racks[stepIndex] != watcher.rack);
    for (auto& tx : socketTx) tx.clear();
    // Unsolicited: the Master must not wait for its next probe, nor count it as a probe reply.
    const uint32_t answered = watcher.responseAt;
    ++testNow;
    remoteReply(watcher, "-", "STATE", "CLOSED,IDLE,-,DETECTED");
    assert(!active.id[0] && recoveryRequired() && watcher.responseAt == answered);
    assert(contains(serialOutput(), "ERROR ir-run 1 PERSON_DETECTED"));
    for (int rack = FirstMobile; rack <= RackCount; ++rack) assert(contains(socketTx[rack], " STOP\n"));
  }
}

void testSlave() {
  using SlaveFW::motor;
  const int idleDrives = driveCount;
  testGpio[OpenLimit] = HIGH;
  testGpio[CloseLimit] = LOW;
  testGpio[SlaveIrPin] = HIGH;
  slaveSetup();
  slaveLoop();
  testNow += Debounce;
  slaveLoop();
  slaveFrame("HELLO_ACK session handshake 2 V2\nCMD session check 2 PING\n");
  slaveFrame("CMD session early 2 OPEN\n");
  assert(contains(socketTx[4], "ERROR session early 2 RECOVERY_REQUIRED"));
  assert(driveCount == idleDrives);

  // An infrared change is sent at once, one frame per change; a chattering sensor is rate limited.
  auto pushed = [&](int level, uint32_t wait) {
    testNow += wait;
    testGpio[SlaveIrPin] = level;
    socketTx[4].clear();
    slaveLoop();
    slaveLoop();
    return socketTx[4];
  };
  assert(pushed(LOW, Debounce) == "STATE session - 2 CLOSED,IDLE,-,DETECTED\n");
  assert(pushed(LOW, Debounce).empty());
  assert(pushed(HIGH, 0) == "STATE session - 2 CLOSED,IDLE,-,CLEAR\n");
  assert(pushed(LOW, 1).empty());
  assert(pushed(HIGH, Debounce).empty());
  slaveFrame("CMD session check2 2 PING\n");
  slaveFrame("CMD session reset 2 RESET\n");
  slaveFrame("CMD wrong-session wrong 2 OPEN\nCMD session wrong-rack 3 OPEN\n");
  assert(!moving(motor.motion));
  const int drives = driveCount;
  slaveFrame("CMD session motion 2 OPEN\nCMD session motion 2 OPEN\nCMD session motion 2 CLOSE\n");
  assert(driveCount == drives + 1);
  assert(contains(socketTx[4], "DUPLICATE_ID_CONFLICT"));
  slaveFrame("CMD session stop 2 STOP\n");
  assert(motor.motion == Motion::Stopped);
  assert(contains(socketTx[4], "RESULT session motion 2 ABORTED"));
  slaveFrame("CMD session reset2 2 RESET\nCMD session guard 2 OPEN\n");
  assert(moving(motor.motion));
  testGpio[SlaveIrPin] = LOW;
  onSignal();
  testNow += 2;
  Serial.tx.clear();
  slaveLoop();
  assert(contains(Serial.tx, "TRIP PERSON_DETECTED") && contains(Serial.tx, "delta_us=2000\n"));
  assert(eq(motor.fault, "PERSON_DETECTED") && SlaveFW::requiresReset);
  assert(contains(socketTx[4], "RESULT session guard 2 FAILED"));
  slaveFrame("CMD session blocked-reset 2 RESET\n");
  assert(contains(socketTx[4], "ERROR session blocked-reset 2 PERSON_DETECTED"));
  testGpio[SlaveIrPin] = HIGH;
  slaveFrame("CMD session reset3 2 RESET\nCMD session lost 2 OPEN\n");
  assert(moving(motor.motion));
  testNow += LinkTimeout;
  slaveLoop();
  assert(contains(Serial.tx, "TRIP HEARTBEAT_TIMEOUT") && contains(Serial.tx, "delta_us=2502000\n"));
  assert(eq(motor.fault, "HEARTBEAT_TIMEOUT") && SlaveFW::requiresReset);
  // The USB log keeps running without a link: one line per AlivePeriod, not one per loop.
  Serial.tx.clear();
  slaveLoop();
  assert(!contains(Serial.tx, "ALIVE"));
  testNow += AlivePeriod;
  slaveLoop();
  assert(contains(Serial.tx, "ALIVE 2 ms=") && contains(Serial.tx, "FAULT HEARTBEAT_TIMEOUT\n"));
  testNow += ReconnectPeriod;
  slaveLoop();
  slaveFrame("HELLO_ACK new-session handshake2 2 V2\nCMD session lost 2 OPEN\n");
  assert(!moving(motor.motion));
}

int main() {
  testPlannerAndFraming();
  testTelemetry();
  testMotion();
  testMaster();
  testEstop();
  testSlavePresence();
  testSlave();
  puts("Firmware host checks passed");
}
