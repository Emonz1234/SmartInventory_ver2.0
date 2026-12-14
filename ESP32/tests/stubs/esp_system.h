#pragma once
#include <cstdint>
inline uint32_t esp_random() { static uint32_t sequence = 100; return ++sequence; }
