#pragma once
#include "../../common/firmware_protocol.h"

namespace MasterConfig {
using namespace Firmware;
constexpr int RackCount = RACK_COUNT;
constexpr int FirstMobile = MasterRack + 1;
constexpr int SlaveCount = RackCount - MasterRack;
constexpr int AisleCount = SlaveCount;
static_assert(RackCount >= FirstMobile && RackCount <= MaxRacks, "Unsupported cabinet size");

// Both cabinet sizes use the same commissioning lock.
constexpr bool AutomaticMovementEnabled = false;

// Wired for three racks; -1 is unassigned. Index 0 is the aisle after Rack 1.
constexpr int AislePins[MaxRacks - MasterRack] = {19, 21, -1, -1, -1};
// NO contact to GND, LOW while pressed. The separate NC contact cuts the servo supply.
constexpr int EstopPin = 27;
constexpr int MotionLedPin = 32;
constexpr uint32_t MotionLedPeriod = 1000;
constexpr uint32_t FaultLedPeriod = 500;
// Warning on and off levels, the same as ENVIRONMENT_LIMITS on the Server.
constexpr float DhtTemperatureWarning = 35.0f, DhtTemperatureClear = 33.0f;
constexpr float DhtHumidityWarning = 80.0f, DhtHumidityClear = 75.0f;
constexpr uint32_t PreMotionWarning = 1000;
constexpr uint32_t PreMotionBuzzer = 500;
constexpr uint32_t SequenceTimeout = SlaveCount * StepTimeout + PreMotionWarning + 2000;
static_assert(!AutomaticMovementEnabled || EstopPin >= 0, "Configure and verify E-stop first");
}  // namespace MasterConfig
