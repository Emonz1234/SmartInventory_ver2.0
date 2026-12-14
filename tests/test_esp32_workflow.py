import pytest

from test_inventory_workflow import Workflow
from test_esp32_commands import hardware, receive as receive_hardware
from ipc_core.operation_history import history


@pytest.fixture
def physical(tmp_path, hardware):
    w = Workflow(tmp_path)
    w.runtime.settings.DEVICE_TYPE = 'IPC'
    w.runtime.store.device_type = 'IPC'
    w.runtime.recovery = None
    w.tx.recovery = None
    w.runtime.serial = hardware
    hardware.observer = w.runtime.record_serial
    return w


def receive(w, text):
    message = receive_hardware(w.runtime.serial, text)
    if message:
        w.runtime.record_serial(message)


@pytest.mark.parametrize('action,endpoint', [('OPEN', 'OPENED'), ('CLOSE', 'CLOSED')])
def test_durable_history_only_completes_on_result(physical, action, endpoint):
    w = physical
    assert w.runtime.store.execute_local('op', 103, action, w.runtime.send_checked) == 'local_sent'
    receive(w, f'ACK op 3 {action}')
    receive(w, f'STATE op 3 {endpoint}')
    assert history(w.runtime)[0]['execution_state'] == 'unconfirmed'
    receive(w, 'STATE op 2 OPENING')
    assert history(w.runtime)[0]['execution_state'] == 'moving'
    receive(w, 'RESULT old 3 SUCCESS')
    assert history(w.runtime)[0]['execution_state'] == 'moving'
    receive(w, 'RESULT op 3 SUCCESS')
    assert history(w.runtime)[0]['execution_state'] == 'completed'
    assert history(w.runtime)[0]['completed_at']


@pytest.mark.parametrize('kind,expected', [('PICK', 8), ('PUT', 12)])
def test_physical_inventory_waits_for_each_group_result(physical, kind, expected):
    w = physical
    row = w.start(kind=kind)
    tid, open_id = row['transaction_id'], row['motion_command_id']
    receive(w, f'ACK {open_id} 3 OPEN')
    receive(w, f'STATE {open_id} 3 OPENED')
    assert w.tx.get(tid)['operation_status'] == 'EXECUTING'
    assert w.qty() == 10
    receive(w, f'RESULT {open_id} 3 SUCCESS')
    assert w.tx.get(tid)['operation_status'] == 'AWAITING_CONFIRMATION'
    w.tx.confirm(1, tid, True, 'Physical count verified', decision_pending=True)
    assert w.qty() == expected
    w.tx.finish(1, tid, 'CLOSE')
    close_id = w.tx.get(tid)['motion_command_id']
    assert close_id != open_id
    receive(w, f'ACK {close_id} 3 CLOSE')
    receive(w, f'STATE {close_id} 3 CLOSED')
    receive(w, f'RESULT {open_id} 3 SUCCESS')
    assert w.tx.get(tid)['operation_status'] == 'EXECUTING'
    receive(w, f'RESULT {close_id} 3 SUCCESS')
    assert w.tx.get(tid)['operation_status'] == 'COMPLETED'
    assert w.qty() == expected


@pytest.mark.parametrize('code', ['OPEN_TIMEOUT', 'GAS_ALERT', 'LIMIT_CONFLICT'])
def test_late_step_failure_after_target_endpoint(physical, code):
    w = physical
    row = w.start()
    tid, key = row['transaction_id'], row['motion_command_id']
    receive(w, f'ACK {key} 3 OPEN')
    receive(w, f'STATE {key} 3 OPENED')
    receive(w, f'ERROR {key} 3 {code}')
    assert w.tx.get(tid)['operation_status'] == 'EXECUTING'
    receive(w, f'RESULT {key} 3 FAILED')
    assert w.tx.get(tid)['operation_status'] == 'FAILED'
    assert w.qty() == 10


def test_disconnect_stays_uncertain_after_status(physical):
    w = physical
    row = w.start()
    tid = row['transaction_id']
    w.runtime.serial.disconnect()
    receive(w, 'STATE status 3 OPENED')
    assert w.tx.get(tid)['operation_status'] == 'UNCERTAIN'
    assert w.qty() == 10


def test_disconnect_after_open_invalidates_confirmation(physical):
    w = physical
    row = w.start()
    tid, key = row['transaction_id'], row['motion_command_id']
    receive(w, f'ACK {key} 3 OPEN')
    receive(w, f'RESULT {key} 3 SUCCESS')
    assert w.tx.get(tid)['operation_status'] == 'AWAITING_CONFIRMATION'
    w.runtime.serial.disconnect()
    assert w.tx.get(tid)['operation_status'] == 'UNCERTAIN'
    assert w.qty() == 10


def test_position_cache_survives_ipc_restart(tmp_path, hardware):
    from types import SimpleNamespace
    from ipc_core.runtime import Runtime
    from ipc_core.app.serial.serial_manager import SerialManager
    cfg = SimpleNamespace(DB_PATH=str(tmp_path/'physical.db'), DEVICE_ID='physical', DEVICE_TYPE='IPC')
    runtime = Runtime(cfg, hardware)
    runtime.record_serial(receive_hardware(hardware, 'STATE - 1 OPENED'))
    restored = SerialManager('COM9')
    Runtime(cfg, restored)
    assert restored.rack_states[1]['last_confirmed_state'] == 'OPENED'
    assert restored.rack_states[1]['position_stale']
