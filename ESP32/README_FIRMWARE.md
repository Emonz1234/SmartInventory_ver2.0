# Smart Inventory ESP32 firmware (Master + Wi-Fi Slaves)

## Sequential cabinet operation

The Master keeps the existing IPC USB-Serial interface at 115200 baud. It hosts the Wi-Fi AP `SmartInventory` at `192.168.4.1` and TCP port `3333` for Slave 2 and Slave 3.

| IPC command | Execution order |
|---|---|
| `OPEN 1` | Rack 3 opens and reaches `OPENED` -> Rack 2 opens and reaches `OPENED` -> Rack 1 opens and reaches `OPENED` |
| `OPEN 2` | Rack 3 opens and reaches `OPENED` -> Rack 2 opens and reaches `OPENED` |
| `CLOSE 1` | Rack 1 closes and reaches `CLOSED` -> Rack 2 closes and reaches `CLOSED` -> Rack 3 closes and reaches `CLOSED` |
| `CLOSE 2` | Rack 2 closes and reaches `CLOSED` -> Rack 3 closes and reaches `CLOSED` |
| `OPEN 3` | Rack 3 opens and reaches `OPENED` |
| `CLOSE 3` | Rack 3 closes and reaches `CLOSED` |

Only one rack moves at a time. The next step begins only after the current rack reports the expected terminal state, correlated to the command ID. `ACK` alone does not advance the sequence. A rack error, communication loss, master safety fault, or 9-second step timeout aborts the sequence and reports `SEQUENCE_FAILED`. `STOP <rack>` aborts an active sequence and stops its current step. `STATUS` is allowed during a sequence.

## Firmware projects

- `master_serial_01`: Master, rack 1, USB Serial to IPC, Wi-Fi AP, safety sensors.
- `slave_wifi_02`: Slave 2; its default PlatformIO environment is `slave2`.
- `slave_wifi_03`: Slave 3; its default PlatformIO environment is `slave3`.
- `common/slave_firmware.h`: shared Slave implementation.

Build/upload using PlatformIO from each project directory:

```bash
# Master
cd ESP32/master_serial_01
pio run -e master
pio run -e master -t upload

# Slave 2 (in a separate terminal / after changing directory)
cd ESP32/slave_wifi_02
pio run -e slave2
pio run -e slave2 -t upload

# Slave 3
cd ESP32/slave_wifi_03
pio run -e slave3
pio run -e slave3 -t upload
```

## Network configuration

The defaults are:

- SSID: `SmartInventory`
- Password: `12345678`
- Master AP IP: `192.168.4.1`
- TCP port: `3333`

If credentials are changed, update the Master definitions in `master_serial_01/src/main.cpp` and the defaults in `common/slave_firmware.h` (or provide matching build definitions). All three devices must use the same SSID/password.

## Hardware assumptions

- SG90 servo signal: GPIO 13 on each ESP32.
- Open limit switch: GPIO 32; closed limit switch: GPIO 33.
- Limit switches are active LOW and use `INPUT_PULLUP`.
- Master safety inputs remain IR GPIO 23 and MQ-2 analog GPIO 34; Master alarm outputs remain LED GPIO 26 and buzzer GPIO 25.
- Use a suitable external 5 V supply for each servo and connect its GND to the corresponding ESP32 GND. Do not power an SG90 from the ESP32 3.3 V pin.

## Validation note

The current workspace was validated with PlatformIO by running the three project builds:

```bash
cd ESP32/master_serial_01 && python -m platformio run -e master
cd ESP32/slave_wifi_02 && python -m platformio run -e slave2
cd ESP32/slave_wifi_03 && python -m platformio run -e slave3
```

All three targets compiled successfully in this environment. Real hardware verification of limit-switch polarity and servo direction is still required before flashing to production hardware.
