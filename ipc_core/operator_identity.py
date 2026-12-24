"""Per-session Server cookies and business grants; no new persistence or protocol."""
import time
from fastapi import HTTPException
from ipc_core.operator_client import OperatorClient, ServerRejected, ServerUnreachable


def server_url(runtime):
    value = getattr(getattr(runtime, 'settings', None), 'SERVER_URL', '')
    return value if isinstance(value, str) else ''


def server_identity(data, device_type, expected_id=None):
    if not isinstance(data, dict) or data.get('authenticated') is not True:
        raise HTTPException(403, 'Server session is no longer valid; sign in again')
    uid, name, grants = data.get('id'), data.get('username'), data.get('grants')
    if type(uid) is not int or uid < 1 or not isinstance(name, str) or not name or not isinstance(grants, dict):
        raise HTTPException(503, 'Server session response does not contain a valid identity and grants')
    if expected_id is not None and uid != expected_id:
        raise HTTPException(403, 'Server account identity changed; sign in again')
    if device_type not in {'IPC', 'IPCSIM'}:
        raise HTTPException(503, 'Unknown local device scope')
    scope = 'REAL' if device_type == 'IPC' else 'SIMULATION'
    permissions = []
    for permission, scopes in grants.items():
        if not isinstance(permission, str) or not isinstance(scopes, list) or any(not isinstance(s, str) or s not in {'REAL', 'SIMULATION', 'ALL'} for s in scopes):
            raise HTTPException(503, 'Invalid Server business grants')
        if scope in scopes or 'ALL' in scopes:
            permissions.append(permission)
    # Role is a display label only. Never derive permissions from it.
    return {'id': uid, 'username': name, 'authenticated': True,
            'permissions': sorted(permissions), 'roles': [data['role']] if isinstance(data.get('role'), str) else []}


def device_type(runtime):
    value = getattr(getattr(runtime, 'settings', None), 'DEVICE_TYPE', None)
    return value or runtime.auth.store.device_type


def online_login(runtime, username, password):
    url = server_url(runtime)
    if not url:
        if getattr(runtime, 'online', False) is True:
            raise HTTPException(503, 'Configure the existing SERVER_URL to authenticate online')
        return None, None
    client = OperatorClient(url)
    try:
        identity = server_identity(client.login(username, password), device_type(runtime))
        runtime.auth.allow_offline(identity['id'])
        return client, identity
    except ServerUnreachable:
        return None, None
    except ServerRejected as exc:
        raise HTTPException(403 if exc.status_code in {401, 403} else 503, str(exc)) from None


def refresh_online(runtime, value, probe=True):
    url = server_url(runtime)
    if not url:
        if getattr(runtime, 'online', False) is True:
            raise HTTPException(503, 'Configure the existing SERVER_URL to authenticate online')
        return False
    client = value.get('server_client') or OperatorClient(url)
    arrived = time.perf_counter()
    try:
        with value['server_lock']:
            # Coalesce reads after a real network failure. The already-existing
            # operator/session refresh and execution-time checks always probe;
            # no new polling interval, TTL or offline lease is introduced.
            if value.get('http_offline') and not probe:
                return False
            # Parallel reads of one page share a check that started after they arrived.
            if not probe and value.get('checked_at', 0) >= arrived:
                return True
            started = time.perf_counter()
            try:
                data = client.request('session')
            except ServerUnreachable:
                value['http_offline'] = True
                raise
            value['http_offline'] = False
            # An offline login has no Server cookie. A reachable Server must
            # authenticate it again; no password is retained for auto-login.
            current = server_identity(data, device_type(runtime), value['identity']['id'])
            if value.get('server_client') is None:
                raise HTTPException(403, 'Server is reachable; sign in online to continue')
            value['identity'] = current
            value['verified_online'] = True
            value['http_offline'] = False
            value['checked_at'] = started
            runtime.auth.allow_offline(current['id'])
        return True
    except ServerUnreachable:
        return False
    except ServerRejected as exc:
        value['http_offline'] = False
        if exc.status_code in {401, 403}:
            runtime.auth.block_offline(value['identity']['id'])
        raise HTTPException(403 if exc.status_code in {401, 403} else 503, str(exc)) from None
    except HTTPException as exc:
        if exc.status_code == 403 and value.get('server_client') is not None:
            runtime.auth.block_offline(value['identity']['id'])
        raise
