import json
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from starlette.requests import Request
from ipc_core.store import Store, RevisionGap
from ipc_core.protocol import envelope, checksum, encode, decode, validate, topic
from ipc_core.adapters import HardwareAdapter, SimulationAdapter
from ipc_core.runtime import Runtime
from ipc_core.operator_api import device_command, sessions


def snapshot(device="sim-a", rev=1, records=None, **overrides):
    records = records if records is not None else [{"key": "rack:1", "kind": "rack", "domain": "IPCSIM", "data": {"id": 1}}]
    message = envelope(device, "IPCSIM", "sync.full", dict(index=0, count=1, digest=checksum(records), records=records),
                       dataset_id=device, revision=rev, sync_id=f"sync-{rev}")
    message.update(overrides)
    return message


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path / "edge.sqlite3", "sim-a", "IPCSIM")


def test_database_identity_and_independence(tmp_path):
    a = Store(tmp_path / "a.db", "sim-a", "IPCSIM")
    b = Store(tmp_path / "b.db", "sim-b", "IPCSIM")
    a.apply(snapshot())
    assert b.records() == []
    with pytest.raises(ValueError):
        Store(tmp_path / "a.db", "other", "IPC")


def test_control_messages_bypass_backlog_and_heartbeat_is_coalesced(store):
    for i in range(150):
        store.emit('events', 'events.serial', {'sequence': i})
    store.emit('status', 'status.heartbeat', {'serial_connected': False})
    latest = store.emit('status', 'status.heartbeat', {'serial_connected': True})
    ack = store.emit('ack', 'ack.applied', {}, correlation_id='snapshot')
    sync = store.emit('sync', 'sync.request', {}, dataset_id='sim-a', revision=0)
    pending = store.pending()
    assert [r['id'] for r in pending[:3]] == [latest['message_id'], ack['message_id'], sync['message_id']]
    with store.transaction() as db:
        assert db.execute("SELECT count(*) FROM edge_outbox WHERE channel='events'").fetchone()[0] == 150
        assert db.execute("SELECT count(*) FROM edge_outbox WHERE channel='status'").fetchone()[0] == 1


def test_outbox_retry_delay_survives_restart(store, monkeypatch):
    monkeypatch.setattr('ipc_core.store.time.time', lambda: 1000)
    msg = store.emit('events', 'events.serial', {})
    store.sent(msg['message_id'])
    reopened = Store(store.path, store.device_id, store.device_type)
    assert reopened.pending() == []
    monkeypatch.setattr('ipc_core.store.time.time', lambda: 1015)
    assert reopened.pending()[0]['id'] == msg['message_id']
    reopened.delivered(msg['message_id'])
    assert reopened.pending() == []


def test_existing_outbox_schema_is_upgraded_without_losing_events(tmp_path):
    path = tmp_path / 'old.db'
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE edge_outbox(id TEXT PRIMARY KEY, channel TEXT, body TEXT, attempts INTEGER DEFAULT 0)')
        msg = envelope('sim-a', 'IPCSIM', 'events.serial', {})
        db.execute('INSERT INTO edge_outbox(id,channel,body) VALUES(?,?,?)', (msg['message_id'], 'events', json.dumps(msg)))
    upgraded = Store(path, 'sim-a', 'IPCSIM')
    assert upgraded.pending()[0]['id'] == msg['message_id']
    upgraded.sent(msg['message_id'])
    assert upgraded.pending() == []


def test_pump_sends_fresh_heartbeat_before_backlog_and_keeps_unpublished_event(tmp_path):
    settings = SimpleNamespace(DB_PATH=str(tmp_path / 'pump.db'), DEVICE_ID='sim-a',
                               DEVICE_TYPE='IPCSIM')
    runtime = Runtime(settings, SimpleNamespace(connected=True))
    for i in range(120):
        runtime.store.emit('events', 'events.serial', {'sequence': i})
    runtime.connected = True
    waits = iter([False, True])
    runtime.stop_event = SimpleNamespace(wait=lambda _: next(waits))
    sent_channels = []

    def publish(route, raw, qos):
        sent_channels.append(route.rsplit('/', 1)[-1])
        return SimpleNamespace(wait_for_publish=lambda timeout: None,
                               is_published=lambda: route.endswith('/status'))

    runtime.client = SimpleNamespace(publish=publish)
    runtime.pump()
    assert sent_channels == ['status', 'status', 'events']  # handshake, heartbeat, business backlog
    with runtime.store.transaction() as db:
        assert db.execute("SELECT count(*) FROM edge_outbox WHERE channel='events' AND sent_at IS NULL").fetchone()[0] == 120
        assert db.execute("SELECT attempts FROM edge_outbox WHERE channel='status'").fetchone()[0] == 1


def test_repeated_clear_fault_frames_are_sent_once_but_faults_always(tmp_path):
    settings = SimpleNamespace(DB_PATH=str(tmp_path / 'faults.db'), DEVICE_ID='sim-a', DEVICE_TYPE='IPCSIM')
    runtime = Runtime(settings, SimpleNamespace(connected=True))
    runtime.store.apply(snapshot(records=[
        {'key': 'rack:1', 'kind': 'rack', 'domain': 'IPCSIM', 'data': {'id': 1, 'rack_code': '1'}}]))

    def sent(frame):
        runtime.record_serial(SimulationAdapter().parse(frame))
        with runtime.store.transaction() as db:
            return db.execute("SELECT count(*) FROM edge_outbox WHERE channel='events'").fetchone()[0]

    clear, fault = 'BRKSTT|1|0|0|0', 'BRKSTT|1|1|0|0'
    assert [sent(frame) for frame in (clear, clear, fault, fault, clear, clear)] == [1, 1, 2, 3, 4, 4]


def test_server_status_logs_follow_lease_and_sync_revision(tmp_path, capsys):
    settings = SimpleNamespace(DB_PATH=str(tmp_path / "runtime.db"), DEVICE_ID="sim-a", DEVICE_TYPE="IPCSIM")
    runtime = Runtime(settings, SimpleNamespace(connected=False))
    runtime.report_server_state()
    assert "[Server] MQTT status: offline" in capsys.readouterr().out

    runtime.store.apply(snapshot())
    runtime.connected = True
    runtime.lease_until = time.time() + 30
    runtime.remote_revision = 1
    runtime.report_server_state()
    output = capsys.readouterr().out
    assert "[Server] MQTT status: online" in output
    assert "[Server] Database synchronized at revision 1" in output

    runtime.lease_until = 0
    runtime.report_server_state()
    assert "[Server] MQTT status: offline" in capsys.readouterr().out


def test_full_sync_duplicate_stale_and_scope(store):
    msg = snapshot()
    assert store.apply(msg) == "applied"
    assert store.apply(msg) == "duplicate"
    store.apply(snapshot(rev=2, records=[]))
    assert store.records() == []
    assert store.apply(msg) == "stale"
    with pytest.raises(ValueError):
        store.apply(snapshot(device="other"))


def test_full_sync_reconciles_higher_local_revision_from_server(store):
    assert store.apply(snapshot(rev=4)) == "applied"
    lower_revision = snapshot(rev=2, records=[])
    assert store.apply(lower_revision, project=lambda db: None, allow_revision_reset=True) == "applied"
    assert store.revision() == 2


def test_batches_out_of_order_and_integrity(store):
    msg = snapshot()
    msg["payload"]["count"] = 2
    msg["payload"]["index"] = 1
    assert store.apply(msg) == "staged"
    assert store.records() == []
    msg["payload"]["index"] = 0
    msg["payload"]["records"] = []
    assert store.apply(msg) == "applied"
    assert len(store.records()) == 1
    broken = snapshot(rev=2)
    broken["payload"]["digest"] = "bad"
    with pytest.raises(ValueError):
        store.apply(broken)
    assert store.revision() == 1


def test_atomic_rollback_preserves_runtime_and_pending(store):
    store.apply(snapshot())
    with store.transaction() as db:
        db.execute("INSERT INTO edge_runtime(body) VALUES('{}')")
        db.execute("INSERT INTO edge_operations VALUES('op','{}','uncertain',NULL)")
    def crash(db):
        raise RuntimeError("crash during projection")
    with pytest.raises(RuntimeError):
        store.apply(snapshot(rev=2, records=[]), crash)
    assert store.revision() == 1 and len(store.records()) == 1
    store.apply(snapshot(rev=2, records=[]))
    with store.transaction() as db:
        assert db.execute("SELECT count(*) FROM edge_runtime").fetchone()[0] == 1
        assert db.execute("SELECT count(*) FROM edge_operations").fetchone()[0] == 1
        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def test_delta_gap_duplicates_tombstones(store):
    store.apply(snapshot())
    changes = dict(records=[], deleted=["rack:1"])
    msg = envelope("sim-a", "IPCSIM", "sync.delta", dict(**changes, digest=checksum(changes), base_revision=2), dataset_id="sim-a", revision=3)
    with pytest.raises(RevisionGap):
        store.apply(msg)
    msg["revision"], msg["payload"]["base_revision"] = 2, 1
    assert store.apply(msg) == "applied"
    assert store.records() == []
    assert store.apply(msg) == "duplicate"


def test_cross_domain_rejected(store):
    with pytest.raises(ValueError):
        store.apply(snapshot(records=[{"key": "stock:1", "domain": "IPC"}]))


def test_full_snapshot_repairs_read_model_at_same_revision(store):
    original = snapshot()
    store.apply(original)
    with store.transaction() as db:
        db.execute("DELETE FROM edge_records")
    assert store.revision() == 1
    assert store.apply(original) == "applied"
    assert len(store.records()) == 1


def test_physical_intent_never_replays_after_failure_or_restart(store):
    store.apply(snapshot())
    message = envelope("sim-a", "IPCSIM", "command.execute", {"rack_id": 1}, command_id="op-1", revision=1)
    sent = []
    def write_then_crash(body):
        sent.append(body)
        raise IOError("Lost confirmation after actual write")
    with pytest.raises(IOError):
        store.execute(message, write_then_crash, True)
    restarted = Store(store.path, "sim-a", "IPCSIM")
    assert restarted.execute(message, write_then_crash, True) == "uncertain"
    assert len(sent) == 1


def test_local_device_commands_work_offline_and_are_idempotent(store):
    store.apply(snapshot(records=[{
        "key": "rack:1", "kind": "rack", "domain": "IPCSIM",
        "data": {"id": 1, "rack_code": "7"}
    }]))
    sent = []

    assert store.execute_local("local-op-1", 1, "OPEN", sent.append) == "local_sent"
    restarted = Store(store.path, "sim-a", "IPCSIM")
    assert restarted.execute_local("local-op-1", 1, "OPEN", sent.append) == "local_sent"
    assert sent == [{"rack_id": 1, "address": 7, "action": "OPEN", "command_id": "local-op-1"}]


def test_local_device_command_resolves_serial_address_when_primary_key_differs(store):
    store.apply(snapshot(records=[{
        "key": "rack:259", "kind": "rack", "domain": "IPCSIM",
        "data": {"id": 259, "rack_code": "1"}
    }]))
    sent = []

    assert store.execute_local("local-address-op", 1, "OPEN", sent.append) == "local_sent"
    assert sent == [{"rack_id": 259, "address": 1, "action": "OPEN", "command_id": "local-address-op"}]


def test_local_uncertain_command_is_not_replayed_after_restart(store):
    store.apply(snapshot(records=[{
        "key": "rack:1", "kind": "rack", "domain": "IPCSIM",
        "data": {"id": 1, "rack_code": "7"}
    }]))
    sent = []

    def write_then_lose_result(body):
        sent.append(body)
        raise IOError("Serial result was lost")

    with pytest.raises(IOError):
        store.execute_local("local-op-2", 1, "CLOSE", write_then_lose_result)
    restarted = Store(store.path, "sim-a", "IPCSIM")
    assert restarted.execute_local("local-op-2", 1, "CLOSE", write_then_lose_result) == "local_uncertain"
    assert len(sent) == 1


def test_local_device_command_api_needs_no_server_but_checks_permission(store):
    store.apply(snapshot(records=[{
        "key": "rack:1", "kind": "rack", "domain": "IPCSIM",
        "data": {"id": 1, "rack_code": "7"}
    }]))
    sent = []
    from ipc_core.auth_service import AuthService
    from ipc_core.transaction_journal import LocalRepository
    import threading
    with store.transaction() as db:
        for uid, permissions in ((1, ['cabinet.control']), (2, [])):
            record = {'key': f'auth:{uid}', 'kind': 'auth', 'data': {'id': uid, 'version': 'v1', 'permissions': permissions}}
            db.execute('INSERT INTO edge_records VALUES(?,?,?)', ('sim-a', record['key'], json.dumps(record)))
    runtime = SimpleNamespace(
        store=store,
        auth=AuthService(store),
        transactions=SimpleNamespace(repo=LocalRepository(store)),
        operation_lock=threading.RLock(),
        serial=SimpleNamespace(connected=True),
        send_checked=lambda body: sent.append(body)
    )
    app = SimpleNamespace(state=SimpleNamespace(runtime=runtime))

    def request_for(token):
        return Request({
            "type": "http",
            "headers": [(b"x-operator-session", token.encode())],
            "app": app
        })

    expires = time.monotonic() + 60
    sessions["local-command-test"] = {
        "identity": {"id": 1, "permissions": ['cabinet.control']}, "version": 'v1',
        "expires": expires
    }
    sessions["local-command-viewer-test"] = {
        "identity": {"id": 2, "permissions": []}, "version": 'v1',
        "expires": expires
    }
    command = {"rack_id": 1, "kind": "OPEN", "request_key": "local-api-op"}
    try:
        assert device_command(request_for("local-command-test"), command)["state"] == "local_sent"
        assert device_command(request_for("local-command-test"), command)["state"] == "local_sent"
        assert sent == [{"rack_id": 1, "address": 7, "action": "OPEN", "command_id": "local-api-op"}]
        with pytest.raises(HTTPException) as error:
            device_command(request_for("local-command-viewer-test"), command)
        assert error.value.status_code == 403
    finally:
        sessions.pop("local-command-test", None)
        sessions.pop("local-command-viewer-test", None)


def test_offline_and_wrong_revision_commands_rejected(store):
    store.apply(snapshot())
    msg = envelope("sim-a", "IPCSIM", "command.execute", {"rack_id": 1}, command_id="op", revision=1)
    with pytest.raises(ValueError):
        store.execute(msg, lambda _: pytest.fail("Serial write"), False)
    msg["revision"] = 2
    with pytest.raises(RevisionGap):
        store.execute(msg, lambda _: pytest.fail("Serial write"), True)


def test_envelope_topic_and_registry_identity():
    msg = snapshot()
    raw = encode(msg)
    assert decode(raw) == msg
    legacy_raw = json.dumps({"message": msg, "signature": "legacy-signature"})
    assert decode(legacy_raw) == msg
    validate(topic("sim-a", "down", "sync"), decode(legacy_raw), "sim-a", "IPCSIM", "down")
    with pytest.raises(ValueError):
        validate(topic("other", "down", "sync"), msg, "sim-a", "IPCSIM", "down")
    with pytest.raises(ValueError):
        validate(topic("sim-a", "down", "sync"), msg, "sim-a", "IPC", "down")


def test_serial_adapters_keep_simulation_and_hardware_wire_protocols_distinct():
    command = {"address": 7, "action": "OPEN"}
    assert SimulationAdapter().encode(command) == "0|7|1"
    assert SimulationAdapter().encode({"address": 7, "action": "HOME"}) == "0|7|4"
    assert HardwareAdapter().encode({'address': 3, 'action': 'OPEN', 'command_id': 'edge-1'}) == 'CMD edge-1 3 OPEN'
    with pytest.raises(ValueError, match='Invalid Serial rack address'):
        HardwareAdapter().encode({**command, 'command_id': 'edge-1'})
    with pytest.raises(ValueError, match='does not support'):
        HardwareAdapter().encode({'address': 7, 'action': 'VENTILATE'})
    assert SimulationAdapter().parse("ENVSTT|7|22|60|80|Có").payload["smoke"] == 1
    assert HardwareAdapter().parse('{"rack_id":3,"temperature":22}').msg_type == "telemetry"


def test_simulation_guard_rejection_replies_not_executed_without_serial_write(tmp_path):
    settings = SimpleNamespace(DB_PATH=str(tmp_path / 'guard.db'), DEVICE_ID='sim-a', DEVICE_TYPE='IPCSIM')
    serial = SimpleNamespace(connected=True, send=lambda *a, **k: pytest.fail('Serial write'))
    runtime = Runtime(settings, serial)
    expires = (datetime.now(timezone.utc) + timedelta(seconds=30)).isoformat()
    msg = envelope('sim-a', 'IPCSIM', 'command.execute', {'rack_id': 9, 'address': 9, 'action': 'OPEN', 'expires_at': expires},
                   command_id='op-guard', revision=0)
    runtime.receive(topic('sim-a', 'down', 'command'), encode(msg))
    with runtime.store.transaction() as db:
        body = json.loads(db.execute("SELECT body FROM edge_outbox WHERE body LIKE '%events.command_result%'").fetchone()[0])
    assert body['payload']['state'] == 'expired' and body['payload']['not_executed'] is True
    assert 'Reconcile a fresh Simulation snapshot' in body['payload']['error']
    heartbeat = runtime.store.emit('status', 'status.heartbeat', {'serial_connected': True,
        'simulation_groups': sorted(s['cabinet_index'] for s in runtime.recovery.states() if s['online'])})
    assert heartbeat['payload']['simulation_groups'] == []


def test_synced_server_transactions_are_listed_read_only(tmp_path):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from ipc_core.app.database.database import Base
    from ipc_core.app.repositories.inventory_repository import InventoryRepository
    store = Store(tmp_path / 'tx.db', 'sim-a', 'IPCSIM')
    record = {'key': 'transaction:7', 'kind': 'transaction', 'domain': 'IPCSIM',
              'data': {'id': 7, 'item_id': 1, 'transaction_type': 'PUT', 'quantity': 4, 'bin_id': 1,
                       'reference_no': 'op-7', 'user': 'admin', 'created_at': '2026-10-31T09:00:00+00:00'}}
    with store.transaction() as db:
        db.execute('INSERT INTO edge_records VALUES(?,?,?)', ('sim-a', record['key'], json.dumps(record)))
    engine = create_engine(f"sqlite:///{tmp_path / 'tx.db'}")
    Base.metadata.create_all(engine)
    with sessionmaker(bind=engine)() as session:
        rows = InventoryRepository().get_synced_transactions(session)
    assert [(r['source'], r['transaction_type'], r['reference_no']) for r in rows] == [('SERVER', 'PUT', 'op-7')]
    with store.transaction() as db:
        auth = {'key': 'auth:3', 'kind': 'auth', 'data': {'id': 3, 'username': 'kho01'}}
        db.execute('INSERT INTO edge_records VALUES(?,?,?)', ('sim-a', auth['key'], json.dumps(auth)))
    assert store.usernames() == {3: 'kho01'}
    with sessionmaker(bind=engine)() as session:
        assert InventoryRepository().get_usernames(session) == {3: 'kho01'}


def test_server_goods_command_waits_for_ipc_operator_confirmation(tmp_path):
    settings = SimpleNamespace(DB_PATH=str(tmp_path / 'approval.db'), DEVICE_ID='sim-a', DEVICE_TYPE='IPCSIM')
    runtime = Runtime(settings, SimpleNamespace(connected=True, send=lambda *a, **k: pytest.fail('Serial write')))
    runtime.simulation_rejection = lambda body: None
    executed = []
    runtime.store.execute = lambda message, send, online: executed.append(message['command_id']) or 'sent'
    expires = (datetime.now(timezone.utc) + timedelta(seconds=120)).isoformat()
    payload = {'rack_id': 9, 'address': 9, 'action': 'OPEN', 'expires_at': expires, 'kind': 'PUT',
               'details': {'item_code': 'BR-A01', 'quantity': 4, 'cabinet_index': 1, 'rack_index': 2}}

    def results():
        with runtime.store.transaction() as db:
            rows = db.execute("SELECT body FROM edge_outbox WHERE body LIKE '%events.command_result%' ORDER BY rowid").fetchall()
        return [(json.loads(r[0])['command_id'], json.loads(r[0])['payload']['state']) for r in rows]

    for command_id in ('op-ok', 'op-cancel'):
        message = envelope('sim-a', 'IPCSIM', 'command.execute', payload, command_id=command_id, revision=0)
        runtime.receive(topic('sim-a', 'down', 'command'), encode(message))
    # Held, not executed; a redelivery only repeats the waiting state.
    runtime.receive(topic('sim-a', 'down', 'command'), encode(message))
    assert executed == [] and [state for _, state in results()] == ['awaiting_approval'] * 3
    pending = runtime.pending_approvals()
    assert [(p['id'], p['kind'], p['item_code'], p['rack_index']) for p in pending] == [
        ('op-ok', 'PUT', 'BR-A01', 2), ('op-cancel', 'PUT', 'BR-A01', 2)]

    assert runtime.decide_approval('op-ok', True) == 'sent'
    assert runtime.decide_approval('op-cancel', False) == 'cancelled'
    assert executed == ['op-ok'] and runtime.pending_approvals() == []
    assert results()[-2:] == [('op-ok', 'sent'), ('op-cancel', 'expired')]
    with runtime.store.transaction() as db:
        cancelled = json.loads(db.execute("SELECT result FROM edge_operations WHERE id='op-cancel'").fetchone()[0])
    assert cancelled['not_executed'] is True
    with pytest.raises(ValueError):
        runtime.decide_approval('op-cancel', True)
    # The Server restarts the response window on release, so its finalization carries a later expires_at.
    final = envelope('sim-a', 'IPCSIM', 'command.finalize', {'state': 'confirmed', 'command': {
        **payload, 'expires_at': (datetime.now(timezone.utc) + timedelta(seconds=150)).isoformat()}}, command_id='op-ok', revision=0)
    runtime.receive(topic('sim-a', 'down', 'command'), encode(final))
    with runtime.store.transaction() as db:
        assert db.execute("SELECT state FROM edge_operations WHERE id='op-ok'").fetchone()[0] == 'confirmed'


def test_held_server_goods_command_has_no_confirmation_deadline(tmp_path):
    settings = SimpleNamespace(DB_PATH=str(tmp_path / 'approval-late.db'), DEVICE_ID='sim-a', DEVICE_TYPE='IPCSIM')
    runtime = Runtime(settings, SimpleNamespace(connected=True, send=lambda *a, **k: pytest.fail('Serial write')))
    runtime.simulation_rejection = lambda body: None
    executed = []
    runtime.store.execute = lambda message, send, online: executed.append(message['command_id']) or 'sent'
    payload = {'rack_id': 9, 'address': 9, 'action': 'OPEN', 'kind': 'PICK', 'details': {},
               'expires_at': (datetime.now(timezone.utc) + timedelta(seconds=30)).isoformat()}
    message = envelope('sim-a', 'IPCSIM', 'command.execute', payload, command_id='op-late', revision=0)
    runtime.receive(topic('sim-a', 'down', 'command'), encode(message))
    # A redelivery after the Server deadline still waits instead of expiring.
    late = envelope('sim-a', 'IPCSIM', 'command.execute', {**payload, 'expires_at':
                    (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()}, command_id='op-late', revision=0)
    runtime.receive(topic('sim-a', 'down', 'command'), encode(late))
    assert [p['id'] for p in runtime.pending_approvals()] == ['op-late']
    with runtime.store.transaction() as db:
        stored = json.loads(db.execute("SELECT message FROM edge_command_approvals").fetchone()[0])
        stored['payload']['expires_at'] = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()
        db.execute("UPDATE edge_command_approvals SET message=?", (json.dumps(stored),))
    assert runtime.decide_approval('op-late', True) == 'sent' and executed == ['op-late']


def test_confirmed_command_stays_visible_until_simulation_finishes(tmp_path):
    settings = SimpleNamespace(DB_PATH=str(tmp_path / 'approval-progress.db'), DEVICE_ID='sim-a', DEVICE_TYPE='IPCSIM')
    runtime = Runtime(settings, SimpleNamespace(connected=True, send=lambda *a, **k: None))
    runtime.simulation_rejection = lambda body: None
    payload = {'rack_id': 9, 'address': 9, 'action': 'OPEN', 'kind': 'PUT', 'details': {'item_code': 'BR-A01'},
               'expires_at': (datetime.now(timezone.utc) + timedelta(seconds=30)).isoformat()}
    runtime.receive(topic('sim-a', 'down', 'command'), encode(
        envelope('sim-a', 'IPCSIM', 'command.execute', payload, command_id='op-run', revision=0)))
    stamp = datetime.now(timezone.utc).isoformat()

    def progress(state, result):
        with runtime.store.transaction() as db:
            db.execute("UPDATE edge_command_approvals SET state='approved'")
            db.execute("INSERT OR REPLACE INTO edge_operations VALUES('op-run',?,?,?)", ('{}', state, json.dumps(result) if result else None))
            db.execute("INSERT OR REPLACE INTO edge_operation_times(id,created_at,updated_at) VALUES('op-run',?,?)", (stamp, stamp))
        return [(r['state'], r.get('execution'), r.get('finished')) for r in runtime.pending_approvals()]

    assert progress('uncertain', None) == [('approved', 'sending', False)]
    assert progress('sent', None) == [('approved', 'sent', False)]
    assert progress('sent', {'state': 'sent', 'execution_state': 'moving'}) == [('approved', 'moving', False)]
    assert progress('sent', {'state': 'sent', 'execution_state': 'completed'}) == [('approved', 'completed', True)]
    with runtime.store.transaction() as db:
        db.execute("UPDATE edge_operation_times SET updated_at=?", ((datetime.now(timezone.utc) - timedelta(seconds=10)).isoformat(),))
    # Moved goods stay listed until the Server records the operator's outcome.
    assert [r['awaiting_confirmation'] for r in runtime.pending_approvals()] == [True]
    assert progress('confirmed', {'state': 'sent', 'execution_state': 'completed'}) == []


def test_reads_do_not_wait_for_a_writer(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    store = Store(tmp_path / 'read.db', 'sim-a', 'IPCSIM')
    with ThreadPoolExecutor(1) as pool, store.transaction() as db:
        db.execute("INSERT INTO edge_runtime(body) VALUES('{}')")
        assert pool.submit(store.records).result(timeout=2) == []


def test_operator_outcome_is_sent_before_a_telemetry_backlog(tmp_path):
    store = Store(tmp_path / 'backlog.db', 'sim-a', 'IPCSIM')
    for _ in range(120):
        store.emit('telemetry', 'telemetry.sample', {})
        store.emit('events', 'events.serial', {})
    outcome = store.emit('events', 'events.operation_confirm', {'command_id': 'c1'})
    assert store.pending()[0]['id'] == outcome['message_id']

def test_telemetry_in_flight_is_bounded(tmp_path):
    store = Store(tmp_path / 'window.db', 'sim-a', 'IPCSIM')
    for _ in range(120):
        store.emit('telemetry', 'telemetry.sample', {})
    first = store.pending()
    assert len(first) == 50
    for row in first:
        store.sent(row['id'])
    assert store.pending() == []
    heartbeat = store.emit('status', 'status.heartbeat', {})
    assert [row['id'] for row in store.pending()] == [heartbeat['message_id']]
    store.delivered(first[0]['id'])
    assert [row['channel'] for row in store.pending()] == ['status', 'telemetry']
