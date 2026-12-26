"""Existing wire formats, normalized to the same SerialMessage domain."""
import json
import math
import re

from ipc_core.protocol import valid_id


class SimulationAdapter:
    supports_commands = True
    def encode(self, command):
        action = {"OPEN": 1, "CLOSE": 2, "VENTILATE": 3, "LIGHT": 0, "HOME": 4, "LIGHT_OFF": 5}[command["action"]]
        return f"0|{int(command['address'])}|{action}"

    def parse(self, raw):
        from ipc_core.app.serial.protocol.parser import ProtocolParser
        if raw.startswith('SIMSTT|'):
            import base64
            import zlib
            decoder = zlib.decompressobj()
            data = decoder.decompress(base64.b64decode(raw.split('|', 1)[1], validate=True), 65537)
            if len(data) > 65536 or decoder.unconsumed_tail or not decoder.eof:
                raise ValueError('Invalid or oversized Simulation snapshot')
            raw = data.decode('utf-8')
        return ProtocolParser.parse(raw)


class HardwareAdapter:
    """V2 ESP32 text protocol and JSON telemetry."""
    supports_commands = True
    actions = {'OPEN', 'CLOSE', 'STOP', 'STATUS', 'RESET'}

    def encode(self, command):
        action = command['action']
        if action == 'PING':
            return 'PING'
        if action not in self.actions:
            raise ValueError(f'ESP32 does not support {action}')
        address = command['address']
        command_id = command.get('command_id')
        if type(address) is not int or not 1 <= address <= 6:
            raise ValueError('Invalid Serial rack address')
        if action in {'STOP', 'RESET'} and address != 1:
            raise ValueError(f'{action} requires the cabinet Master address (1)')
        if command_id == "-" or not valid_id(command_id):
            raise ValueError('Invalid hardware command ID')
        return f'CMD {command_id} {address} {action}'

    def parse(self, raw):
        from ipc_core.app.serial.protocol.parser import ProtocolParser
        from ipc_core.app.serial.protocol.message import SerialMessage
        raw = raw.strip()
        if raw in {"START SYSTEM", "DHT ERROR"}:
            return SerialMessage(msg_type="diagnostic", payload={"raw": raw})
        if not raw.startswith('{'):
            return self.parse_text(raw)
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("Hardware message must be an object")
        if data.get("type", "telemetry") != "telemetry":
            raise ValueError("Current ESP32 firmware supports telemetry only")
        address = data.get("rack_id")
        if isinstance(address, bool) or not isinstance(address, int) or not 1 <= address <= 6:
            raise ValueError("ESP32 rack_id must be a Serial address from 1 to 6")
        if "dht_valid" in data and type(data["dht_valid"]) is not bool:
            raise ValueError("ESP32 dht_valid must be a boolean")
        if data.get("dht_valid") is False:
            data.pop("temperature", None)
            data.pop("humidity", None)
        for key in ("temperature", "humidity", "gas"):
            if key in data and (isinstance(data[key], bool) or not isinstance(data[key], (int, float)) or not math.isfinite(data[key])):
                raise ValueError(f"ESP32 {key} must be a finite number")
        if "gas" in data and not 0 <= data["gas"] <= 4095:
            raise ValueError("ESP32 gas must be a raw 12-bit ADC value (0..4095)")
        if "gas_alert" in data:
            if not isinstance(data["gas_alert"], bool):
                raise ValueError("ESP32 gas_alert must be a boolean")
            # Use the firmware alarm decision, not truthiness of the ADC reading.
            data["smoke"] = int(data["gas_alert"])
        # Explicit presence sensor input; never infer a person from generic ERROR.
        for key in ("infrared_detected", "ir_detected", "person_detected"):
            if key in data:
                value = data[key]
                if type(value) not in (bool, int) or value not in (0, 1):
                    raise ValueError(f"ESP32 {key} must be a boolean")
                data["infrared_detected"] = bool(value)
                break
        # A Slave infrared frame has no measurement: as telemetry it would store an empty
        # environment row that hides the latest temperature and humidity.
        slave_infrared = data.keys() - {"type"} == {"rack_id", "infrared_detected"}
        return ProtocolParser.parse(json.dumps({**data, "type": "event" if slave_infrared else "telemetry"}))

    def parse_text(self, raw):
        from ipc_core.app.serial.protocol.message import SerialMessage
        parts = raw.split()
        if parts == ['PONG']:
            return SerialMessage(msg_type='ack', payload={'command': 'PING'})
        if (len(parts) == 6 and parts[:2] == ['CAP', 'V2'] and
                (parts[2:4] == ['3', 'PROTOTYPE'] or
                 (parts[2] in {'2', '3', '4', '5', '6'} and parts[3] in {'MONITOR', 'CABINET'})) and
                re.fullmatch(r'[0-9a-f]{16}', parts[4]) and parts[5] in {'READY', 'RECOVERY_REQUIRED'}):
            return SerialMessage(msg_type='capability', payload={
                'rack_count': int(parts[2]), 'profile': parts[3], 'boot_id': parts[4],
                'recovery_required': parts[5] == 'RECOVERY_REQUIRED'})
        if len(parts) != 4 or not re.fullmatch(r'[0-6]', parts[2]):
            raise ValueError('Invalid ESP32 frame')
        kind, command_id, rack, value = parts
        address = int(rack)
        if (command_id == '-' and kind not in {'STATE', 'ERROR'}) or not valid_id(command_id):
            raise ValueError('Invalid ESP32 command ID')
        if address == 0 and kind not in {'ERROR', 'RESULT'}:
            raise ValueError('Invalid ESP32 frame address')
        payload = {'rack_id': address, 'frame_command_id': command_id,
                   'hardware_frame': kind}
        if kind == 'ACK' and value in self.actions:
            payload['command'] = value
            return SerialMessage(msg_type='ack', payload=payload)
        if kind == 'RESULT' and value in {'SUCCESS', 'FAILED', 'REJECTED', 'ABORTED'}:
            payload['hardware_result'] = value
            return SerialMessage(msg_type='event', payload=payload)
        if kind == 'ERROR' and re.fullmatch(r'[A-Z][A-Z_0-9]{0,31}', value):
            # The address is the commanded rack, not the sensor's; only telemetry reports presence.
            payload['hardware_error'] = value
            return SerialMessage(msg_type='event', payload=payload)
        states = {'OPENING': 1, 'CLOSING': 2, 'OPENED': -1, 'CLOSED': -1,
                  'UNKNOWN': 0, 'STOPPED': 0, 'ERROR': 0}
        if kind == 'STATE' and value in states:
            payload.update(hardware_state=value, state=states[value],
                           movement_speed=int(value in {'OPENING', 'CLOSING'}),
                           is_endpoint=int(value in {'OPENED', 'CLOSED'}), is_hard_locked=0)
            if payload['is_endpoint']:
                payload['displacement'] = int(value == 'OPENED')
            return SerialMessage(msg_type='event', payload=payload)
        raise ValueError('Invalid ESP32 frame')


def adapter_for(device_type):
    if device_type == "IPC":
        return HardwareAdapter()
    if device_type == "IPCSIM":
        return SimulationAdapter()
    raise ValueError("Unknown device type")
