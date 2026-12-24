"""Online/offline authority with fake Server transport; no DB/Serial/MQTT."""
import threading
import urllib.error
import ssl
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import Mock
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from ipc_core import operator_api
from ipc_core.auth_service import AuthService, operator_authority
from ipc_core.operator_client import OperatorClient, ServerRejected, ServerUnreachable


@pytest.fixture
def online(monkeypatch):
    state = {'network': True, 'status': 200, 'active': True, 'grants': {'cabinet.control': ['SIMULATION']}, 'django': ['everything']}
    clients = []

    class Server:
        def __init__(self, url):
            self.uid = None
            self.cookies = Mock()
            clients.append(self)

        def response(self):
            if not state['network']:
                raise ServerUnreachable('fixture disconnected')
            if state['status'] != 200:
                raise ServerRejected('fixture rejected', state['status'])
            return {'id': self.uid, 'username': f'fixture-{self.uid}', 'authenticated': bool(self.uid and state['active']),
                    'role': 'Admin', 'permissions': state['django'], 'grants': state['grants']}

        def login(self, username, password):
            self.uid = {'a': 7, 'b': 8}.get(username)
            self.response()
            if not self.uid or password != 'fixture-password':
                raise ServerRejected('Invalid fixture credentials', 401)
            return self.response()

        def request(self, path, method='GET'):
            result = self.response()
            if method == 'DELETE':
                self.uid = None
            return result

    monkeypatch.setattr('ipc_core.operator_identity.OperatorClient', Server)
    auth = AuthService(None)
    snapshot = {'id': 7, 'username': 'a', 'version': 'snapshot-1', 'permissions': ['inventory.move'],
                'roles': ['Storekeeper'], 'grant': 'fixture-only-signed-grant'}
    auth.identity = Mock(side_effect=lambda user_id=None, username=None: dict(snapshot))

    def offline_login(username, password):
        if username != 'a' or password != 'fixture-password' or 7 in auth.offline_denied:
            raise ValueError('Offline account denied')
        return auth.public(snapshot)

    auth.login = Mock(side_effect=offline_login)
    app = FastAPI()
    app.include_router(operator_api.router)
    runtime = SimpleNamespace(settings=SimpleNamespace(SERVER_URL='http://server.invalid', DEVICE_TYPE='IPCSIM'),
                              auth=auth, online=False, serial=SimpleNamespace(connected=True),
                              store=Mock(), transactions=Mock(), recovery=Mock(), operation_lock=threading.RLock(), send_checked=Mock())
    runtime.transactions.repo.active.return_value = None
    runtime.store.transaction.return_value.__enter__ = Mock()
    runtime.store.transaction.return_value.__exit__ = Mock(return_value=False)
    runtime.store.execute_local.return_value = 'local_sent'
    app.state.runtime = runtime
    previous = dict(operator_api.sessions)
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, runtime=runtime, state=state, snapshot=snapshot, servers=clients)
    operator_api.sessions.clear()
    operator_api.sessions.update(previous)


def signin(w, name='a'):
    response = w.client.post('/api/operator/login', json={'username': name, 'password': 'fixture-password'})
    assert response.status_code == 200, response.text
    data = response.json()
    return {'X-Operator-Session': data['session']}, data


def command(w, headers):
    return w.client.post('/api/operator/device-commands', headers=headers,
                         json={'kind': 'OPEN', 'rack_id': 1, 'request_key': 'fixture-command'})


def test_online_uses_stable_id_and_business_scope_not_django_or_role(online):
    w = online
    headers, identity = signin(w)
    assert identity['id'] == 7
    assert identity['permissions'] == ['cabinet.control']
    w.runtime.auth.login.assert_not_called()
    assert command(w, headers).json()['state'] == 'local_sent'
    w.runtime.store.execute_local.assert_called_once_with('fixture-command', 1, 'OPEN', w.runtime.send_checked)


def test_other_source_scope_is_not_a_grant(online):
    online.state['grants'] = {'cabinet.control': ['REAL']}
    headers, identity = signin(online)
    assert identity['permissions'] == []
    assert command(online, headers).status_code == 403
    online.runtime.store.execute_local.assert_not_called()


def test_real_ipc_uses_real_scope(online):
    online.runtime.settings.DEVICE_TYPE = 'IPC'
    online.state['grants'] = {'cabinet.control': ['REAL'], 'inventory.move': ['SIMULATION']}
    _, identity = signin(online)
    assert identity['permissions'] == ['cabinet.control']


def test_wrong_online_password_does_not_invoke_offline_password_check(online):
    response = online.client.post('/api/operator/login', json={'username': 'a', 'password': 'wrong-fixture-password'})
    assert response.status_code == 403
    online.runtime.auth.login.assert_not_called()


def test_online_revocation_while_waiting_for_operation_lock_blocks_dispatch(online):
    headers, _ = signin(online)

    @contextmanager
    def changed():
        online.state['grants'] = {}
        yield

    online.runtime.operation_lock = changed()
    assert command(online, headers).status_code == 403
    online.runtime.store.execute_local.assert_not_called()


def test_http_error_on_session_refresh_is_not_cached_offline_authority(online):
    headers, _ = signin(online)
    online.state['status'] = 503
    assert online.client.get('/api/operator/session', headers=headers).status_code == 503
    assert command(online, headers).status_code == 503
    online.runtime.store.execute_local.assert_not_called()


def test_malformed_business_grants_fail_without_offline_fallback(online):
    online.state['grants'] = {'cabinet.control': [{'permission': 'ALL'}]}
    assert online.client.post('/api/operator/login', json={'username': 'a', 'password': 'fixture-password'}).status_code == 503
    online.runtime.auth.login.assert_not_called()


def test_changed_server_cookie_identity_is_rejected(online):
    headers, _ = signin(online)
    online.servers[0].uid = 8
    assert online.client.get('/api/operator/session', headers=headers).status_code == 403
    online.runtime.store.execute_local.assert_not_called()


@pytest.mark.parametrize('status', [401, 403, 500, 503])
def test_server_rejection_never_falls_back_offline(online, status):
    online.state['status'] = status
    response = online.client.post('/api/operator/login', json={'username': 'a', 'password': 'fixture-password'})
    assert response.status_code == (403 if status in {401, 403} else 503)
    online.runtime.auth.login.assert_not_called()


def test_actual_disconnect_preserves_existing_offline_login(online):
    online.state['network'] = False
    headers, identity = signin(online)
    assert identity['permissions'] == ['inventory.move']
    assert online.client.get('/api/operator/session', headers=headers).status_code == 200
    online.runtime.auth.login.assert_called_once()


def test_offline_session_must_authenticate_when_server_returns(online):
    online.state['network'] = False
    headers, _ = signin(online)
    online.state['network'] = True
    assert online.client.get('/api/operator/session', headers=headers).status_code == 403
    headers, identity = signin(online)
    assert identity['permissions'] == ['cabinet.control']


def test_server_grants_update_without_inventory_barrier_or_snapshot_overwrite(online):
    w = online
    headers, _ = signin(w)
    w.runtime.transactions.repo.can_pull.side_effect = AssertionError('Must not consult inventory barrier')
    w.state['grants'] = {'environment.view': ['ALL']}
    data = w.client.get('/api/operator/session', headers=headers).json()
    assert data['permissions'] == ['environment.view']
    w.snapshot.update(version='older-delivered-snapshot', permissions=['cabinet.control'])
    w.state['network'] = False
    assert w.client.get('/api/operator/session', headers=headers).json()['permissions'] == ['environment.view']
    assert command(w, headers).status_code == 403
    w.runtime.store.execute_local.assert_not_called()


def test_locked_account_cannot_reuse_old_offline_credentials_in_process(online):
    w = online
    headers, _ = signin(w)
    w.state['active'] = False
    assert w.client.get('/api/operator/session', headers=headers).status_code == 403
    assert 7 in w.runtime.auth.offline_denied
    w.state['network'] = False
    assert w.client.post('/api/operator/login', json={'username': 'a', 'password': 'fixture-password'}).status_code == 403
    w.state.update(network=True, active=True)
    signin(w)
    assert 7 not in w.runtime.auth.offline_denied


def test_cookie_sessions_and_logout_do_not_cross_accounts(online):
    w = online
    first, _ = signin(w, 'a')
    second, _ = signin(w, 'b')
    assert w.servers[0] is not w.servers[1]
    assert w.client.get('/api/operator/session', headers=first).json()['id'] == 7
    assert w.client.get('/api/operator/session', headers=second).json()['id'] == 8
    assert w.client.post('/api/operator/logout', headers=first).status_code == 200
    w.servers[0].cookies.clear.assert_called_once()
    assert w.client.get('/api/operator/session', headers=first).status_code == 403
    assert w.client.get('/api/operator/session', headers=second).json()['id'] == 8


def test_online_expired_cookie_is_not_an_offline_fallback(online):
    headers, _ = signin(online)
    online.servers[0].uid = None
    assert online.client.get('/api/operator/session', headers=headers).status_code == 403
    online.runtime.auth.login.assert_not_called()


def test_logout_during_server_validation_cannot_dispatch(online):
    headers, identity = signin(online)
    server = online.servers[0]
    original = server.request

    def invalidated(path, method='GET'):
        result = original(path, method)
        operator_api.sessions.pop(identity['session'], None)
        return result

    server.request = invalidated
    assert command(online, headers).status_code == 403
    online.runtime.store.execute_local.assert_not_called()


def test_online_login_does_not_read_a_broken_or_barrier_delayed_auth_snapshot(online):
    online.runtime.auth.identity.side_effect = ValueError('snapshot unavailable')
    headers, data = signin(online)
    assert data['id'] == 7
    assert online.client.get('/api/operator/session', headers=headers).status_code == 200


def test_online_timeout_after_verified_grants_preserves_last_effective_permissions(online):
    headers, _ = signin(online)
    online.state['network'] = False
    assert command(online, headers).status_code == 200
    online.runtime.auth.login.assert_not_called()


def test_known_disconnect_does_not_queue_a_server_timeout_for_every_read(online):
    headers, _ = signin(online)
    server = online.servers[0]
    server.request = Mock(wraps=server.request)
    online.state['network'] = False
    assert online.client.get('/api/operator/session', headers=headers).status_code == 200
    assert server.request.call_count == 1
    # This account cannot read inventory; cached offline authorization must
    # still deny it, without repeating the network failure for a read.
    assert online.client.get('/api/operator/operations', headers=headers).status_code == 403
    assert server.request.call_count == 1
    assert command(online, headers).status_code == 200
    assert server.request.call_count == 2, 'Execution checks always retry the Server'
    online.state.update(network=True, grants={})
    assert online.client.get('/api/operator/session', headers=headers).json()['permissions'] == []
    assert server.request.call_count == 3


def test_server_http_error_after_disconnect_does_not_leave_offline_read_mode(online):
    headers, _ = signin(online)
    online.state['network'] = False
    assert online.client.get('/api/operator/session', headers=headers).status_code == 200
    online.state.update(network=True, status=503)
    assert online.client.get('/api/operator/session', headers=headers).status_code == 503
    assert online.client.get('/api/operator/operations', headers=headers).status_code == 503
    assert command(online, headers).status_code == 503


def test_transaction_checker_uses_verified_rights_but_requires_existing_signed_grant():
    auth = AuthService(None)
    auth.identity = Mock(return_value={'id': 7, 'permissions': ['inventory.move'], 'grant': 'fixture-grant'})
    with operator_authority({'id': 7, 'permissions': []}):
        with pytest.raises(ValueError, match='permission denied'):
            auth.authorize(7, 'inventory.move')
    with operator_authority({'id': 7, 'permissions': ['inventory.move']}):
        assert auth.authorize(7, 'inventory.move')['grant'] == 'fixture-grant'
        auth.identity.return_value = {'id': 7, 'permissions': [], 'grant': 'unusable-old-grant'}
        with pytest.raises(ValueError, match='signed inventory grant'):
            auth.authorize(7, 'inventory.move')


def test_tls_failure_is_not_offline():
    client = OperatorClient('https://fixture.invalid')
    client.opener = Mock()
    client.opener.open.side_effect = urllib.error.URLError(ssl.SSLCertVerificationError('fixture'))
    with pytest.raises(ServerRejected):
        client.request('session')


def test_parallel_reads_share_a_server_check_that_started_after_them(online):
    from concurrent.futures import ThreadPoolExecutor
    import time
    from ipc_core.operator_identity import refresh_online
    login = online.client.post('/api/operator/login', json={'username': 'a', 'password': 'fixture-password'})
    assert login.status_code == 200
    value = next(iter(operator_api.sessions.values()))
    calls = []
    original = value['server_client'].request
    value['server_client'].request = lambda path: (calls.append(path), original(path))[1]
    refresh = lambda probe: refresh_online(online.runtime, value, probe=probe)
    with ThreadPoolExecutor(6) as pool:
        with value['server_lock']:
            jobs = [pool.submit(refresh, False) for _ in range(6)]
            time.sleep(.3)
        assert all(job.result(timeout=5) for job in jobs)
        assert len(calls) == 1
        # A later read is never answered from an earlier check, and execution always asks.
        assert refresh(False) and len(calls) == 2
        with value['server_lock']:
            jobs = [pool.submit(refresh, True) for _ in range(3)]
            time.sleep(.3)
        assert all(job.result(timeout=5) for job in jobs) and len(calls) == 5
