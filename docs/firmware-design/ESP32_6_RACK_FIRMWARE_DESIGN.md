# Firmware Design Review: 1 Cabinet / 6 Rack Architecture

## Document status

This document is a design review of the firmware that actually exists in the repository, not a rewrite of the control logic. It explicitly distinguishes between:

- [IMPLEMENTED] – evidenced by source code, configuration, or tests in this repository.
- [NOT IMPLEMENTED] – not represented in the current firmware or code paths.
- [NEEDS VERIFICATION] – requires hardware inspection or product specification confirmation.
- [DESIGN ASSUMPTION] – a target-state proposal that may be valid for the 6-rack architecture but is not yet proven by repository evidence.

The review is grounded in the current repository files:

- `ESP32/README_FIRMWARE.md`
- `ESP32/master_serial_01/src/main.cpp`
- `ESP32/master_serial_01/src/master_network.h`
- `ESP32/common/slave_firmware.h`
- `ipc_core/adapters.py`
- `tests/test_esp32_commands.py`

## 1. Executive summary

The repository currently contains a 3-rack experimental firmware set rather than a validated 6-rack production design.

- The master firmware is implemented as a single ESP32 master at `LOCAL_RACK = 1` in `ESP32/master_serial_01/src/main.cpp`.
- The slave firmware is implemented as a shared Wi-Fi slave for rack 2 and rack 3, with a required `LOCAL_RACK` of 2 or 3 in `ESP32/common/slave_firmware.h`.
- The master network layer only accepts and manages racks 2 and 3 in `ESP32/master_serial_01/src/master_network.h`.
- The sequential sequence controller explicitly reorders rack motion as `{3, 2, 1}` for `OPEN 1` and `{3, 2}` for `OPEN 2` in the same master firmware file.
- This behavior matches a 3-rack trial configuration, and it conflicts with the target architecture in which rack 1 is fixed and acts as the master node, not a moving rack.

Therefore, the correct design position is:

- The repository implements a validated 3-rack experiment with a fixed local rack 1 and a Wi-Fi master/slave split for racks 2 and 3.
- The target 6-rack architecture is a future design and should be treated as a separate specification, not as an extension of the current validated firmware without additional product-level confirmation.

## 2. Current repository evidence and the target gap

### 2.1 Firmware currently present

| Area | Evidence | Status |
|---|---|---|
| Master firmware project | `ESP32/master_serial_01/src/main.cpp` | [IMPLEMENTED] |
| Shared slave firmware | `ESP32/common/slave_firmware.h` | [IMPLEMENTED] |
| Wi-Fi master network bridge | `ESP32/master_serial_01/src/master_network.h` | [IMPLEMENTED] |
| Serial/Wi-Fi protocol plus validation | `ipc_core/adapters.py`, `tests/test_esp32_commands.py` | [IMPLEMENTED] |
| Explicit 3-rack sequence rules | `ESP32/README_FIRMWARE.md`, `main.cpp` `beginSequence()` | [IMPLEMENTED] |
| Target design for 6 racks in a single cabinet | Not represented in firmware or source | [NOT IMPLEMENTED] |
| Rack 1 fixed master-only role | Conflicts with current sequence logic | [DESIGN ASSUMPTION] |

### 2.2 Architecture mismatch between current behavior and target requirement

The target requirement says rack 1 is fixed and is the master node. The current firmware still uses a local servo and a rack motion sequence that includes rack 1 in control logic.

Evidence in `ESP32/master_serial_01/src/main.cpp`:

- `constexpr int LOCAL_RACK = 1;`
- `beginSequence()` includes `if (targetRack == 1) { const int openOrder[] = {3, 2, 1}; ... }`
- `startNextSequenceStep()` checks whether the current rack is `LOCAL_RACK` and then drives the local servo with `servo.writeMicroseconds(...);`
- `updateMotion()` calls `servo.writeMicroseconds` for the local rack when `state == OPENING || state == CLOSING`

This is concrete evidence that the current implementation still allows the master rack to move under the old 3-rack sequence logic.

## 3. Hardware and topology analysis

### 3.1 Device roles in the current repo

The repository clearly distinguishes the devices into a master and Wi-Fi slave pair.

| Device role | Implementation | Evidence | Status |
|---|---|---|---|
| Master | Serial-over-USB to IPC, local motion logic, safety monitoring, AP | `ESP32/master_serial_01/src/main.cpp` | [IMPLEMENTED] |
| Slave 2 | Wi-Fi STA controller for rack 2 | `ESP32/slave_wifi_02` + `common/slave_firmware.h` | [IMPLEMENTED] |
| Slave 3 | Wi-Fi STA controller for rack 3 | `ESP32/slave_wifi_03` + `common/slave_firmware.h` | [IMPLEMENTED] |
| Rack 4, 5, 6 | No firmware project, no mapping, no motion states | repository scan | [NOT IMPLEMENTED] |

The README also states the exact 3-rack sequence explicitly:

> `OPEN 1` -> rack 3 -> rack 2 -> rack 1
>
> `OPEN 2` -> rack 3 -> rack 2

Source: `ESP32/README_FIRMWARE.md`.

### 3.2 Current rack identity model

The code uses a small integer address model with only 1, 2, and 3 mapped to active hardware units.

Evidence:

- `main.cpp`: `constexpr int LOCAL_RACK = 1;`
- `main.cpp`: `beginSequence()` accepts only 1, 2, or 3 as valid target rack values.
- `master_network.h`: `slotFor(int rack)` returns a valid slot only when `rack == 2 || rack == 3`.
- `slave_firmware.h`: `#ifndef LOCAL_RACK` requires `LOCAL_RACK` to be set to 2 or 3 in the PlatformIO environment.

This means the current firmware is not a generic 6-rack controller; it is a 3-rack controller with a single local rack and only two remote slave rack IDs.

### 3.3 Current hardware configuration

| Parameter | Current code value | Evidence | Status |
|---|---|---|---|
| Master local rack ID | 1 | `ESP32/master_serial_01/src/main.cpp` | [IMPLEMENTED] |
| Remote rack IDs | 2, 3 | `master_network.h` and `slave_firmware.h` | [IMPLEMENTED] |
| Servo GPIO | 13 | `main.cpp` and `slave_firmware.h` | [IMPLEMENTED] |
| Open limit switch GPIO | 32 | `main.cpp` and `slave_firmware.h` | [IMPLEMENTED] |
| Close limit switch GPIO | 33 | `main.cpp` and `slave_firmware.h` | [IMPLEMENTED] |
| LED alarm GPIO | 26 | `main.cpp` | [IMPLEMENTED] |
| Buzzer GPIO | 25 | `main.cpp` | [IMPLEMENTED] |
| MQ-2 analog input | 34 | `main.cpp` | [IMPLEMENTED] |
| IR safety input | 23 | `main.cpp` | [IMPLEMENTED] |
| Serial baud | 115200 | `main.cpp` `Serial.begin(115200);` | [IMPLEMENTED] |
| Wi-Fi SSID | `SmartInventory` | `main.cpp` / `slave_firmware.h` | [IMPLEMENTED] |
| Wi-Fi password | `12345678` | `main.cpp` / `slave_firmware.h` | [IMPLEMENTED] |
| AP IP | `192.168.4.1` | `master_network.h` | [IMPLEMENTED] |
| TCP port | 3333 | `master_network.h` | [IMPLEMENTED] |
| Command timeout | 5 s local motion, 9 s sequence step timeout | `main.cpp` | [IMPLEMENTED] |
| Servo pulse values | OPEN=1300, STOP=1500, CLOSE=1700 | `main.cpp` | [IMPLEMENTED] |
| Safety threshold | MQ2 raw ADC >= 2000 | `main.cpp` | [IMPLEMENTED] |

The code also states the following hardware assumptions in `ESP32/README_FIRMWARE.md`:

- SG90 servo on each ESP32
- active-low limit switches
- master safety inputs use IR and MQ-2 analog gas sensor
- 5V power supply per servo

This is current implementation evidence, not a validated 6-rack target bill of materials.

## 4. Rack 1 fixed-role analysis

This is the most important design issue because the target specification explicitly says rack 1 is fixed and is the master node.

### 4.1 Where rack 1 still appears as a moving rack in the current firmware

The code creates multiple current-state hazards that are incompatible with a fixed rack 1 design.

1. Local rack is defined as 1.
   - `constexpr int LOCAL_RACK = 1;`
2. The master sequence logic includes rack 1 in movement order.
   - `OPEN 1` triggers `{3, 2, 1}`
   - `CLOSE 1` triggers `{1, 2, 3}`
3. The master executes local motion for rack 1.
   - `if (rack == LOCAL_RACK) { ... servo.writeMicroseconds(...); }`
4. The local rack is checked for limit position and motion timeout.
   - `updateMotion()` uses `LIMIT_OPEN`, `LIMIT_CLOSE`, `motionStarted`, `MOVE_TIMEOUT`, and `servo.writeMicroseconds()`.
5. The master safety interlock also permits and governs rack 1 motion.
   - `checkSafety()` runs before every command; `fault != nullptr || state == ERROR` blocks movement.

### 4.2 Why this contradicts the target architecture

The target architecture requires:

- Rack 1 is fixed and attached to the master
- Rack 1 does not perform rack-travel motion
- The master coordinates operations and handles IPC/serial responsibilities
- Mobile racks are racks 2..6, or a future subset thereof, with dedicated slave motion controllers

The current code implements a different model:

- rack 1 is the local servo-controlled rack
- the master is allowed to move the rack 1 servo during normal control operations
- the sequence logic still encodes legacy trial order rules

This is not a harmless naming difference; it is a real control architecture mismatch.

### 4.3 Correct target interpretation

The correct target-state interpretation is:

- Rack 1 remains a master identity and should not be treated as a movable cabinet in the firmware sequence logic.
- The master should be responsible for IPC communication, safety supervision, rack state aggregation, and dispatching commands to mobile racks.
- Rack 2..6, if implemented, should each have a dedicated slave or motion controller abstraction.
- The current local servo on GPIO 13 for rack 1 should be treated as a legacy electrical test artifact unless the product design explicitly reintroduces rack 1 motion.

This should be documented as a future architecture decision, not as implemented behavior.

### 4.4 Required design caveats for future firmware update

The following are design-level requirements for a future 6-rack revision, not code changes in the current repository:

- [DESIGN ASSUMPTION] Rack 1 must be excluded from any motion sequence unless a physical design and business process confirms it should move.
- [DESIGN ASSUMPTION] Rack 2..6 should each be assigned a unique rack ID and a dedicated slave or local controller mapping.
- [NEEDS VERIFICATION] Which racks are actually mobile in the cabinet and which racks are fixed must be confirmed by the mechanical design.
- [NOT IMPLEMENTED] There is no code path for racks 4, 5, or 6 in the current firmware.
- [DESIGN ASSUMPTION] The master must keep rack 1 in a fixed, non-travel state while still reporting system health and safety information to IPC.

## 5. Sequential control logic currently implemented

The sequential logic is not generic and is tightly bound to a 3-rack trial setup.

### 5.1 Current sequence rules from code

The code defines explicit ordering in `beginSequence()`:

- `if (targetRack == 1)`: order = `{3, 2, 1}` for open, `{1, 2, 3}` for close
- `if (targetRack == 2)`: order = `{3, 2}` for open, `{2, 3}` for close
- `if (targetRack == 3)`: only rack 3

This is also repeated in `ESP32/README_FIRMWARE.md`.

### 5.2 What the code actually enforces

The master uses a sequence state machine:

- `SequenceControl.active`
- `sequence.opening`
- `sequence.targetRack`
- `sequence.racks[]`
- `sequence.index`
- `SEQUENCE_STEP_TIMEOUT_MS = 9000`

The step controller advances only after the current rack reaches the expected terminal state:

- for open: `OPENED`
- for close: `CLOSED`

Evidence:

- `sequenceStepComplete()` compares `reachedState` to the expected terminal state.
- `failSequence()` reports `SEQUENCE_FAILED` on timeout or remote rack failure.
- `checkSequenceTimeout()` aborts the active sequence if a step surpasses 9000 ms.

### 5.3 Important conflict with target design

The requirement note is explicit:

> The legacy rule `OPEN 1: Rack 3 -> Rack 2 -> Rack 1` is a legacy trial rule that conflicts with the fixed-rack-1 architecture and must not be used as the official specification for the 6-rack system.

This rule is present in the code and should be recorded as a historical trial behavior, not as the target specification.

### 5.4 Missing information for racks 3..6

Because the repository does not implement racks 4, 5, or 6, the design still lacks a production sequence model. The following must be confirmed by design or hardware validation:

| Question | Reason |
|---|---|
| Which racks are mechanically mobile? | The firmware currently knows only 1, 2, 3. |
| Is rack 2 the first moving rack in the 6-rack cabinet? | Not confirmed by code. |
| What is the legal sequence for rack 4, 5, and 6? | Not specified in repository. |
| Are rack 3..6 all driven by separate slave controllers or a shared bus? | [DESIGN ASSUMPTION] |
| Is rack 1 fixed in both hardware and IPC address mapping? | [NEEDS VERIFICATION] |
| Should rack 3 continue to be treated as a special precondition rack in the 6-rack architecture? | [NEEDS VERIFICATION] |

## 6. IPC ↔ Master ↔ Slave communication model

### 6.1 Wire contract actually implemented

The master and slaves exchange simple newline-delimited ASCII commands. The code accepts LF-terminated lines and tolerates CRLF.

Evidence:

- `master_network.h` uses `while (clients[i].available())` and parses line-by-line.
- `main.cpp` uses `handleSerial()` and reads one command per newline.
- `slave_firmware.h` uses `sendLine()` and a fixed maximum frame length.

The command set in the current repo is:

- `PING`
- `STATUS`
- `OPEN`
- `CLOSE`
- `STOP`
- `RESET`

The current wire protocol is documented in `ESP32_USB_SERIAL.md` as:

```text
OPEN <rack_id>
CLOSE <rack_id>
STOP <rack_id>
RESET <rack_id>
STATUS <rack_id>
PING

ACK <command> <rack_id>
STATE <rack_id> <state>
ERROR <rack_id> <error_code>
STATUS <rack_id> <state> <open_limit> <close_limit> <mq2>
PONG
```

This matches the code paths in `main.cpp`, `master_network.h`, and `slave_firmware.h`.

### 6.2 Message semantics currently enforced

`ipc_core/adapters.py` shows the upper-level parsing and validation semantics:

- `ACK` is accepted as a valid command result but not treated as completion for an inventory operation.
- `STATE <rack> <terminal>` is required for an operation to complete from the IPC perspective.
- `ERROR` frames are translated into hardware fault events.
- `STATUS` frames are used to reconcile position, limits, and raw gas values.

The tests confirm the behavioral rule:

- `ACK` alone does not complete an operation.
- Only endpoint state (`OPENED` or `CLOSED`) finalizes the command in the pending workflow.

Source: `tests/test_esp32_commands.py` and `ipc_core/adapters.py`.

### 6.3 Master-side dispatch and aggregation

The master acts as the central router:

- `MasterNet::routeSerial(action, rack, ...)` sends commands to rack 2 or rack 3 over Wi-Fi.
- `onRemoteState()` and `onRemoteError()` process remote state/error frames.
- `Serial.printf("STATE %d %s\n", rack, state);` prints state updates to IPC.
- `Serial.printf("ERROR %d %s\n", rack, code);` emits faults.

The master also supports local rack logic for rack 1, including local `OPEN/CLOSE/STOP/RESET/STATUS` handling, safety checks, and direct servo control.

### 6.4 Communication risks and current assumptions

The implemented system includes several transport assumptions but does not validate a 6-rack deployment model.

- [IMPLEMENTED] `COMMUNICATION_LOST` and `COMMUNICATION_ERROR` are handled in the master network code.
- [IMPLEMENTED] separate loss events are generated when socket disconnects happen.
- [IMPLEMENTED] `ACK` and `STATE` messages are separated; `ACK` does not complete the operation.
- [NEEDS VERIFICATION] 6-rack repeaters, network partitioning, and address mapping are not implemented or proven.
- [DESIGN ASSUMPTION] The future 6-rack cabinet likely needs a rack-address mapping table, not a flat 2/3-only acceptance model.

## 7. Responsibility split between Master and Slave

### 7.1 Current actual responsibilities

| Module/component | Current implementation | Evidence | Status |
|---|---|---|---|
| IPC serial communication | USB serial input/output at 115200, command parser | `main.cpp` `handleSerial()`, `processCommand()` | [IMPLEMENTED] |
| Master coordinator | sequence control, rack ordering, command dispatch | `main.cpp` `beginSequence()`, `sequenceStepComplete()` | [IMPLEMENTED] |
| Wi-Fi communication | AP server for slave clients, Wi-Fi routing, heartbeat | `master_network.h` | [IMPLEMENTED] |
| Slave command handler | `CMD id rack action` parser and idempotent duplicate guard | `slave_firmware.h` `handle()` | [IMPLEMENTED] |
| Servo controller | local rack servo and remote slave servo motion | `main.cpp`, `slave_firmware.h` | [IMPLEMENTED] |
| Limit switch handling | open/close low-level detection via GPIO 32/33 | `main.cpp`, `slave_firmware.h` | [IMPLEMENTED] |
| Safety monitoring | IR plus MQ-2 plus limit conflict handling | `main.cpp` `hazard()`, `checkSafety()` | [IMPLEMENTED] |
| State management | `RackState`/`State` enums with `UNKNOWN`, `OPENED`, etc. | `main.cpp`, `slave_firmware.h` | [IMPLEMENTED] |
| Error handling | `latchError()`, `failSequence()`, `onRemoteError()` | `main.cpp` | [IMPLEMENTED] |
| Logging and diagnostics | serial telemetry JSON + `BOOT` reasons + errors | `main.cpp` | [IMPLEMENTED] |

### 7.2 Not implemented for 6-rack target design

The following modules or behaviors are not yet represented in the current repo for the 6-rack target:

- rack 4-6 motion controller modules
- rack-specific routing table for 6 rack IDs
- master-only fixed rack 1 controller model
- separate mobile-rack idempotent state model for 6 racks
- explicit business sequence validation for racks 4, 5, and 6

These should be treated as future design work.

## 8. Safety and fault model currently present

The current firmware contains a meaningful safety architecture, but it is specific to the 3-rack lab implementation.

| Safety concern | Current code behavior | Status |
|---|---|---|
| Limit conflict | `openLimitActive && closeLimitActive` triggers `LIMIT_CONFLICT` | [IMPLEMENTED] |
| Smoke alarm | `mq2 >= MQ2_THRESHOLD` triggers `SMOKE_ALARM` | [IMPLEMENTED] |
| Person detection | `IR_PIN` active at configured level triggers `PERSON_DETECTED` | [IMPLEMENTED] |
| Open timeout | `MOVE_TIMEOUT` = 5000 ms for local motion | [IMPLEMENTED] |
| Sequence timeout | `SEQUENCE_STEP_TIMEOUT_MS` = 9000 ms | [IMPLEMENTED] |
| Command rejection when busy | `BUSY` is reported when sequence or motion is active | [IMPLEMENTED] |
| Invalid rack | `INVALID_RACK` when rack outside 1..3 | [IMPLEMENTED] |

This is useful for the future 6-rack design, but it remains tied to the current validation model and cannot be automatically promoted to 6-rack production without confirming the physical topology.

## 9. Conclusion and recommended specification posture

The repository is best understood as a 3-rack experiment implementing:

- Rack 1 as the master/local rack
- Rack 2 and rack 3 as the only remote Wi-Fi slave racks
- Serial communication to IPC using a USB master
- A legacy rack-order sequence for the experimental cabinet layout

The target specification for a 6-rack cabinet is different and should be maintained as a future architecture specification rather than merged into the current firmware without confirmation.

Recommended posture:

- [IMPLEMENTED] Keep the existing firmware as a documented reference for the current trial system.
- [DESIGN ASSUMPTION] Define rack 1 as a fixed master/non-moving rack in the 6-rack design.
- [NOT IMPLEMENTED] Do not assume the current 3-rack movement logic applies to racks 4, 5, and 6.
- [NEEDS VERIFICATION] Confirm the actual mobile rack list, hardware mapping, and cabinet sequence before creating a formal 6-rack production firmware specification.

No source files were modified; this document is confined to `docs/firmware-design/` as required.
