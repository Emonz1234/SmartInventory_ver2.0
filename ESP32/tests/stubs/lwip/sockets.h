#pragma once
#include <string>
constexpr int MSG_DONTWAIT = 1;
extern std::string socketTx[16];
inline int send(int fd, const char* data, size_t length, int) {
  socketTx[fd].append(data, length);
  return static_cast<int>(length);
}
