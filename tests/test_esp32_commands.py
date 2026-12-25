"""V2 ESP32 transport. Does not open a real COM port."""
from unittest.mock import Mock, patch

import pytest

from ipc_core.adapters import HardwareAdapter, SimulationAdapter
from ipc_core.app.core.config import settings
from ipc_core.app.serial.serial_manager import SerialManager


CAP = 'CAP V2 3 PROTOTYPE 0123456789abcdef READY'


@pytest.fixture
def hardware(monkeypatch):
    monkeypatch.setattr(settings, 'HARDWARE_RACK_COUNT', 3)
    with patch.object(settings, 'DEVICE_TYPE', 'IPC'), patch.object(settings, 'HARDWARE_ENABLED', True):
        link = SerialManager('COM9')
        link.serial = Mock(is_open=True)
        link.serial.write.side_effect = len
        link.observer = Mock()
        link.observe(link.adapter.parse(CAP))
        yield link


def receive(link, raw):
    message = link.adapter.parse(raw)
    return message if link.observe(message) else None


@pytest.mark.parametrize('action,endpoint', [('OPEN','OPENED'),('CLOSE','CLOSED')])
def test_only_matching_result_completes(hardware, action, endpoint):
    hardware.send_domain({'action': action, 'address': 2, 'command_id': 'op'})
    receive(hardware, f'ACK op 2 {action}')
    receive(hardware, f'STATE op 2 {endpoint}')
    receive(hardware, f'STATE status 2 {endpoint}')
    assert receive(hardware, 'RESULT old 2 SUCCESS') is None
    assert receive(hardware, 'RESULT op 3 SUCCESS') is None
    assert 'op' in hardware.pending
    result = receive(hardware, 'RESULT op 2 SUCCESS')
    assert result.payload['command_id'] == 'op'
    assert result.payload['hardware_result'] == 'SUCCESS'
    assert 'op' not in hardware.pending
    assert receive(hardware, 'RESULT op 2 SUCCESS') is None


def test_cabinet_stays_active_while_telemetry_is_paused_by_motion(hardware, monkeypatch):
    """The Master sends no telemetry during a sequence (up to 55.5 s); only a lost link is inactive."""
    from datetime import timedelta
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from ipc_core.app.api import cabinet as api
    from ipc_core.app.database.database import Base
    from ipc_core.app.database.models.environment import EnvironmentSnapshot
    from ipc_core.app.database.models.inventory import Cabinet, Rack
    from ipc_core.app.utils.timezone import get_current_time
    monkeypatch.setattr(api, 'serial_manager', hardware, raising=False)
    engine = create_engine('sqlite://')
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add_all([Cabinet(id=1, cabinet_code='C1', cabinet_name='C1'), Rack(id=1, cabinet_id=1, rack_code='1', rack_name='R1'),
                    EnvironmentSnapshot(rack_id=1, temperature=28, created_at=get_current_time() - timedelta(seconds=55))])
        db.commit()
        assert api.list_cabinets(db)[0]['status'] == 'ACTIVE'
        hardware.disconnect()
        assert api.list_cabinets(db)[0]['status'] == 'INACTIVE'
        with patch.object(settings, 'DEVICE_TYPE', 'IPCSIM'):
            assert api.list_cabinets(db)[0]['status'] == 'INACTIVE'


def test_success_without_ack_is_unknown(hardware):
    hardware.send_domain({'action': 'OPEN', 'address': 2, 'command_id': 'op'})
    result = receive(hardware, 'RESULT op 2 SUCCESS')
    assert result.payload['hardware_result'] == 'UNKNOWN'


@pytest.mark.parametrize('code', ['OPEN_TIMEOUT', 'CLOSE_TIMEOUT', 'LIMIT_CONFLICT',
                                  'GAS_ALERT', 'INVALID_COMMAND', 'INVALID_ADDRESS'])
def test_error_is_diagnostic_until_result(hardware, code):
    hardware.send_domain({'action':'OPEN','address':1,'command_id':'op'})
    assert 'command_id' not in receive(hardware, f'ERROR op 1 {code}').payload
    assert 'op' in hardware.pending
    result = receive(hardware, 'RESULT op 1 REJECTED')
    assert result.payload['hardware_error'] == code
    assert not hardware.pending


def test_command_timeout_sends_stop_and_never_replays(hardware):
    hardware.send_domain({'action':'OPEN','address':1,'command_id':'op'})
    with patch('ipc_core.app.serial.serial_manager.time.monotonic',
               return_value=hardware.pending['op'].started + max(70, settings.SERIAL_COMMAND_TIMEOUT) + 1):
        with pytest.raises(ConnectionError, match='result timeout'):
            hardware.poll()
    sent = [c.args[0] for c in hardware.serial.write.call_args_list]
    assert sent.count(b'CMD op 1 OPEN\n') == 1
    assert any(line.endswith(b' 1 STOP\n') for line in sent)
    event = hardware.observer.call_args_list[0].args[0]
    assert event.payload['hardware_result'] == 'UNKNOWN'
    assert event.payload['command_id'] == 'op'


def test_reset_or_disconnect_invalidates_pending(hardware):
    hardware.session_id = 'ipc'
    hardware.send_domain({'action':'CLOSE','address':3,'command_id':'op'})
    receive(hardware, 'CAP V2 3 PROTOTYPE fedcba9876543210 RECOVERY_REQUIRED')
    assert not hardware.pending
    assert hardware.observer.call_args_list[0].args[0].payload['hardware_result'] == 'UNKNOWN'
    hardware.disconnect()
    assert hardware.capability is None


def test_priority_stop_does_not_claim_original_finished(hardware):
    hardware.send_domain({'action':'OPEN','address':1,'command_id':'open-op'})
    with pytest.raises(ValueError, match='pending'):
        hardware.send_domain({'action':'OPEN','address':2,'command_id':'second'})
    hardware.send_domain({'action':'STOP','address':1,'command_id':'stop-op'})
    receive(hardware, 'ERROR open-op 1 STOPPED')
    receive(hardware, 'RESULT open-op 1 ABORTED')
    assert set(hardware.pending) == {'stop-op'}
    receive(hardware, 'ACK stop-op 1 STOP')
    receive(hardware, 'STATE stop-op 1 STOPPED')
    assert 'stop-op' in hardware.pending
    receive(hardware, 'RESULT stop-op 1 SUCCESS')
    assert not hardware.pending


@pytest.mark.parametrize('frame', ['ACK OPEN 0', 'STATE - 1 BAD', 'STATE - -1 CLOSED',
                                   'ACK id 1 WHAT', 'RESULT id 1 OTHER', 'RESULT - 1 SUCCESS',
                                   'CAP V2 6 PROTOTYPE 0123456789abcdef READY'])
def test_invalid_frames(frame):
    with pytest.raises(ValueError):
        HardwareAdapter().parse(frame)


@pytest.mark.parametrize('address', [0, -1, True, '1', 7])
def test_invalid_addresses(address):
    with pytest.raises(ValueError):
        HardwareAdapter().encode({'action': 'OPEN', 'address': address, 'command_id': 'op'})


def test_monitor_capability_and_scope(hardware, monkeypatch):
    receive(hardware, 'CAP V2 6 MONITOR 0123456789abcdef READY')
    with pytest.raises(ValueError, match='Cabinet expects 3 racks, firmware reports 6'):
        hardware.send_domain({'action': 'RESET', 'address': 1})
    hardware.send_domain({'action': 'STOP', 'address': 1})
    monkeypatch.setattr(settings, 'HARDWARE_RACK_COUNT', 6)
    with pytest.raises(ValueError, match='locked'):
        hardware.send_domain({'action': 'OPEN', 'address': 4})
    with pytest.raises(ValueError, match='Master address'):
        hardware.send_domain({'action': 'RESET', 'address': 2})
    hardware.send_domain({'action': 'STATUS', 'address': 6})
    assert hardware.serial.write.call_args.args[0].endswith(b' 6 STATUS\n')


def test_simulation_wire_format_is_preserved():
    assert SimulationAdapter().encode({'action':'OPEN','address':7}) == '0|7|1'


def test_partial_write_disconnects_and_never_completes(hardware):
    hardware.serial.write.side_effect = lambda data: len(data)-1
    with pytest.raises(IOError):
        hardware.send_domain({'action':'OPEN','address':1,'command_id':'op'})
    hardware.serial.close.assert_called_once()
    assert not hardware.pending
    assert hardware.observer.call_args_list[0].args[0].payload['hardware_error'] == 'COMMUNICATION_LOST'


def test_position_cache_and_serial_framing(hardware):
    hardware.serial.read_until.side_effect = [b'STATE - 1 CL', b'OSED\r\n', b'x' * 224,
                                             b'STATE - 1 OPENED\n', b'STATE - 1 UNKNOWN\n']
    assert hardware.read() is None
    receive(hardware, hardware.read())
    assert hardware.rack_states[1]['last_confirmed_state'] == 'CLOSED'
    assert hardware.read() is None
    assert hardware.read() is None
    receive(hardware, hardware.read())
    assert hardware.rack_states[1]['position_stale']
    assert hardware.rack_states[1]['last_confirmed_state'] == 'CLOSED'
