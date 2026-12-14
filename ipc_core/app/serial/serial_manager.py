import serial
import threading
import time
import logging
from dataclasses import dataclass
from uuid import uuid4
from ipc_core.adapters import adapter_for

from ..core.config import settings

log = logging.getLogger(__name__)
if not log.handlers:
    log.addHandler(logging.StreamHandler())
log.setLevel(logging.INFO)
log.propagate = False


@dataclass
class PendingCommand:
    address: int
    action: str
    started: float
    acknowledged: bool = False
    error: str | None = None


class SerialManager:

    def __init__(self, port=None):

        self.serial = None
        self.lock = threading.RLock()
        self.pending = {}
        self.capability = None
        self.last_status = 0
        self.session_id = None
        self._buffer = bytearray()
        self._discard_frame = False
        self.rack_states = {}
        self.last_rx = time.monotonic()
        self.last_ping = 0
        self.adapter = adapter_for(settings.DEVICE_TYPE)
        self.observer = None
        self.port = settings.SERIAL_PORT if port is None else port

    @property
    def connected(self):
        return self.serial is not None and self.serial.is_open

    @property
    def pending_addresses(self):
        with self.lock:
            return sorted({request.address for request in self.pending.values()})

    def send_domain(self, command):
        if settings.DEVICE_TYPE == "IPC" and not settings.HARDWARE_ENABLED:
            raise NotImplementedError("Hardware integration is disabled")
        if settings.DEVICE_TYPE != 'IPC':
            return self.send(self.adapter.encode(command))
        command_id = command.get('command_id') or uuid4().hex
        message = self.adapter.encode({**command, 'command_id': command_id})
        address, action = command.get('address'), command['action']
        with self.lock:
            if action != 'PING':
                if not self.capability and action != 'STOP':
                    raise ValueError('Wait for ESP32 V2 capability handshake')
                if self.capability and address > self.capability['rack_count']:
                    raise ValueError('Rack outside firmware capability')
                if (action in {'OPEN', 'CLOSE', 'RESET'} and
                        self.capability['rack_count'] != settings.HARDWARE_RACK_COUNT):
                    raise ValueError(
                        f"Cabinet expects {settings.HARDWARE_RACK_COUNT} racks, "
                        f"firmware reports {self.capability['rack_count']}"
                    )
                if action in {'OPEN', 'CLOSE'} and self.capability['profile'] not in {'PROTOTYPE', 'CABINET'}:
                    raise ValueError('Firmware profile has automatic movement locked')
            tracked = action in {'OPEN', 'CLOSE', 'RESET', 'STOP'} or (
                action == 'STATUS' and bool(command.get('command_id')))
            if tracked:
                if command_id in self.pending or (
                        action in {'OPEN', 'CLOSE', 'RESET'} and
                        any(item.action != 'STATUS' for item in self.pending.values())):
                    raise ValueError('Cabinet has a pending hardware request')
                self.pending[command_id] = PendingCommand(address, action, time.monotonic())
            try:
                self.send(message)
            except Exception:
                self.disconnect()
                raise

    def connect(self):
        if not settings.SERIAL_ENABLED:
            raise ConnectionError('Serial disabled by configuration')
        print(
            f"Connecting serial: "
            f"{self.port} "
            f"@ {settings.SERIAL_BAUDRATE}"
        )

        if settings.DEVICE_TYPE == "IPC" and not settings.HARDWARE_ENABLED:
            raise NotImplementedError("Hardware integration is disabled")
        if settings.DEVICE_TYPE == 'IPC' and settings.SERIAL_BAUDRATE != 115200:
            raise ValueError('ESP32 V2 requires 115200 baud (8N1)')
        self.serial = serial.serial_for_url(
            self.port,
            baudrate=settings.SERIAL_BAUDRATE,
            timeout=0.2, write_timeout=1
        )
        self._buffer.clear()
        self._discard_frame = False
        self.last_rx = time.monotonic()
        if settings.DEVICE_TYPE == 'IPC':
            self.capability = None
            self.session_id = uuid4().hex
            self.send(f'HELLO {self.session_id}')
            self.send('PING')
            self.last_ping = self.last_rx

        print("Serial Connected")

    def disconnect(self):

        if self.serial:
            try:
                self.serial.close()
            except Exception:
                logging.getLogger(__name__).exception('Serial close failed')
        if settings.DEVICE_TYPE == 'IPC':
            with self.lock:
                self.invalidate_link('COMMUNICATION_LOST')
                self.capability = None

    def invalidate_link(self, code):
        from .protocol.message import SerialMessage
        requests = list(self.pending.items())
        self.pending.clear()
        for cached in self.rack_states.values():
            cached['position_stale'] = True
        for command_id, request in requests:
            cached = self.rack_states.setdefault(request.address, {})
            cached.update(hardware_error=code, position_stale=True)
            if self.observer:
                self.observer(SerialMessage(msg_type='event', payload={
                    'rack_id': request.address, 'hardware_command': request.action,
                    'command_id': command_id, 'hardware_result': 'UNKNOWN',
                    'hardware_error': code,
                }))
        if self.observer and self.capability:
            self.observer(SerialMessage(msg_type='event', payload={'hardware_link_lost': True}))

    def send(self, message: str):

        if not self.adapter.supports_commands:
            raise NotImplementedError("Current ESP32 firmware is telemetry-only")

        if not self.serial or not self.serial.is_open:
            raise ConnectionError("Serial connection not open")

        data = (message + "\n").encode("utf-8")
        if message != 'PING':
            log.info('TX -> %s', message)
        with self.lock:
            if self.serial.write(data) != len(data):
                raise IOError("Partial Serial write; operation requires reconciliation")
            # write() is bounded by write_timeout. A flush() may block indefinitely
            # on some drivers; sent means queued to Serial, never hardware success.

    def observe(self, message):
        """Return whether this frame should be forwarded to Runtime."""
        with self.lock:
            payload = message.payload
            if message.msg_type == 'capability':
                previous = self.capability
                changed = previous and any(previous[key] != payload[key]
                                           for key in ('boot_id', 'rack_count', 'profile'))
                if changed:
                    self.invalidate_link('COMMUNICATION_LOST')
                    if self.session_id:
                        self.send(f'HELLO {self.session_id}')
                self.capability = dict(payload)
                if not previous or changed:
                    if payload['rack_count'] != settings.HARDWARE_RACK_COUNT:
                        log.warning('Cabinet expects %s racks, firmware reports %s',
                                    settings.HARDWARE_RACK_COUNT, payload['rack_count'])
                    self.last_status = time.monotonic() - 2
                return False
            if payload.get('command') == 'PING':
                self.last_rx = time.monotonic()
                return False
            address = payload.get('rack_id')
            if self.capability and address and address > self.capability['rack_count']:
                return False
            frame_id = payload.get('frame_command_id')
            pending = self.pending.get(frame_id)
            matching = pending is not None and pending.address == address
            if message.msg_type == 'ack':
                if matching and payload.get('command') == pending.action:
                    pending.acknowledged = True
                return False
            if 'hardware_result' in payload:
                if not matching:
                    return False
                if payload['hardware_result'] == 'SUCCESS' and not pending.acknowledged:
                    payload.update(hardware_result='UNKNOWN', hardware_error='INVALID_FRAME')
                if payload['hardware_result'] != 'SUCCESS':
                    payload.setdefault('hardware_error', pending.error or 'SEQUENCE_FAILED')
                payload.update(hardware_command=pending.action, command_id=frame_id)
                self.pending.pop(frame_id)
            if matching and 'hardware_error' in payload and 'hardware_result' not in payload:
                pending.error = payload['hardware_error']
            if (pending and pending.acknowledged and pending.action in {'OPEN', 'CLOSE'} and
                    payload.get('hardware_state') in {'OPENING', 'CLOSING'}):
                payload.update(hardware_command=pending.action, command_id=frame_id)
            if address and ('hardware_state' in payload or 'hardware_error' in payload or
                            'infrared_detected' in payload):
                cached = self.rack_states.setdefault(address, {})
                for key in ('hardware_state', 'hardware_error', 'infrared_detected', 'state',
                            'movement_speed', 'is_endpoint', 'displacement', 'is_hard_locked'):
                    if key in payload:
                        cached[key] = payload[key]
                state = payload.get('hardware_state')
                if state:
                    cached['position_stale'] = state not in {'OPENED', 'CLOSED'}
                    if not cached['position_stale']:
                        cached['last_confirmed_state'] = state
                    else:
                        cached.pop('displacement', None)
                    if state in {'OPENED', 'CLOSED'}:
                        cached.pop('hardware_error', None)
            return True

    def poll(self):
        if settings.DEVICE_TYPE != 'IPC':
            return
        with self.lock:
            now = time.monotonic()
            if any(now - item.started >= max(70, settings.SERIAL_COMMAND_TIMEOUT) for item in self.pending.values()):
                self.invalidate_link('COMMUNICATION_LOST')
                self.send_domain({'address': 1, 'action': 'STOP'})
                raise ConnectionError('ESP32 command result timeout')
            if now - self.last_rx >= 5:
                raise ConnectionError('ESP32 heartbeat timeout')
            if now - self.last_ping >= 1:
                self.send('PING')
                self.last_ping = now
            if self.capability and now - self.last_status >= 2:
                for address in range(1, self.capability['rack_count'] + 1):
                    self.send_domain({'address': address, 'action': 'STATUS'})
                self.last_status = now

    def read(self):

        if not self.serial:
            return None

        # A timeout may split a Serial frame. Discard overlong frames through LF.
        limit = 223 if settings.DEVICE_TYPE == 'IPC' else 8192
        chunk = self.serial.read_until(b"\n", size=min(limit + 1, 4096))
        if not self._discard_frame:
            self._buffer.extend(chunk)
            if len(self._buffer) > limit + 1:
                self._discard_frame = True
                self._buffer.clear()
        if not chunk.endswith(b"\n"):
            return None
        line = None if self._discard_frame else bytes(self._buffer)
        self._buffer.clear()
        self._discard_frame = False
        return line.decode('utf-8').strip() if line else None


class GroupSerialManager:
    """Independent links to Simulation groups; global Serial addresses stay unchanged."""
    def __init__(self, ports):
        self.links = {group: SerialManager(port) for group, port in ports.items()}
        self.adapter = adapter_for('IPCSIM')
        self.observer = None

    @property
    def connected(self):
        return any(link.connected for link in self.links.values())

    def send_domain(self, command):
        from Simulation.topology import RACKS_PER_GROUP
        group = (int(command['address']) - 1) // RACKS_PER_GROUP + 1
        if group not in self.links:
            raise ConnectionError(f'Simulation group {group} has no configured Serial port')
        self.links[group].send_domain(command)

    def disconnect(self):
        for link in self.links.values():
            link.disconnect()
