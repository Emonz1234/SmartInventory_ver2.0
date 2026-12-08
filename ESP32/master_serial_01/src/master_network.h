// TCP bridge between the existing IPC serial protocol and rack 2/3.
#pragma once

#include <Arduino.h>
#include <WiFi.h>
#include <cstring>
#include <cstdlib>

#ifndef WIFI_SSID
#define WIFI_SSID "SmartInventory"
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD "12345678"
#endif

// Implemented by the Master firmware. These callbacks keep the network layer
// independent from the cabinet sequence controller.
void onRemoteState(int rack, const char *commandId, const char *remoteState);
void onRemoteError(int rack, const char *code);

namespace MasterNet {
constexpr uint16_t PORT = 3333;
constexpr size_t MAX_LINE = 160;
constexpr uint32_t PING_INTERVAL_MS = 1500;

WiFiServer server(PORT);
WiFiClient clients[2];
int rackFor[2] = {0, 0};
char rx[2][MAX_LINE];
size_t rxLen[2] = {0, 0};
bool overflow[2] = {false, false};
uint32_t nextId = 1;
uint32_t lastPing = 0;

void serialError(int rack, const char *code) {
  Serial.printf("ERROR %d %s\n", rack, code);
}

int slotFor(int rack) {
  if (rack != 2 && rack != 3) return -1;
  for (int i = 0; i < 2; ++i) {
    if (rackFor[i] == rack && clients[i] && clients[i].connected()) return i;
  }
  return -1;
}

bool send(int rack, const char *id, const char *action) {
  const int i = slotFor(rack);
  if (i < 0 || !clients[i] || !clients[i].connected() || rackFor[i] != rack) {
    serialError(rack, "COMMUNICATION_ERROR");
    return false;
  }
  clients[i].printf("CMD %s %d %s\n", id, rack, action);
  return true;
}

bool routeSerial(const char *action, int rack, char *commandIdOut = nullptr,
                 size_t commandIdOutSize = 0) {
  if (rack < 2 || rack > 3) return false;
  char id[24];
  snprintf(id, sizeof(id), "%lu", (unsigned long)nextId++);
  if (commandIdOut != nullptr && commandIdOutSize > 0) {
    snprintf(commandIdOut, commandIdOutSize, "%s", id);
  }
  return send(rack, id, action);
}

void begin() {
  WiFi.mode(WIFI_AP);
  WiFi.setSleep(false);
  IPAddress ip(192, 168, 4, 1);
  IPAddress gateway(192, 168, 4, 1);
  IPAddress mask(255, 255, 255, 0);
  WiFi.softAPConfig(ip, gateway, mask);
  WiFi.softAP(WIFI_SSID, WIFI_PASSWORD, 1, false, 2);
  server.begin();
  server.setNoDelay(true);
}

void acceptClients() {
  WiFiClient incoming = server.available();
  if (!incoming) return;

  for (int i = 0; i < 2; ++i) {
    if (!clients[i] || !clients[i].connected()) {
      // Preserve disconnect reporting if a reconnect arrives before loop() has
      // processed the old socket's closed state.
      if (rackFor[i]) {
        const int lostRack = rackFor[i];
        rackFor[i] = 0;
        serialError(lostRack, "COMMUNICATION_LOST");
        onRemoteError(lostRack, "COMMUNICATION_LOST");
      }
      clients[i] = incoming;
      clients[i].setNoDelay(true);
      rackFor[i] = 0;
      rxLen[i] = 0;
      overflow[i] = false;
      return;
    }
  }
  incoming.stop();
}

void frame(int i, char *line) {
  if (strncmp(line, "HELLO ", 6) == 0) {
    const int rack = atoi(line + 6);
    if (rack != 2 && rack != 3) {
      serialError(0, "INVALID_RACK");
      clients[i].stop();
      return;
    }

    // Only replace an existing connection for the SAME rack. Do not disconnect
    // the other slave merely because it also connected to the Master AP.
    for (int other = 0; other < 2; ++other) {
      if (other != i && clients[other] && clients[other].connected() && rackFor[other] == rack) {
        rackFor[other] = 0; // suppress a false disconnect event for the replaced socket
        clients[other].stop();
      }
    }

    rackFor[i] = rack;
    Serial.printf("STATE %d UNKNOWN\n", rack);

    // Ask the newly connected slave for its real limit-switch state.
    char id[24];
    snprintf(id, sizeof(id), "%lu", (unsigned long)nextId++);
    clients[i].printf("CMD %s %d STATUS\n", id, rack);
    return;
  }

  const int rack = rackFor[i];
  if (!rack) return;

  if (strncmp(line, "ACK ", 4) == 0) {
    char id[40], action[20], extra;
    int rr = 0;
    if (sscanf(line + 4, "%39s %d %19s %c", id, &rr, action, &extra) == 3 && rr == rack) {
      Serial.printf("ACK %s %d\n", action, rack);
    }
    return;
  }

  if (strncmp(line, "STATE ", 6) == 0) {
    char id[40], state[20], extra;
    int rr = 0;
    if (sscanf(line + 6, "%39s %d %19s %c", id, &rr, state, &extra) == 3 && rr == rack) {
      Serial.printf("STATE %d %s\n", rack, state);
      onRemoteState(rack, id, state);
    }
    return;
  }

  if (strncmp(line, "ERROR ", 6) == 0) {
    char id[40], code[40], extra;
    int rr = 0;
    if (sscanf(line + 6, "%39s %d %39s %c", id, &rr, code, &extra) == 3 && rr == rack) {
      Serial.printf("ERROR %d %s\n", rack, code);
      onRemoteError(rack, code);
    }
    return;
  }

  // PONG <rack> is intentionally consumed here; the heartbeat is transport-only.
  if (strncmp(line, "PONG ", 5) == 0) return;
}

void loop() {
  acceptClients();
  const uint32_t now = millis();

  if (now - lastPing >= PING_INTERVAL_MS) {
    lastPing = now;
    for (int i = 0; i < 2; ++i) {
      if (clients[i] && clients[i].connected() && rackFor[i]) {
        char id[24];
        snprintf(id, sizeof(id), "%lu", (unsigned long)nextId++);
        clients[i].printf("CMD %s %d PING\n", id, rackFor[i]);
      }
    }
  }

  for (int i = 0; i < 2; ++i) {
    if (!clients[i] || !clients[i].connected()) {
      if (rackFor[i]) {
        const int lostRack = rackFor[i];
        rackFor[i] = 0;
        serialError(lostRack, "COMMUNICATION_LOST");
        onRemoteError(lostRack, "COMMUNICATION_LOST");
      }
      clients[i].stop();
      rxLen[i] = 0;
      overflow[i] = false;
      continue;
    }

    while (clients[i].available()) {
      const char c = (char)clients[i].read();
      if (c == '\n') {
        if (overflow[i]) {
          serialError(rackFor[i], "INVALID_COMMAND");
        } else {
          rx[i][rxLen[i]] = '\0';
          frame(i, rx[i]);
        }
        rxLen[i] = 0;
        overflow[i] = false;
      } else if (c != '\r' && rxLen[i] < MAX_LINE - 1 && !overflow[i]) {
        rx[i][rxLen[i]++] = c;
      } else {
        overflow[i] = true;
      }
    }
  }
}
} // namespace MasterNet
