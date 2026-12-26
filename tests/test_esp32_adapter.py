import json
from unittest.mock import Mock, patch

import pytest

from ipc_core.adapters import HardwareAdapter
from ipc_core.app.core.config import settings
from ipc_core.app.serial.serial_manager import SerialManager


@pytest.mark.parametrize('gas,alert', [(0, False), (2000, False), (2001, True), (4095, True)])
def test_firmware_sample_maps_alarm_without_losing_adc(gas, alert):
    frame = dict(rack_id=1, temperature=28.5, humidity=65, gas=gas, gas_alert=alert)
    message = HardwareAdapter().parse(json.dumps(frame))
    assert message.msg_type == 'telemetry'
    assert message.payload == {**frame, 'smoke': int(alert)}
    assert 'weight' not in message.payload


@pytest.mark.parametrize('line', ['START SYSTEM', 'DHT ERROR'])
def test_diagnostics_do_not_become_sensor_samples(line):
    assert HardwareAdapter().parse(line).msg_type == 'diagnostic'


@pytest.mark.parametrize('frame', [
    '[]', '{"rack_id":true}', '{"rack_id":0}',
    '{"rack_id":1,"gas":4096}', '{"rack_id":1,"temperature":NaN}',
    '{"rack_id":1,"gas_alert":"false"}', '{"type":"ack","rack_id":1}',
])
def test_invalid_hardware_frames_are_rejected(frame):
    with pytest.raises(ValueError):
        HardwareAdapter().parse(frame)


def test_enabled_hardware_connects_and_writes_commands_without_claiming_completion():
    with patch.object(settings, 'DEVICE_TYPE', 'IPC'), patch.object(settings, 'HARDWARE_ENABLED', True), patch.object(settings, 'SERIAL_BAUDRATE', 115200), patch.object(settings, 'HARDWARE_RACK_COUNT', 3):
        manager = SerialManager('COM9')
        with patch('ipc_core.app.serial.serial_manager.serial.serial_for_url') as connect:
            connect.return_value.write.side_effect = len
            manager.connect()
            connect.assert_called_once_with('COM9', baudrate=115200, timeout=0.2, write_timeout=1)
        manager.serial = Mock(is_open=True)
        manager.serial.write.side_effect = len
        with pytest.raises(ValueError, match='capability'):
            manager.send_domain({'address': 1, 'action': 'OPEN', 'command_id': 'op'})
        manager.observe(manager.adapter.parse('CAP V2 3 PROTOTYPE 0123456789abcdef READY'))
        manager.send_domain({'address': 1, 'action': 'OPEN', 'command_id': 'op'})
        manager.serial.write.assert_called_once_with(b'CMD op 1 OPEN\n')
        assert 'op' in manager.pending
        assert manager.rack_states == {}


def test_invalid_dht_is_not_forwarded_as_a_measurement():
    message = HardwareAdapter().parse(
        '{"rack_id":1,"temperature":0,"humidity":0,"dht_valid":false,"gas":2100,"gas_alert":true}')
    assert 'temperature' not in message.payload
    assert 'humidity' not in message.payload
    assert message.payload['gas'] == 2100
    assert message.payload['smoke'] == 1


def test_slave_infrared_frame_is_not_an_environment_sample():
    message = HardwareAdapter().parse('{"type":"telemetry","rack_id":2,"infrared_detected":false}')
    assert message.msg_type == 'event'  # telemetry would be stored as an empty environment row
    assert message.payload == {'rack_id': 2, 'infrared_detected': False}
    master = HardwareAdapter().parse('{"type":"telemetry","rack_id":1,"temperature":28,"infrared_detected":false}')
    assert master.msg_type == 'telemetry'
