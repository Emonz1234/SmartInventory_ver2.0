#include <Arduino.h>
#include <ESP32Servo.h>
#include <DHT.h>
#include <cstring>
#include <cstdlib>
#include <cmath>
#include <esp_system.h>
#include <WiFi.h>

// Keep the AP credentials in this single Master configuration block.
#define WIFI_SSID "SmartInventory"
#define WIFI_PASSWORD "12345678"
void onRemoteState(int rack, const char* commandId, const char* remoteState);
void onRemoteError(int rack, const char* code);
#include "master_network.h"

// =====================================================
// 1. PIN CONFIGURATION
// =====================================================
constexpr int SERVO_PIN    = 13;
constexpr int LIMIT_OPEN   = 32;
constexpr int LIMIT_CLOSE  = 33;
constexpr int LED_RED      = 26;
// GPIO35 is input-only on the classic ESP32. Keep the alarm output on GPIO25.
constexpr int BUZZER_PIN   = 25;
constexpr int MQ2_PIN      = 34;
constexpr int DHT_PIN      = 18;
constexpr int IR_PIN       = 23;

// Most LM393 IR obstacle modules output LOW when detecting an object/person.
// Change to HIGH if your specific module uses active-HIGH output.
constexpr int IR_ACTIVE_LEVEL = LOW;

constexpr int OPEN_PWM       = 1300;
constexpr int STOP_PWM       = 1500;
constexpr int CLOSE_PWM      = 1700;
constexpr int MQ2_THRESHOLD  = 2000;

constexpr unsigned long MOVE_TIMEOUT       = 5000;
constexpr unsigned long MQ2_SAMPLE_MS      = 100;
constexpr unsigned long DHT_SAMPLE_MS      = 2000;

constexpr int LOCAL_RACK = 1;

// =====================================================
// 2. DEVICES
// =====================================================
Servo servo;
DHT dht(DHT_PIN, DHT11);

// =====================================================
// 3. SYSTEM STATE
// =====================================================
enum RackState {
  UNKNOWN,
  CLOSED,
  OPENING,
  OPENED,
  CLOSING,
  STOPPED,
  ERROR
};

RackState state = UNKNOWN;
const char* fault = nullptr;

unsigned long motionStarted = 0;
unsigned long sensorRead = 0;
unsigned long mq2LastRead = 0;

int mq2 = 0;
float temperature = 0.0f;
float humidity = 0.0f;

bool dhtValid = false;

// Sequence controller: only one cabinet may move at a time.
constexpr unsigned long SEQUENCE_STEP_TIMEOUT_MS = 9000;
struct SequenceControl {
  bool active = false;
  bool opening = true;
  int targetRack = 0;
  int racks[3] = {0, 0, 0};
  uint8_t count = 0;
  uint8_t index = 0;
  unsigned long stepStartedAt = 0;
  char expectedRemoteId[40] = "";
};
SequenceControl sequence;

void failSequence(const char* reason, int rack, bool sendStop);
void sequenceStepComplete(int rack, const char* reachedState);
void startNextSequenceStep();

char line[64];
size_t lineLength = 0;
bool overflow = false;

// =====================================================
// 4. RESET DIAGNOSTICS
// =====================================================
const char* resetReasonText(esp_reset_reason_t reason) {
  switch (reason) {
    case ESP_RST_POWERON:
      return "POWER_ON";
    case ESP_RST_EXT:
      return "EXTERNAL";
    case ESP_RST_SW:
      return "SOFTWARE";
    case ESP_RST_PANIC:
      return "PANIC";
    case ESP_RST_INT_WDT:
      return "INT_WDT";
    case ESP_RST_TASK_WDT:
      return "TASK_WDT";
    case ESP_RST_WDT:
      return "WDT";
    case ESP_RST_DEEPSLEEP:
      return "DEEPSLEEP";
    case ESP_RST_BROWNOUT:
      return "BROWNOUT";
    case ESP_RST_SDIO:
      return "SDIO";
    default:
      return "OTHER";
  }
}

// =====================================================
// 5. SERIAL PROTOCOL
// =====================================================
const char* stateText() {
  static const char* names[] = {
    "UNKNOWN",
    "CLOSED",
    "OPENING",
    "OPENED",
    "CLOSING",
    "STOPPED",
    "ERROR"
  };

  return names[state];
}

void emitState() {
  Serial.printf(
    "STATE %d %s\n",
    LOCAL_RACK,
    stateText()
  );
}

void setState(RackState next) {
  state = next;
  emitState();
}

void reportError(int rack, const char* code) {
  Serial.printf("ERROR %d %s\n", rack, code);
}

void stopServo() {
  servo.writeMicroseconds(STOP_PWM);
}

// =====================================================
// 5A. SEQUENTIAL CABINET CONTROL
// OPEN 1: rack 3 -> rack 2 -> rack 1
// OPEN 2: rack 3 -> rack 2
// OPEN 3: rack 3 only
// CLOSE reverses the corresponding order.
// =====================================================
int sequenceCurrentRack() {
  if (!sequence.active || sequence.index >= sequence.count) return 0;
  return sequence.racks[sequence.index];
}

bool sequenceContainsRack(int rack) {
  if (!sequence.active) return false;
  for (uint8_t i = 0; i < sequence.count; ++i) {
    if (sequence.racks[i] == rack) return true;
  }
  return false;
}

void failSequence(const char* reason, int rack, bool sendStop) {
  if (!sequence.active) return;

  const int target = sequence.targetRack;
  const int current = sequenceCurrentRack();
  sequence.active = false; // Set inactive before sending STOP to prevent callback recursion.

  if (sendStop && (current == 2 || current == 3)) {
    MasterNet::routeSerial("STOP", current);
  }
  if (current == LOCAL_RACK && (state == OPENING || state == CLOSING)) {
    stopServo();
    if (state != ERROR && fault == nullptr) setState(STOPPED);
  }

  Serial.printf("SEQUENCE_FAILED target=%d step=%d reason=%s\n",
                target, rack, reason ? reason : "UNKNOWN");
  reportError(target, "SEQUENCE_FAILED");
}

void sequenceStepComplete(int rack, const char* reachedState) {
  if (!sequence.active || sequenceCurrentRack() != rack || reachedState == nullptr) return;

  const char* expected = sequence.opening ? "OPENED" : "CLOSED";
  if (strcmp(reachedState, expected) == 0) {
    ++sequence.index;
    if (sequence.index >= sequence.count) {
      sequence.active = false;
      return;
    }
    startNextSequenceStep();
    return;
  }

  if (strcmp(reachedState, "ERROR") == 0) {
    failSequence("RACK_ERROR", rack, false);
  }
}

void startNextSequenceStep() {
  if (!sequence.active) return;
  if (sequence.index >= sequence.count) {
    sequence.active = false;
    return;
  }

  const int rack = sequenceCurrentRack();
  const char* action = sequence.opening ? "OPEN" : "CLOSE";
  sequence.stepStartedAt = millis();
  sequence.expectedRemoteId[0] = '\0';

  if (fault != nullptr || state == ERROR) {
    failSequence(fault ? fault : "MASTER_ERROR", rack, false);
    return;
  }

  if (rack == LOCAL_RACK) {
    if (state == OPENING || state == CLOSING) {
      failSequence("BUSY", rack, false);
      return;
    }

    const int targetLimit = sequence.opening ? LIMIT_OPEN : LIMIT_CLOSE;
    if (digitalRead(targetLimit) == LOW) {
      setState(sequence.opening ? OPENED : CLOSED);
      sequenceStepComplete(rack, stateText());
      return;
    }

    motionStarted = millis();
    setState(sequence.opening ? OPENING : CLOSING);
    servo.writeMicroseconds(sequence.opening ? OPEN_PWM : CLOSE_PWM);
    return;
  }

  if (!MasterNet::routeSerial(action, rack, sequence.expectedRemoteId,
                              sizeof(sequence.expectedRemoteId))) {
    failSequence("COMMUNICATION_ERROR", rack, false);
  }
}

void beginSequence(bool opening, int targetRack) {
  if (sequence.active) {
    reportError(targetRack, "BUSY");
    return;
  }
  if (fault != nullptr || state == ERROR) {
    reportError(targetRack, fault ? fault : "MASTER_ERROR");
    return;
  }

  sequence.active = true;
  sequence.opening = opening;
  sequence.targetRack = targetRack;
  sequence.index = 0;
  sequence.count = 0;

  if (targetRack == 1) {
    const int openOrder[] = {3, 2, 1};
    const int closeOrder[] = {1, 2, 3};
    const int* order = opening ? openOrder : closeOrder;
    sequence.count = 3;
    for (uint8_t i = 0; i < sequence.count; ++i) sequence.racks[i] = order[i];
  } else if (targetRack == 2) {
    const int openOrder[] = {3, 2};
    const int closeOrder[] = {2, 3};
    const int* order = opening ? openOrder : closeOrder;
    sequence.count = 2;
    for (uint8_t i = 0; i < sequence.count; ++i) sequence.racks[i] = order[i];
  } else if (targetRack == 3) {
    sequence.racks[0] = 3;
    sequence.count = 1;
  } else {
    sequence.active = false;
    reportError(targetRack, "INVALID_RACK");
    return;
  }

  // Preserve the existing IPC acknowledgement contract for the requested target.
  Serial.printf("ACK %s %d\n", opening ? "OPEN" : "CLOSE", targetRack);
  startNextSequenceStep();
}

void abortSequence() {
  if (!sequence.active) return;
  const int current = sequenceCurrentRack();
  sequence.active = false;
  if (current == 2 || current == 3) {
    MasterNet::routeSerial("STOP", current);
  } else if (current == LOCAL_RACK) {
    stopServo();
    if (state != ERROR && fault == nullptr) setState(STOPPED);
  }
}

void onRemoteState(int rack, const char* commandId, const char* remoteState) {
  if (!sequence.active || sequenceCurrentRack() != rack || remoteState == nullptr) return;
  if (strcmp(remoteState, "ERROR") == 0) {
    failSequence("RACK_ERROR", rack, false);
    return;
  }
  // Ignore delayed state frames from previous commands or reconnect-time STATUS.
  if (sequence.expectedRemoteId[0] == '\0' || commandId == nullptr ||
      strcmp(commandId, sequence.expectedRemoteId) != 0) return;
  sequenceStepComplete(rack, remoteState);
}

void onRemoteError(int rack, const char* code) {
  if (!sequence.active || !sequenceContainsRack(rack)) return;
  failSequence(code ? code : "REMOTE_ERROR", rack, false);
}

void checkSequenceTimeout() {
  if (!sequence.active) return;
  if (millis() - sequence.stepStartedAt >= SEQUENCE_STEP_TIMEOUT_MS) {
    failSequence("SEQUENCE_STEP_TIMEOUT", sequenceCurrentRack(), true);
  }
}

// =====================================================
// 6. MQ2 SENSOR
// =====================================================
void updateMQ2(bool force = false) {
  unsigned long now = millis();

  if (force || now - mq2LastRead >= MQ2_SAMPLE_MS) {
    mq2LastRead = now;
    mq2 = analogRead(MQ2_PIN);
  }
}

// =====================================================
// 7. SAFETY
// =====================================================
const char* hazard() {
  bool openLimitActive =
    digitalRead(LIMIT_OPEN) == LOW;

  bool closeLimitActive =
    digitalRead(LIMIT_CLOSE) == LOW;

  if (openLimitActive && closeLimitActive) {
    return "LIMIT_CONFLICT";
  }

  if (mq2 >= MQ2_THRESHOLD) {
    return "SMOKE_ALARM";
  }

  // Safety interlock: stop cabinet movement when a person is detected.
  if (digitalRead(IR_PIN) == IR_ACTIVE_LEVEL) {
    return "PERSON_DETECTED";
  }

  return nullptr;
}

void latchError(const char* code) {
  stopServo();

  bool changed =
    state != ERROR ||
    fault == nullptr ||
    strcmp(fault, code) != 0;

  fault = code;
  state = ERROR;

  digitalWrite(LED_RED, HIGH);
  digitalWrite(BUZZER_PIN, HIGH);

  if (changed) {
    reportError(LOCAL_RACK, code);
    emitState();
  }

  if (sequence.active) {
    const int activeRack = sequenceCurrentRack();
    failSequence(code, activeRack, activeRack == 2 || activeRack == 3);
  }
}

void checkSafety(bool forceMq2 = false) {
  updateMQ2(forceMq2);

  const char* danger = hazard();

  if (danger != nullptr) {
    latchError(danger);
  }
}

// =====================================================
// 8. POSITION AND MOTION
// =====================================================
RackState positionState() {
  bool openLimitActive =
    digitalRead(LIMIT_OPEN) == LOW;

  bool closeLimitActive =
    digitalRead(LIMIT_CLOSE) == LOW;

  if (openLimitActive && closeLimitActive) {
    return ERROR;
  }

  if (openLimitActive) {
    return OPENED;
  }

  if (closeLimitActive) {
    return CLOSED;
  }

  return UNKNOWN;
}

void updateMotion() {
  if (state != OPENING && state != CLOSING) {
    return;
  }

  bool opening = (state == OPENING);

  int activeLimit =
    opening ? LIMIT_OPEN : LIMIT_CLOSE;

  if (digitalRead(activeLimit) == LOW) {
    stopServo();
    setState(opening ? OPENED : CLOSED);
    sequenceStepComplete(LOCAL_RACK, stateText());
    return;
  }

  if (millis() - motionStarted >= MOVE_TIMEOUT) {
    latchError(
      opening ? "OPEN_TIMEOUT" : "CLOSE_TIMEOUT"
    );
  }
}

// =====================================================
// 9. SERIAL COMMAND HANDLER
// Commands: PING, STATUS, OPEN, CLOSE, STOP, RESET
// =====================================================
void processCommand(char* input) {
  char* save = nullptr;
  char* command = strtok_r(input, " \t\r", &save);
  if (command == nullptr) return;

  char* id = strtok_r(nullptr, " \t\r", &save);
  if (strcmp(command, "PING") == 0 && id == nullptr) {
    Serial.println("PONG");
    return;
  }

  char* end = nullptr;
  long rack = id ? strtol(id, &end, 10) : 0;
  if (id == nullptr || *id == '\0' || end == id || *end != '\0' ||
      rack < 1 || rack > 3 || strtok_r(nullptr, " \t\r", &save) != nullptr) {
    reportError(0, "INVALID_COMMAND");
    return;
  }

  const bool opening = strcmp(command, "OPEN") == 0;
  const bool closing = strcmp(command, "CLOSE") == 0;
  const bool stopping = strcmp(command, "STOP") == 0;
  const bool resetting = strcmp(command, "RESET") == 0;
  const bool status = strcmp(command, "STATUS") == 0;
  if (!opening && !closing && !stopping && !resetting && !status) {
    reportError((int)rack, "INVALID_COMMAND");
    return;
  }

  if (status) {
    if (rack == LOCAL_RACK) {
      Serial.printf("STATUS %d %s %d %d %d\n", LOCAL_RACK, stateText(),
                    digitalRead(LIMIT_OPEN) == LOW,
                    digitalRead(LIMIT_CLOSE) == LOW, mq2);
      if (fault != nullptr) reportError(LOCAL_RACK, fault);
    } else {
      MasterNet::routeSerial("STATUS", (int)rack);
    }
    return;
  }

  if (stopping) {
    if (sequence.active) {
      abortSequence();
      Serial.printf("ACK STOP %ld\n", rack);
      return;
    }
    if (rack == 2 || rack == 3) {
      MasterNet::routeSerial("STOP", (int)rack);
      return;
    }
    Serial.printf("ACK STOP %ld\n", rack);
    stopServo();
    setState(fault != nullptr ? ERROR : STOPPED);
    return;
  }

  if (resetting) {
    if (sequence.active) {
      reportError((int)rack, "BUSY");
      return;
    }
    if (rack == 2 || rack == 3) {
      MasterNet::routeSerial("RESET", (int)rack);
      return;
    }

    Serial.printf("ACK RESET %ld\n", rack);
    stopServo();
    checkSafety(true);
    const char* danger = hazard();
    if (danger != nullptr) {
      latchError(danger);
      return;
    }
    fault = nullptr;
    digitalWrite(LED_RED, LOW);
    digitalWrite(BUZZER_PIN, LOW);
    setState(positionState());
    return;
  }

  // Every movement command is gated by the Master safety interlock, including
  // commands addressed to remote slaves.
  checkSafety();
  if (fault != nullptr || state == ERROR) {
    reportError((int)rack, fault ? fault : "MASTER_ERROR");
    return;
  }
  if (sequence.active) {
    reportError((int)rack, "BUSY");
    return;
  }

  if (rack == 1 || rack == 2) {
    beginSequence(opening, (int)rack);
    return;
  }

  // Rack 3 remains directly addressable for maintenance/diagnostics.
  MasterNet::routeSerial(command, (int)rack);
}

// =====================================================
// 10. SERIAL INPUT
// =====================================================
void handleSerial() {
  // Bound serial work to preserve safety responsiveness.
  for (
    int budget = 0;
    budget < 64 && Serial.available();
    ++budget
  ) {
    char c = (char)Serial.read();

    if (c == '\n') {
      if (overflow) {
        reportError(0, "INVALID_COMMAND");
      } else {
        line[lineLength] = '\0';
        processCommand(line);
      }

      lineLength = 0;
      overflow = false;
    } else if (c == '\0') {
      overflow = true;
    } else if (
      lineLength < sizeof(line) - 1 &&
      !overflow
    ) {
      line[lineLength++] = c;
    } else {
      overflow = true;
    }
  }
}

// =====================================================
// 11. DHT11 AND TELEMETRY
// =====================================================
void updateSensorsAndTelemetry() {
  unsigned long now = millis();

  // Sample telemetry on a fixed interval regardless of cabinet motion state so
  // the IPC always receives the latest environment packet.
  if (now - sensorRead >= DHT_SAMPLE_MS) {
    sensorRead = now;

    const float rawHumidity = dht.readHumidity();
    const float rawTemperature = dht.readTemperature();

    dhtValid = !isnan(rawTemperature) && !isnan(rawHumidity);

    if (!dhtValid) {
      temperature = 0.0f;
      humidity = 0.0f;
      Serial.printf(
        "{\"type\":\"telemetry\","
        "\"rack_id\":%d,"
        "\"temperature\":0.0,"
        "\"humidity\":0.0,"
        "\"gas\":%d,"
        "\"gas_alert\":%s,"
        "\"infrared_detected\":%s,"
        "\"dht_valid\":false}\n",
        LOCAL_RACK,
        mq2,
        mq2 >= MQ2_THRESHOLD ? "true" : "false",
        digitalRead(IR_PIN) == IR_ACTIVE_LEVEL ? "true" : "false"
      );
      return;
    }

    temperature = rawTemperature;
    humidity = rawHumidity;

    Serial.printf(
      "{\"type\":\"telemetry\","
      "\"rack_id\":%d,"
      "\"temperature\":%.1f,"
      "\"humidity\":%.1f,"
      "\"gas\":%d,"
      "\"gas_alert\":%s,"
      "\"infrared_detected\":%s,"
      "\"dht_valid\":true}\n",
      LOCAL_RACK,
      temperature,
      humidity,
      mq2,
      mq2 >= MQ2_THRESHOLD ? "true" : "false",
      digitalRead(IR_PIN) == IR_ACTIVE_LEVEL ? "true" : "false"
    );
  }
}

// =====================================================
// 12. SETUP
// =====================================================
void setup() {
  Serial.begin(115200);
  MasterNet::begin();

  Serial.printf(
    "BOOT reset_reason=%s code=%d\n",
    resetReasonText(esp_reset_reason()),
    (int)esp_reset_reason()
  );

  pinMode(LIMIT_OPEN, INPUT_PULLUP);
  pinMode(LIMIT_CLOSE, INPUT_PULLUP);

  pinMode(LED_RED, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(MQ2_PIN, INPUT);
  pinMode(IR_PIN, INPUT_PULLUP);

  digitalWrite(LED_RED, LOW);
  digitalWrite(BUZZER_PIN, LOW);

  analogReadResolution(12);

  // Servo initialization
  servo.setPeriodHertz(50);
  servo.attach(SERVO_PIN, 500, 2500);
  stopServo();

  // Sensors (LCD removed)
  dht.begin();

  state = positionState();
  sensorRead = millis() - DHT_SAMPLE_MS;

  // Initial safety check with a fresh MQ-2 reading.
  checkSafety(true);

  emitState();

  Serial.println("READY");
  Serial.println("IR interlock enabled on GPIO23");
}

// =====================================================
// 13. MAIN LOOP
// =====================================================
void loop() {
  MasterNet::loop();
  checkSafety();
  updateMotion();

  handleSerial();

  checkSafety();
  updateMotion();

  updateSensorsAndTelemetry();
  checkSequenceTimeout();
}
