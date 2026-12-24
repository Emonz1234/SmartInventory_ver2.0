#pragma once
#include "../../common/firmware_protocol.h"

namespace Firmware {
struct Plan {
  int racks[MaxRacks - MasterRack]{};
  Position destination[MaxRacks + 1]{};
  int count = 0;
};

// Rack 1 is fixed. Its access aisle is shared with the first mobile rack.
inline const char* planEndpoints(const Position* current, int last,
                                 int target, bool opening, Plan& plan) {
  constexpr int first = MasterRack + 1;
  plan = Plan{};
  if (target < MasterRack || target > last || first > last || last > MaxRacks)
    return "INVALID_ADDRESS";
  bool openSuffix = false;
  for (int rack = first; rack <= last; ++rack) {
    if (!endpoint(current[rack])) return "POSITION_UNKNOWN";
    if (current[rack] == Position::Opened) openSuffix = true;
    else if (openSuffix) return "RECOVERY_REQUIRED";
    plan.destination[rack] = opening && rack >= target ? Position::Opened : Position::Closed;
  }
  for (int rack = first; rack <= last; ++rack)
    if (current[rack] == Position::Opened && plan.destination[rack] == Position::Closed)
      plan.racks[plan.count++] = rack;
  for (int rack = last; rack >= first; --rack)
    if (current[rack] == Position::Closed && plan.destination[rack] == Position::Opened)
      plan.racks[plan.count++] = rack;
  return nullptr;
}
}
