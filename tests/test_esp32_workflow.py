import json
import time
from datetime import datetime, timedelta, timezone

import pytest

from test_inventory_workflow import Workflow
from test_esp32_commands import hardware, receive as receive_hardware
from ipc_core.operation_history import history
from ipc_core.protocol import encode, envelope, topic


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


def test_stationary_rack_1_reports_unknown_without_cancelling_the_transaction(physical):
    w = physical
    row = w.start(address=1)
    tid, key = row['transaction_id'], row['motion_command_id']
    receive(w, f'ACK {key} 1 OPEN')
    receive(w, f'RESULT {key} 1 SUCCESS')
    # The Master carries rack 1, which never moves: every STATUS reports it as UNKNOWN.
    receive(w, 'STATE - 1 UNKNOWN')
    assert w.tx.get(tid)['operation_status'] == 'AWAITING_CONFIRMATION'
    w.tx.confirm(1, tid, True, 'Counted', keep_open=True)
    assert w.qty(1) == 8


def test_moving_rack_that_becomes_unknown_invalidates_confirmation(physical):
    w = physical
    row = w.start()
    tid, key = row['transaction_id'], row['motion_command_id']
    receive(w, f'ACK {key} 3 OPEN')
    receive(w, f'RESULT {key} 3 SUCCESS')
    receive(w, 'STATE - 3 UNKNOWN')
    assert w.tx.get(tid)['operation_status'] == 'UNCERTAIN'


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


def server_command(w, command_id, action, **extra):
    w.runtime.connected, w.runtime.lease_until = True, time.time() + 30
    payload = {'rack_id': 103, 'address': 3, 'action': action, **extra,
               'expires_at': (datetime.now(timezone.utc) + timedelta(seconds=30)).isoformat()}
    w.runtime.receive(topic('inventory-sim', 'down', 'command'), encode(
        envelope('inventory-sim', 'IPC', 'command.execute', payload, command_id=command_id, revision=1)))


def progress(w):
    return [(r['execution'], r['finished'], r['device']['online'], r['device']['is_moving'])
            for r in w.runtime.pending_approvals()]


GOODS = {'kind': 'PUT', 'details': {'item_code': 'BR-A01', 'quantity': 4}}


@pytest.mark.parametrize('action,extra', [('OPEN', GOODS), ('OPEN', {}), ('CLOSE', {})])
def test_server_command_is_written_only_after_local_approval(physical, action, extra):
    w, write = physical, physical.runtime.serial.serial.write
    write.reset_mock()
    server_command(w, 'op', action, **extra)
    write.assert_not_called()
    held, = w.runtime.pending_approvals()
    assert (held['state'], held['kind'], held['action'], held['address']) == ('pending', extra.get('kind'), action, 3)

    assert w.runtime.decide_approval('op', True) == 'sent'
    write.assert_called_once_with(f'CMD op 3 {action}\n'.encode())
    assert progress(w) == [('sent', False, True, False)]
    receive(w, f'ACK op 3 {action}')
    receive(w, f"STATE op 3 {'OPENING' if action == 'OPEN' else 'CLOSING'}")
    assert progress(w) == [('moving', False, True, True)]
    receive(w, f"STATE op 3 {'OPENED' if action == 'OPEN' else 'CLOSED'}")
    receive(w, 'RESULT op 3 SUCCESS')
    assert progress(w) == [('completed', True, True, False)]


@pytest.mark.parametrize('action,extra', [('OPEN', GOODS), ('OPEN', {}), ('CLOSE', {})])
def test_rejected_server_command_never_reaches_serial(physical, action, extra):
    w, write = physical, physical.runtime.serial.serial.write
    write.reset_mock()
    server_command(w, 'op', action, **extra)
    assert w.runtime.decide_approval('op', False) == 'cancelled'
    with pytest.raises(ValueError):
        w.runtime.decide_approval('op', True)
    write.assert_not_called()
    assert w.runtime.pending_approvals() == [] and w.qty() == 10
    with w.runtime.store.transaction() as db:
        row = db.execute("SELECT state,result FROM edge_operations WHERE id='op'").fetchone()
    assert row['state'] == 'expired' and json.loads(row['result'])['not_executed'] is True


def test_approved_command_shows_hardware_failure(physical):
    w = physical
    server_command(w, 'op', 'OPEN')
    w.runtime.decide_approval('op', True)
    receive(w, 'ACK op 3 OPEN')
    receive(w, 'RESULT op 3 FAILED')
    assert progress(w)[0][:2] == ('fault', True)


def confirmed(w, kind='PICK'):
    """PUT/PICK with the rack open and the goods counted, waiting for the close decision."""
    row = w.start(kind=kind)
    tid, key = row['transaction_id'], row['motion_command_id']
    receive(w, f'ACK {key} 3 OPEN')
    receive(w, f'RESULT {key} 3 SUCCESS')
    w.tx.confirm(1, tid, True, 'Physical count verified', decision_pending=True)
    return tid


def assert_sent_to_server(w, tid, close_result, quantity=8):
    """The goods result survives the failed close, exactly once, with its OPEN evidence."""
    row = w.tx.get(tid)
    evidence = json.loads(row['evidence'])
    assert (row['operation_status'], row['phase'], w.qty()) == ('COMPLETED', 'CLOSE_FAILED', quantity)
    assert (evidence['hardware_command'], evidence['hardware_result'], evidence['close_result']) == ('OPEN', 'SUCCESS', close_result)
    w.runtime.sync.ready, w.runtime.sync.hello_at = True, time.time()
    message = w.runtime.sync.next_message()
    assert (message['message_type'], message['message_id']) == ('events.transaction', tid)
    with w.runtime.store.transaction() as db:
        assert w.tx.repo.active(db) is None
    return evidence


@pytest.mark.parametrize('kind,quantity', [('PICK', 8), ('PUT', 12)])
@pytest.mark.parametrize('result', ['FAILED', 'ABORTED'])
def test_failed_close_keeps_the_confirmed_goods_result(physical, result, kind, quantity):
    w = physical
    tid = confirmed(w, kind)
    w.tx.finish(1, tid, 'CLOSE')
    key = w.tx.get(tid)['motion_command_id']
    receive(w, f'ACK {key} 3 CLOSE')
    receive(w, f'ERROR {key} 3 CLOSE_TIMEOUT')
    receive(w, f'RESULT {key} 3 {result}')
    assert assert_sent_to_server(w, tid, result, quantity)['close_error'] == 'CLOSE_TIMEOUT'


def test_link_lost_while_closing_keeps_the_confirmed_goods_result(physical):
    w = physical
    tid = confirmed(w)
    w.tx.finish(1, tid, 'CLOSE')
    w.runtime.serial.disconnect()
    assert_sent_to_server(w, tid, 'UNKNOWN')


def test_serial_write_failure_on_close_keeps_the_confirmed_goods_result(physical):
    w = physical
    tid = confirmed(w)
    w.runtime.serial.serial.write.side_effect = lambda data: len(data) - 1
    with pytest.raises(ValueError, match='uncertain'):
        w.tx.finish(1, tid, 'CLOSE')
    assert_sent_to_server(w, tid, 'UNKNOWN')


def test_restart_while_closing_keeps_the_confirmed_goods_result(physical):
    w = physical
    tid = confirmed(w)
    w.tx.finish(1, tid, 'CLOSE')
    writes = w.runtime.serial.serial.write.call_count
    w.tx.recover()
    assert w.runtime.serial.serial.write.call_count == writes
    assert_sent_to_server(w, tid, 'UNKNOWN')


def test_refused_close_was_never_sent_and_can_be_chosen_again(physical):
    w = physical
    tid = confirmed(w)
    w.runtime.serial.rack_states.setdefault(3, {})['infrared_detected'] = True
    with pytest.raises(ValueError, match='infrared'):
        w.tx.finish(1, tid, 'CLOSE')
    row = w.tx.get(tid)
    assert (row['operation_status'], row['phase'], w.qty()) == ('CONFIRMED', 'DECISION', 8)
    w.runtime.serial.rack_states[3]['infrared_detected'] = False
    w.tx.finish(1, tid, 'CLOSE')
    receive(w, f"ACK {row['motion_command_id']} 3 CLOSE")
    receive(w, f"RESULT {row['motion_command_id']} 3 SUCCESS")
    row = w.tx.get(tid)
    assert (row['operation_status'], row['phase'], w.qty()) == ('COMPLETED', 'CLOSE', 8)


def settled_goods_command(w, command_id='op', state='confirmed', address=3):
    server_command(w, command_id, 'OPEN', **GOODS, **({} if address == 3 else {'rack_id': 100 + address, 'address': address}))
    w.runtime.decide_approval(command_id, True)
    receive(w, f'ACK {command_id} {address} OPEN')
    receive(w, f'RESULT {command_id} {address} SUCCESS')
    with pytest.raises(ValueError):
        w.runtime.finish_command(command_id, 'CLOSE')  # the goods outcome comes first
    with w.runtime.store.transaction() as db:
        db.execute('UPDATE edge_operations SET state=? WHERE id=?', (state, command_id))


@pytest.mark.parametrize('state', ['confirmed', 'failed'])
@pytest.mark.parametrize('action', ['CLOSE', 'KEEP_OPEN'])
@pytest.mark.parametrize('address', [1, 3])
def test_operator_keeps_open_or_closes_after_a_server_goods_command(physical, state, action, address):
    w, write = physical, physical.runtime.serial.serial.write
    settled_goods_command(w, state=state, address=address)
    receive(w, f"STATE - {address} {'UNKNOWN' if address == 1 else 'OPENED'}")
    row, = w.runtime.pending_approvals()
    assert row['awaiting_decision'] and not row['awaiting_confirmation']
    write.reset_mock()
    assert w.runtime.finish_command('op', action) == action
    sent = [call.args[0].decode().split() for call in write.call_args_list]
    assert [frame[2:] for frame in sent] == ([[str(address), 'CLOSE']] if action == 'CLOSE' else [])
    assert w.runtime.pending_approvals() == []
    with pytest.raises(ValueError):
        w.runtime.finish_command('op', 'CLOSE')


def test_close_decision_disappears_once_the_cabinet_moves_again(physical):
    w = physical
    settled_goods_command(w)
    assert w.runtime.pending_approvals()[0]['awaiting_decision']
    w.runtime.store.execute_local('later', 103, 'CLOSE', w.runtime.send_checked)
    assert w.runtime.pending_approvals() == []


def test_refused_close_keeps_the_decision(physical):
    w = physical
    settled_goods_command(w)
    w.runtime.serial.rack_states.setdefault(3, {})['infrared_detected'] = True
    with pytest.raises(ValueError, match='infrared'):
        w.runtime.finish_command('op', 'CLOSE')
    assert w.runtime.pending_approvals()[0]['awaiting_decision']


def infrared(w, address, detected):
    receive(w, json.dumps({'type': 'telemetry', 'rack_id': address, 'infrared_detected': detected}))


def open_faults(w):
    with w.runtime.store.transaction() as db:
        return [row['address'] for row in db.execute(
            'SELECT address FROM fault_occurrences WHERE resolved_at IS NULL ORDER BY address')]


def test_rack_accepts_commands_again_once_the_person_has_left(physical):
    w = physical
    move = {'rack_id': 102, 'address': 2, 'action': 'OPEN'}
    infrared(w, 2, True)
    with pytest.raises(ValueError, match='infrared'):
        w.runtime.send_checked({**move, 'command_id': 'blocked'})
    receive(w, 'ERROR blocked 2 PERSON_DETECTED')
    infrared(w, 2, False)
    w.runtime.send_checked({**move, 'command_id': 'clear'})
    assert w.runtime.serial.serial.write.call_args.args[0] == b'CMD clear 2 OPEN\n'


def test_error_names_the_commanded_rack_not_the_one_with_the_person(physical):
    w = physical
    w.runtime.send_checked({'rack_id': 102, 'address': 2, 'action': 'OPEN', 'command_id': 'op'})
    receive(w, 'ACK op 2 OPEN')
    receive(w, 'ERROR op 2 PERSON_DETECTED')
    receive(w, 'RESULT op 2 FAILED')
    infrared(w, 3, True)
    states = w.runtime.serial.rack_states
    assert states[3]['infrared_detected'] and not states[2].get('infrared_detected')


def test_person_beside_a_stationary_rack_blocks_commands_without_a_fault(physical):
    w = physical
    infrared(w, 2, True)
    assert open_faults(w) == [] and not w.runtime.hardware_fault
    with w.runtime.store.transaction() as db:
        sent = json.loads(db.execute('SELECT body FROM edge_runtime ORDER BY rowid DESC LIMIT 1').fetchone()[0])
    assert sent['payload']['is_obstructed'] == 0  # raises no Server alarm
    with pytest.raises(ValueError, match='infrared'):
        w.runtime.send_checked({'rack_id': 102, 'address': 2, 'action': 'OPEN', 'command_id': 'op'})


def test_rejected_command_is_not_a_person_fault(physical):
    w = physical
    w.runtime.send_checked({'rack_id': 102, 'address': 2, 'action': 'OPEN', 'command_id': 'op'})
    receive(w, 'ERROR op 2 PERSON_DETECTED')
    receive(w, 'RESULT op 2 REJECTED')
    infrared(w, 3, True)
    assert open_faults(w) == [] and not w.runtime.hardware_fault


def test_person_who_stops_a_moving_rack_is_a_fault_until_that_aisle_is_clear(physical):
    w = physical
    w.runtime.send_checked({'rack_id': 102, 'address': 2, 'action': 'OPEN', 'command_id': 'op'})
    receive(w, 'ACK op 2 OPEN')
    receive(w, 'ERROR op 2 PERSON_DETECTED')
    receive(w, 'RESULT op 2 FAILED')
    infrared(w, 3, True)
    assert open_faults(w) == [3] and w.runtime.hardware_fault
    receive(w, '{"type":"telemetry","rack_id":1,"temperature":28,"humidity":60,"infrared_detected":false}')
    infrared(w, 3, True)  # sent again after an IPC reconnect
    infrared(w, 2, True)  # someone else, with everything already stopped
    assert open_faults(w) == [3] and w.runtime.hardware_fault
    infrared(w, 3, False)
    assert open_faults(w) == [] and not w.runtime.hardware_fault


def test_approval_waits_while_a_person_is_in_the_aisle(physical):
    w = physical
    server_command(w, 'op', 'OPEN')
    infrared(w, 3, True)
    writes = w.runtime.serial.serial.write.call_count
    with pytest.raises(ValueError, match='infrared'):
        w.runtime.decide_approval('op', True)
    assert w.runtime.serial.serial.write.call_count == writes
    with w.runtime.store.transaction() as db:
        assert not db.execute("SELECT 1 FROM edge_operations WHERE id='op'").fetchone()  # never sent, not uncertain
    infrared(w, 3, False)
    assert w.runtime.decide_approval('op', True) == 'sent'
