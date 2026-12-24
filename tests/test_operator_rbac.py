"""Local IPC command/maintenance gates; snapshots remain the authority."""
import time
import threading
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import Mock
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from ipc_core.operator_api import router, sessions


@pytest.fixture
def local_client():
    app = FastAPI()
    app.include_router(router)
    auth = Mock()
    auth.identity.return_value = {'id': 7, 'version': 'v1'}
    app.state.runtime = SimpleNamespace(auth=auth, serial=SimpleNamespace(connected=True),
                                      faults=Mock(), transactions=Mock(), recovery=Mock(),
                                      pending_approvals=Mock(return_value=[]), finish_command=Mock(),
                                      operation_lock=threading.RLock())
    sessions['rbac-test-session'] = {'identity': {'id': 7, 'username': 'test'}, 'version': 'v1',
                                    'expires': time.monotonic() + 60}
    with TestClient(app) as client:
        yield client, app.state.runtime
    sessions.pop('rbac-test-session', None)


@pytest.mark.parametrize('path,data,permission', [
    ('/maintenance/acknowledge', {'address': 1, 'occurrence_id': 1}, 'cabinet.control'),
    ('/device-commands', {'kind': 'VENTILATE', 'rack_id': 1, 'request_key': 'key'}, 'cabinet.control'),
    ('/device-commands', {'kind': 'OPEN', 'rack_id': 1, 'request_key': 'key'}, 'cabinet.control'),
    ('/simulation-recovery', {'cabinet_index': 1}, 'cabinet.control'),
    ('/simulation-check', {'cabinet_index': 1}, 'cabinet.control'),
    ('/simulation-stop', {'address': 1}, 'cabinet.control'),
    ('/operations', {'kind': 'PUT'}, 'inventory.move'),
    ('/operations/one/confirm', {'success': True}, 'inventory.move'),
    ('/operations/one/finish', {'action': 'CLOSE'}, 'inventory.move'),
    ('/command-approvals/one/finish', {'action': 'CLOSE'}, 'inventory.move'),
])
def test_missing_permission_returns_403_before_any_motion(local_client, path, data, permission):
    client, runtime = local_client
    runtime.auth.authorize.side_effect = ValueError('Local permission denied')
    response = client.post('/api/operator' + path, json=data, headers={'X-Operator-Session': 'rbac-test-session'})
    assert response.status_code == 403
    runtime.auth.authorize.assert_called_once_with(7, permission)
    assert not runtime.recovery.mock_calls
    assert not runtime.faults.mock_calls
    assert not runtime.transactions.mock_calls


def test_received_role_change_invalidates_existing_local_session(local_client):
    client, runtime = local_client
    runtime.auth.identity.return_value = {'id': 7, 'version': 'v2'}
    response = client.post('/api/operator/device-commands', json={'kind': 'OPEN'},
                           headers={'X-Operator-Session': 'rbac-test-session'})
    assert response.status_code == 403
    runtime.auth.authorize.assert_not_called()
    assert 'rbac-test-session' not in sessions


@pytest.mark.parametrize('cause', ['expired', 'deleted', 'locked', 'password', 'logout'])
def test_invalid_session_cannot_execute(local_client, cause):
    client, runtime = local_client
    if cause == 'expired':
        sessions['rbac-test-session']['expires'] = 0
    elif cause in {'deleted', 'locked'}:
        runtime.auth.identity.side_effect = ValueError('No account in snapshot')
    elif cause == 'password':
        runtime.auth.identity.return_value = {'id': 7, 'version': 'new-credentials'}
    else:
        client.post('/api/operator/logout', headers={'X-Operator-Session': 'rbac-test-session'})
    response = client.post('/api/operator/device-commands', json={'kind': 'OPEN'},
                           headers={'X-Operator-Session': 'rbac-test-session'})
    assert response.status_code == 403
    runtime.auth.authorize.assert_not_called()
    runtime.recovery.send.assert_not_called()
    runtime.transactions.start.assert_not_called()


@pytest.mark.parametrize('path,data', [
    ('/simulation-check', {'cabinet_index': 1}),
    ('/device-commands', {'kind': 'OPEN', 'rack_id': 1, 'request_key': 'fixture-request'}),
    ('/operations', {'kind': 'PUT'}),
    ('/operations/fixture/confirm', {'success': True}),
    ('/operations/fixture/finish', {'action': 'CLOSE'}),
    ('/command-approvals/fixture/finish', {'action': 'CLOSE'}),
    ('/simulation-recovery', {'cabinet_index': 1}),
])
def test_revocation_while_waiting_for_lock_prevents_dispatch(local_client, path, data):
    client, runtime = local_client

    @contextmanager
    def changed_while_waiting():
        runtime.auth.identity.return_value = {'id': 7, 'version': 'revoked'}
        yield

    runtime.recovery.groups.return_value = [1]
    runtime.operation_lock = changed_while_waiting()
    runtime.auth.identity.return_value = {'id': 7, 'version': 'v1'}
    response = client.post('/api/operator' + path, json=data,
                           headers={'X-Operator-Session': 'rbac-test-session'})
    assert response.status_code == 403
    runtime.recovery.send.assert_not_called()
    runtime.recovery.recover.assert_not_called()
    runtime.transactions.start.assert_not_called()
    runtime.transactions.confirm.assert_not_called()
    runtime.transactions.finish.assert_not_called()
    runtime.finish_command.assert_not_called()


def test_allowed_check_keeps_existing_payload_and_response(local_client):
    client, runtime = local_client
    runtime.recovery.groups.return_value = [1]
    runtime.recovery.send.return_value = 'request-unchanged'
    response = client.post('/api/operator/simulation-check', json={'cabinet_index': 1},
                           headers={'X-Operator-Session': 'rbac-test-session'})
    assert response.status_code == 200
    assert response.json() == {'request_id': 'request-unchanged', 'state': 'REQUESTED'}
    runtime.recovery.send.assert_called_once_with(1, 'REQUEST_STATE')


def test_unavailable_snapshot_never_falls_back_to_cached_session(local_client):
    import sqlite3
    client, runtime = local_client
    runtime.auth.identity.side_effect = sqlite3.OperationalError('test unavailable')
    response = client.get('/api/operator/session', headers={'X-Operator-Session': 'rbac-test-session'})
    assert response.status_code == 503
    assert 'test unavailable' not in response.text
    runtime.auth.authorize.assert_not_called()


@pytest.mark.parametrize('path,permission', [
    ('/api/items', 'inventory.view'),
    ('/api/items/3', 'inventory.view'),
    ('/api/inventory', 'inventory.view'),
    ('/api/bins/4', 'inventory.view'),
    ('/api/transactions', 'inventory.view'),
    ('/api/environment/latest', 'environment.view'),
    ('/api/telemetry/environment', 'environment.view'),
    ('/api/history/1', 'environment.view'),
    ('/api/faults/overview', 'ipc.view'),
    ('/api/faults/12', 'ipc.view'),
])
def test_read_access_requires_session_and_permission(local_client, monkeypatch, path, permission):
    # A separate app has no edge lifespan, DB initialization, Serial or MQTT.
    from ipc_core.api import ownership
    _, runtime = local_client
    sessions['rbac-test-session']['identity']['permissions'] = [permission]
    app = FastAPI()
    app.state.runtime = runtime
    app.middleware('http')(ownership)
    app.get(path)(lambda: {'fixture': True})
    # This pre-existing test isolates the gate. Projections have dedicated
    # tests exercising the real middleware with device-scoped records.
    monkeypatch.setattr('ipc_core.api.project_operator', lambda path, data, runtime, permissions: data)
    with TestClient(app) as client:
        assert client.get(path).status_code == 403
        runtime.auth.authorize.assert_not_called()
        headers = {'X-Operator-Session': 'rbac-test-session'}
        runtime.auth.authorize.side_effect = ValueError('Local permission denied')
        assert client.get(path, headers=headers).status_code == 403
        runtime.auth.authorize.assert_called_with(7, permission)
        runtime.auth.authorize.side_effect = None
        assert client.get(path, headers=headers).json() == {'fixture': True}


@pytest.mark.parametrize('permissions', [None, 'inventory.move', {'inventory.move': True}, [True]])
def test_malformed_grants_fail_closed(permissions):
    from ipc_core.auth_service import AuthService
    auth = AuthService(None)
    auth.identity = Mock(return_value={'id': 7, 'permissions': permissions})
    with pytest.raises(ValueError, match='permission denied'):
        auth.authorize(7, 'inventory.move')
