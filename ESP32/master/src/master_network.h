#pragma once
#include "../../common/tcp_transport.h"
#include <esp_system.h>
#include "master_config.h"

namespace MasterNet {
using namespace MasterConfig;
WiFiServer server(Port);
enum class Presence { Unknown, Clear, Detected };
struct Peer {
  WiFiClient client;
  LineReader reader;
  int rack = 0;
  char session[32]{};
  char probe[IdSize]{};
  uint32_t responseAt = 0, probeAt = 0;
  bool ready = false;
  Position position = Position::Unknown;
  Motion motion = Motion::Idle;
  Presence presence = Presence::Unknown;
  Presence reported = Presence::Unknown;  // last value sent to the IPC
  char fault[32]{};
};
// Leave one slot for a connection awaiting registration.
Peer peers[SlaveCount + 1];
uint32_t boot[2];
uint32_t counter = 0;

void makeId(char* id, size_t size) {
  snprintf(id, size, "%08lx%08lx-%08lx", (unsigned long)boot[0],
           (unsigned long)boot[1], (unsigned long)++counter);
}

Peer* peerFor(int rack) {
  for (auto& peer : peers) if (peer.rack == rack && peer.client.connected()) return &peer;
  return nullptr;
}

bool command(Peer& peer, const char* id, const char* action) {
  char line[FrameSize];
  snprintf(line, sizeof(line), "CMD %s %s %d %s\n", peer.session, id, peer.rack, action);
  return sendTcp(peer.client, line);
}

void begin() {
  WiFi.mode(WIFI_AP);
  WiFi.setSleep(false);
  const IPAddress ip(MasterIp[0], MasterIp[1], MasterIp[2], MasterIp[3]);
  WiFi.softAPConfig(ip, ip, IPAddress(255, 255, 255, 0));
  WiFi.softAP(WIFI_SSID, WIFI_PASSWORD, 1, false, RackCount);
  boot[0] = esp_random();
  boot[1] = esp_random();
  server.begin();
  server.setNoDelay(true);
}

bool snapshot(Peer& peer, const char* text) {
  char position[12], motion[12], fault[32], presence[12], extra;
  int consumed = 0;
  if (sscanf(text, "%11[^,],%11[^,],%31[A-Z0-9_-]%n", position, motion, fault, &consumed) != 3)
    return false;
  Presence guard = Presence::Unknown;
  if (text[consumed]) {
    if (sscanf(text + consumed, ",%11[A-Z]%c", presence, &extra) != 1) return false;
    if (eq(presence, "CLEAR")) guard = Presence::Clear;
    else if (eq(presence, "DETECTED")) guard = Presence::Detected;
    else if (!eq(presence, "UNKNOWN")) return false;
  }
  int p = 0, m = 0;
  while (p <= 3 && !eq(position, positionName(static_cast<Position>(p)))) ++p;
  while (m <= 4 && !eq(motion, motionName(static_cast<Motion>(m)))) ++m;
  if (p > 3 || m > 4 || ((m == 4) == eq(fault, "-"))) return false;
  peer.presence = guard;
  peer.position = static_cast<Position>(p);
  peer.motion = static_cast<Motion>(m);
  snprintf(peer.fault, sizeof(peer.fault), "%s", fault);
  return true;
}

void onFrame(Peer& peer, const char* kind, const char* id, const char* value);
void onLost(int rack, const char* reason);

void frame(Peer& peer, char* line) {
  if (!peer.rack) {
    const char* fields[3];
    if (!split(line, fields, 3) || !eq(fields[0], "HELLO") || !eq(fields[2], "V2")) {
      peer.client.stop();
      return;
    }
    const int rack = rackNumber(fields[1]);
    if (rack <= MasterRack || rack > RackCount || peerFor(rack)) {
      sendTcp(peer.client, "ERROR DUPLICATE_OR_INVALID_ADDRESS\n");
      peer.client.stop();
      return;
    }
    peer.rack = rack;
    char id[32], reply[FrameSize];
    makeId(id, sizeof(id));
    snprintf(peer.session, sizeof(peer.session), "%08lx%08lx%08lx",
             (unsigned long)boot[0], (unsigned long)boot[1], (unsigned long)counter);
    snprintf(reply, sizeof(reply), "HELLO_ACK %s %s %d V2\n", peer.session, id, rack);
    sendTcp(peer.client, reply);
    peer.probeAt = millis() - Heartbeat;
    return;
  }
  const char* fields[5];
  if (!split(line, fields, 5) || !eq(fields[1], peer.session) || rackNumber(fields[3]) != peer.rack ||
      (!validId(fields[2]) && !eq(fields[2], "-"))) return;
  onFrame(peer, fields[0], fields[2], fields[4]);
}

void loop() {
  for (auto& peer : peers) {
    const uint32_t now = millis();
    if (!peer.client.connected() || elapsed(now, peer.responseAt, LinkTimeout)) {
      const int lost = peer.rack;
      const bool timeout = peer.client.connected();
      peer.client.stop();
      peer = Peer{};
      if (lost) onLost(lost, timeout ? "HEARTBEAT_TIMEOUT" : "COMMUNICATION_LOST");
      continue;
    }
    for (int budget = 0; budget < RxBudget && peer.client.available(); ++budget)
      peer.reader.push(peer.client.read(), [&](char* line) { frame(peer, line); });
    if (peer.rack && elapsed(now, peer.probeAt, Heartbeat)) {
      peer.probeAt = now;
      makeId(peer.probe, sizeof(peer.probe));
      command(peer, peer.probe, "PING");
      command(peer, peer.probe, "STATUS");
    }
  }
  WiFiClient incoming = server.available();
  if (!incoming) return;
  for (auto& peer : peers) {
    if (!peer.client && !peer.rack) {
      peer.client = incoming;
      peer.client.setNoDelay(true);
      peer.responseAt = millis();
      return;
    }
  }
  incoming.stop();
}
}
