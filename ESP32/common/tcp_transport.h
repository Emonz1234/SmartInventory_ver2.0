#pragma once
#include <WiFi.h>
#include <lwip/sockets.h>
#include "firmware_protocol.h"

namespace Firmware {
// One bounded attempt. A partial frame invalidates the connection.
inline bool sendTcp(WiFiClient& client, const char* line) {
  const size_t length = strlen(line);
  if (client.fd() >= 0 && send(client.fd(), line, length, MSG_DONTWAIT) == static_cast<int>(length))
    return true;
  client.stop();
  return false;
}
}
