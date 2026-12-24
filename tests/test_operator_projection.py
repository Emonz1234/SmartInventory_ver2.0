"""Actual HTTP gate + operator projections; all records are in-memory fixtures."""
import copy
import time
from types import SimpleNamespace
from unittest.mock import Mock
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from ipc_core.auth_service import AuthService
from ipc_core.operator_api import sessions
from ipc_core.operator_projection import health_projection


@pytest.fixture
def records():
    def record(kind, identity, **data):
        return {'kind': kind, 'key': f'{kind}:{identity}', 'data': {'id': identity, **data}}
    return [
        record('auth', 7, password_hash='SECRET', grant='SECRET'),
        record('cabinet', 1, device_code='edge', device_type='SIMULATION', cabinet_index=1, cabinet_name='Own'),
        record('cabinet', 9, device_code='other', device_type='SIMULATION', cabinet_index=9, cabinet_name='FOREIGN'),
        record('rack', 11, cabinet_id=1, rack_code='1', rack_index=1),
        record('rack', 99, cabinet_id=9, rack_code='49', rack_index=1),
        record('shelf', 111, rack_id=11), record('shelf', 999, rack_id=99),
        record('bin', 1111, shelf_id=111, capacity=30), record('bin', 9999, shelf_id=999),
        record('item', 5, item_name='Shared product', min_qty=10, password_hash='SECRET'),
        record('stock', 10, item_id=5, bin_id=1111, quantity=6),
        record('stock', 20, item_id=5, bin_id=9999, quantity=999),
    ]


@pytest.fixture
def http_fixture(monkeypatch, records):
    from ipc_core.api import ownership
    from ipc_core.app.core.config import settings
    monkeypatch.setattr(settings, 'EDGE_API_TOKEN', 'fixture-device')
    auth = AuthService(None)
    auth.identity = Mock(return_value={'id': 7, 'version': 'v1', 'permissions': []})
    runtime = SimpleNamespace(auth=auth, online=False, settings=SimpleNamespace(SERVER_URL=''),
        store=SimpleNamespace(device_id='edge', device_type='IPCSIM', public_records=lambda: copy.deepcopy(records)),
        transactions=SimpleNamespace(repo=SimpleNamespace(transactions=lambda: [{'transaction_id': 'own-reference', 'ipc_id': 'edge'}])))
    original = copy.deepcopy(records)
    health = {'device_id': 'edge', 'device_type': 'IPCSIM', 'serial_connected': True, 'hardware_status': 'ONLINE',
        'pending_transactions': 3, 'secret': 'SECRET', 'simulation_states': [
            {'cabinet_index': 1, 'online': True, 'system_state': 'IDLE', 'current_gap': 6, 'secret': 'SECRET',
             'racks': {'1': {'position_mm': 0, 'secret': 'SECRET'}, '49': {'position_mm': 999}}},
            {'cabinet_index': 9, 'online': True, 'system_state': 'ERROR'}]}
    payloads = {
        '/api/device/snapshot': {'records': records, 'health': health, 'racks': {'1': {'temperature': 24, 'position': 10}, '49': {'temperature': 99}},
            'events': [{'body': 'SECRET'}], 'operation_history': [
                {'id': 'own', 'body': {'rack_id': 11, 'address': 1, 'action': 'OPEN', 'quantity': 99, 'authorization': 'SECRET'}},
                {'id': 'FOREIGN', 'body': {'rack_id': 99, 'address': 49, 'action': 'OPEN'}}]},
        '/api/system/health': health,
        '/api/cabinets': [{'id': 1, 'cabinet_name': 'Own', 'rack_count': 999, 'status': 'ACTIVE',
            'mechanical': health['simulation_states'][0]}, {'id': 9, 'cabinet_name': 'FOREIGN', 'rack_count': 99}],
        '/api/cabinets/1/racks': [{'id': 11, 'cabinet_id': 1, 'rack_index': 1, 'position': 3, 'secret': 'SECRET'},
                                 {'id': 99, 'cabinet_id': 9}],
        '/api/items': [{'id': 5, 'item_name': 'Shared product', 'secret': 'SECRET'}],
        '/api/items/9': {'id': 9, 'item_name': 'FOREIGN'},
        '/api/inventory': [{'item_id': 5, 'total_quantity': 1005, 'locations': [
            {'bin_id': 1111, 'quantity': 6, 'secret': 'SECRET'}, {'bin_id': 9999, 'quantity': 999}]}],
        '/api/bins': [{'id': 1111, 'bin_code': 'own'}, {'id': 9999, 'bin_code': 'FOREIGN'}],
        '/api/transactions': [{'id': 1, 'item_id': 5, 'reference_no': 'own-reference', 'quantity': 6},
                              {'id': 2, 'item_id': 5, 'reference_no': 'unknown-legacy-reference', 'quantity': 999}],
        '/api/telemetry/environment': {'count': 999, 'data': [{'id': 1, 'rack_id': 11, 'temperature': 24, 'movement_speed': 99}, {'id': 2, 'rack_id': 99, 'temperature': 99}]},
        '/api/telemetry/operation': {'count': 999, 'data': [{'rack_id': 11, 'movement_speed': 1, 'secret': 'SECRET'}, {'rack_id': 99, 'movement_speed': 999}]},
        '/api/serial/status': {'connected': True, 'port': 'SECRET', 'groups': {'1': True, '9': True}},
        '/api/dashboard/summary': {'inventory_summary': {'total_stock': 1005},
             'cabinet_status': {'active_groups': [{'id': 1}, {'id': 9}]}, 'environment_summary': {}, 'system_status': {}},
        '/api/operations/pending': [], '/api/summary': {'total_racks': 999},
        '/api/operator/operations': [{'id': 'local', 'ipc_id': 'edge', 'product_id': 5, 'location_id': 1111, 'quantity': 6, 'authorization': 'SECRET'},
                                      {'id': 'FOREIGN', 'ipc_id': 'other', 'product_id': 5, 'location_id': 9999}],
        '/api/private-debug': {'token': 'SECRET'},
    }
    app = FastAPI()
    app.state.runtime = runtime
    app.middleware('http')(ownership)
    for path, payload in payloads.items():
        # FastAPI must not interpret the closed-over fixture as a query field.
        def endpoint_factory(value):
            return lambda: copy.deepcopy(value)
        app.get(path)(endpoint_factory(payload))
    previous = dict(sessions)
    identity = {'id': 7, 'username': 'fixture', 'authenticated': True, 'roles': [], 'permissions': []}
    sessions['projection-fixture'] = {'identity': identity, 'version': 'v1', 'expires': time.monotonic() + 60}

    def permit(*permissions):
        identity['permissions'] = list(permissions)
        auth.identity.return_value['permissions'] = list(permissions)

    with TestClient(app) as client:
        yield SimpleNamespace(client=client, runtime=runtime, permit=permit, payloads=payloads,
            headers={'Authorization': 'Bearer fixture-device', 'X-Operator-Session': 'projection-fixture'})
    assert records == original, 'Operator projection must never mutate the sync/offline store'
    sessions.clear()
    sessions.update(previous)


def test_token_only_and_frontend_flags_cannot_select_internal_mode(http_fixture):
    w = http_fixture
    headers = {'Authorization': 'Bearer fixture-device', 'X-Internal-Sync': 'true', 'X-Service-Account': 'true'}
    response = w.client.get('/api/device/snapshot?internal=1&mode=machine', headers=headers)
    assert response.status_code == 403
    assert 'SECRET' not in response.text
    data = w.client.get('/api/system/health', headers=headers).json()
    assert set(data) == {'device_id', 'device_type'}


@pytest.mark.parametrize('permission', ['inventory.view', 'ipc.view', 'cabinet.view', 'environment.view'])
def test_snapshot_is_projected_per_permission_and_device(http_fixture, permission):
    w = http_fixture
    w.permit(permission)
    response = w.client.get('/api/device/snapshot', headers=w.headers)
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-store'
    assert 'SECRET' not in response.text and 'FOREIGN' not in response.text
    data = response.json()
    assert all(row['kind'] != 'auth' for row in data['records'])
    kinds = {r['kind'] for r in data['records']}
    assert ('item' in kinds) == (permission == 'inventory.view')
    assert bool(data['operation_history']) == (permission == 'ipc.view')
    assert ('simulation_states' in data['health']) == (permission == 'ipc.view')
    assert ('temperature' in data['racks'].get('1', {})) == (permission == 'environment.view')
    if permission == 'ipc.view':
        assert 'quantity' not in data['operation_history'][0]['body']
        assert set(data['health']['simulation_states'][0]['racks']) == {'1'}


def test_inventory_projection_keeps_minimum_location_and_availability(http_fixture):
    w = http_fixture
    w.permit('inventory.view')
    cabinets = w.client.get('/api/cabinets', headers=w.headers).json()
    assert len(cabinets) == 1 and cabinets[0]['rack_count'] == 1
    assert cabinets[0]['inventory_ready'] is True
    assert cabinets[0]['availability_status'] == 'READY'
    assert 'mechanical' not in cabinets[0]
    racks = w.client.get('/api/cabinets/1/racks', headers=w.headers).json()
    assert len(racks) == 1 and 'position' not in racks[0]
    inventory = w.client.get('/api/inventory', headers=w.headers).json()
    assert inventory[0]['total_quantity'] == 6
    assert inventory[0]['locations'] == [{'bin_id': 1111, 'quantity': 6}]
    rows = w.client.get('/api/operator/operations', headers=w.headers).json()
    assert len(rows) == 1 and 'authorization' not in rows[0]


def test_dashboard_totals_only_include_scoped_stock_and_topology(http_fixture):
    w = http_fixture
    w.permit('inventory.view', 'cabinet.view')
    result = w.client.get('/api/dashboard/summary', headers=w.headers).json()
    assert result['inventory_summary'] == {'total_items': 1, 'total_stock': 6, 'low_stock_count': 1}
    assert result['cabinet_status']['total_cabinets'] == 1
    assert result['cabinet_status']['active_cabinets'] == 1
    assert result['cabinet_status']['total_racks'] == 1
    assert 'environment_summary' not in result and 'system_status' not in result


@pytest.mark.parametrize('path', ['/api/items', '/api/inventory', '/api/bins', '/api/telemetry/operation', '/api/serial/status', '/api/cabinets'])
def test_direct_urls_require_the_corresponding_permission(http_fixture, path):
    w = http_fixture
    w.permit('environment.view')
    assert w.client.get(path, headers=w.headers).status_code == 403


def test_measurements_are_scoped_and_do_not_leak_motion_fields(http_fixture):
    w = http_fixture
    w.permit('environment.view')
    data = w.client.get('/api/telemetry/environment', headers=w.headers).json()
    assert data['count'] == 1
    assert data['data'][0]['temperature'] == 24
    assert data['data'][0]['cabinet_id'] == 1
    assert 'movement_speed' not in data['data'][0]


def test_foreign_detail_unknown_diagnostics_and_write_methods_are_denied(http_fixture):
    w = http_fixture
    w.permit('inventory.view', 'ipc.view')
    assert w.client.get('/api/items/9', headers=w.headers).status_code == 404
    assert w.client.get('/api/private-debug', headers=w.headers).status_code == 403
    for method in ('POST', 'PUT', 'PATCH', 'DELETE'):
        assert w.client.request(method, '/api/items', headers=w.headers, json={}).status_code == 409
    assert w.client.head('/api/telemetry/operation', headers={'Authorization': 'Bearer fixture-device'}).status_code == 403


def test_technical_diagnostics_exclude_unassigned_groups_and_connection_secret(http_fixture):
    w = http_fixture
    w.permit('ipc.view')
    data = w.client.get('/api/serial/status', headers=w.headers).json()
    assert data == {'connected': True, 'groups': {'1': True}}


def test_legacy_transaction_scope_requires_a_device_bound_journal_reference(http_fixture):
    w = http_fixture
    w.permit('inventory.view')
    rows = w.client.get('/api/transactions', headers=w.headers).json()
    assert len(rows) == 1 and rows[0]['quantity'] == 6


@pytest.mark.parametrize('context,system_state,current_command,expected', [
    ({}, 'ERROR', None, True),
    ({'error_code': 'COMMUNICATION_LOST'}, 'COMMUNICATION_LOST', {}, True),
    ({'error_code': 'COMMUNICATION_LOST'}, 'COMMUNICATION_LOST', None, False),
    (None, 'IDLE', None, False),
])
def test_inventory_availability_preserves_existing_json_truthiness(context, system_state, current_command, expected):
    from ipc_core.operator_projection import inventory_blocked
    assert bool(inventory_blocked([{'fault_context': context, 'system_state': system_state, 'current_command': current_command}])) is expected


def test_environment_summary_filters_before_selecting_latest():
    # A separate in-memory engine, never the configured edge engine/database.
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from ipc_core.app.database.database import Base
    from ipc_core.app.database.models.environment import EnvironmentSnapshot
    from ipc_core.app.api.dashboard import get_environment_summary
    engine = create_engine('sqlite://')
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add_all([EnvironmentSnapshot(rack_id=11, temperature=24), EnvironmentSnapshot(rack_id=99, temperature=99)])
        db.commit()
        assert get_environment_summary(db, {11})['temperature'] == 24
    engine.dispose()


def test_firmware_capability_reaches_only_users_with_device_access():
    capability = {'profile': 'MONITOR', 'rack_count': 3, 'recovery_required': True}
    scope = SimpleNamespace(groups={1}, addresses={'1'}, racks={101})
    data = {'device_type': 'IPC', 'hardware_capability': capability}
    assert health_projection(data, {'ipc.view'}, scope)['hardware_capability'] == capability
    assert 'hardware_capability' not in health_projection(data, {'inventory.view'}, scope)


@pytest.mark.parametrize('permissions,visible,allowed', [
    (('cabinet.control',), {'manual'}, {'manual'}),
    (('inventory.view', 'inventory.move'), {'manual', 'goods'}, {'manual', 'goods'}),
    (('inventory.view', 'cabinet.control'), {'manual', 'goods'}, {'manual'}),
    (('inventory.view',), {'manual', 'goods'}, set()),
])
def test_command_approval_permission_depends_on_the_command(http_fixture, permissions, visible, allowed):
    import threading
    from ipc_core.operator_api import router
    w = http_fixture
    w.client.app.include_router(router)
    w.permit(*permissions)
    w.runtime.operation_lock = threading.RLock()
    w.runtime.pending_approvals = lambda: [
        {'id': 'manual', 'state': 'pending', 'kind': None, 'action': 'OPEN', 'address': 1},
        {'id': 'goods', 'state': 'pending', 'kind': 'PUT', 'action': 'OPEN', 'address': 1, 'item_code': 'X'},
        {'id': 'foreign', 'state': 'pending', 'kind': None, 'action': 'OPEN', 'address': 49}]
    w.runtime.decide_approval = Mock(return_value='sent')
    rows = w.client.get('/api/operator/command-approvals', headers=w.headers).json()
    assert {r['id'] for r in rows} == visible
    for command_id in ('manual', 'goods', 'foreign'):
        w.permit(*permissions)
        w.runtime.decide_approval.reset_mock()
        response = w.client.post(f'/api/operator/command-approvals/{command_id}', json={'approve': True}, headers=w.headers)
        assert response.status_code == (200 if command_id in allowed else 403)
        assert w.runtime.decide_approval.called == (command_id in allowed)
    # The goods outcome always needs inventory.move, and a boolean plus a note.
    w.runtime.confirm_goods = Mock(return_value='sending')
    for command_id, body, ok in (('goods', {'success': True, 'note': 'Counted'}, 200), ('goods', {'success': 'yes', 'note': ''}, 400),
                                 ('foreign', {'success': True, 'note': 'Counted'}, 403)):
        w.permit(*permissions)
        response = w.client.post(f'/api/operator/command-approvals/{command_id}/confirm', json=body, headers=w.headers)
        assert response.status_code == (ok if 'inventory.move' in permissions else 403)
    assert w.runtime.confirm_goods.call_count == ('inventory.move' in permissions)
