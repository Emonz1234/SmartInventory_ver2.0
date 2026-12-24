"""Server-backed operator sessions with the existing offline authentication path."""
import secrets
import sqlite3
import threading
import time
from fastapi import APIRouter, HTTPException, Request
from ipc_core.app.core.config import settings
from ipc_core.auth_service import operator_authority
from ipc_core.operator_identity import online_login, refresh_online

router = APIRouter(prefix='/api/operator', tags=['operator'])
sessions = {}
guard = threading.Lock()


def session(request, force=False):
    key = request.headers.get('X-Operator-Session', '')
    with guard:
        value = sessions.get(key)
        if not value or value['expires'] < time.monotonic():
            sessions.pop(key, None)
            raise HTTPException(403, 'Local session expired; sign in again')
    runtime = request.app.state.runtime
    def still_current():
        with guard:
            if sessions.get(key) is not value or value['expires'] < time.monotonic():
                raise HTTPException(403, 'Local session expired; sign in again')
    try:
        cached = getattr(request.state, 'operator_verified', None)
        if force or cached != (key, id(value)):
            refresh_online(runtime, value, probe=force or request.scope.get('path', '').rstrip('/') == '/api/operator/session')
            request.state.operator_verified = (key, id(value))
        still_current()
        if value.get('verified_online'):
            denied = getattr(runtime.auth, 'offline_denied', set())
            if isinstance(denied, set) and value['identity']['id'] in denied:
                raise HTTPException(403, 'Account requires Server authentication')
            return value
        current = request.app.state.runtime.auth.identity(user_id=value['identity']['id'])
        if current['version'] != value['version']:
            raise ValueError('Credentials or permissions changed')
        still_current()
    except HTTPException as exc:
        if exc.status_code == 403:
            with guard:
                sessions.pop(key, None)
        raise
    except sqlite3.Error:
        raise HTTPException(503, 'Operator authorization is temporarily unavailable') from None
    except (ValueError, KeyError, TypeError):
        with guard:
            sessions.pop(key, None)
        raise HTTPException(403, 'Local account or permissions changed; sign in again') from None
    return value


@router.post('/login')
def login(request: Request, data: dict):
    runtime = request.app.state.runtime
    try:
        username, password = data.get('username', ''), data.get('password', '')
        if not isinstance(username, str) or not isinstance(password, str):
            raise ValueError('Invalid credentials')
        client, identity = online_login(runtime, username, password)
        if identity is None:
            identity = runtime.auth.login(username, password)
            version = runtime.auth.identity(user_id=identity['id'])['version']
        else:
            # Server identity/rights must not wait for the warehouse snapshot.
            version = None
    except ValueError as exc:
        raise HTTPException(403, str(exc)) from None
    token = secrets.token_urlsafe(32)
    with guard:
        for key in list(sessions):
            if sessions[key]['expires'] < time.monotonic():
                del sessions[key]
        if len(sessions) >= 100:
            raise HTTPException(429, 'Too many local sessions')
        sessions[token] = {'identity': identity, 'version': version, 'expires': time.monotonic()+8*3600,
                           'server_client': client, 'server_lock': threading.Lock(), 'verified_online': client is not None,
                           'http_offline': client is None}
    return {'session': token, **identity}


@router.post('/logout')
def logout(request: Request):
    with guard:
        value = sessions.pop(request.headers.get('X-Operator-Session', ''), None)
    if value and value.get('server_client'):
        from ipc_core.operator_client import ServerRejected, ServerUnreachable
        try:
            with value['server_lock']:
                value['server_client'].request('session', 'DELETE')
        except (ServerRejected, ServerUnreachable):
            pass
        finally:
            value['server_client'].cookies.clear()
    return {'authenticated': False}


@router.get('/session')
def current_session(request: Request):
    return session(request)['identity']


@router.post('/maintenance/acknowledge')
def acknowledge_maintenance(request: Request, data: dict):
    identity = session(request)['identity']
    authorize(request, identity, 'cabinet.control')
    if type(data.get('address')) is not int or type(data.get('occurrence_id')) is not int:
        raise HTTPException(400, 'Maintenance warning address and occurrence ID are required')
    from ipc_core.operator_projection import Scope
    if str(data['address']) not in Scope(request.app.state.runtime).addresses:
        raise HTTPException(403, 'Maintenance warning outside local assignment')
    try:
        return request.app.state.runtime.faults.acknowledge(data['address'], data['occurrence_id'], identity['id'], identity['username'])
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.get('/operations')
def operations(request: Request):
    identity = session(request)['identity']
    authorize(request, identity, 'inventory.view')
    runtime = request.app.state.runtime
    names = runtime.store.usernames()
    return [{**row, 'user': names.get(row.get('user_id'))} for row in runtime.transactions.repo.transactions()]


def authorize(request, identity, permission, force=False):
    # A request can wait for the operation lock while logout/reconciliation
    # invalidates its session. Revalidate the version before every execution.
    value = session(request, force=force)
    if value['identity']['id'] != identity['id']:
        raise HTTPException(403, 'Local session identity changed')
    if value.get('verified_online'):
        if permission not in value['identity']['permissions']:
            raise HTTPException(403, 'Operator permission denied')
        return value['identity']
    try:
        return request.app.state.runtime.auth.authorize(identity['id'], permission)
    except sqlite3.Error:
        raise HTTPException(503, 'Operator authorization is temporarily unavailable') from None
    except ValueError as exc:
        raise HTTPException(403, str(exc)) from None


def authorize_read(request):
    from ipc_core.operator_projection import read_permission
    path = request.url.path.rstrip('/') or '/'
    required = read_permission(path)
    value = session(request)
    permissions = value['identity'].get('permissions', [])
    if required and not any(p in permissions for p in required):
        raise HTTPException(403, 'Operator permission denied')
    if required:
        authorize(request, value['identity'], next(p for p in required if p in permissions))
    return permissions


def local_ready(runtime):
    if settings.DEVICE_TYPE == 'IPC' and not settings.HARDWARE_ENABLED:
        raise HTTPException(503, 'Physical hardware integration is disabled')
    if not runtime.serial.connected:
        raise HTTPException(503, 'Local Serial is disconnected')


def public_operation(row):
    # Never return the signed authorization credential in API responses.
    return {k: v for k, v in row.items() if k != 'authorization'} | {
        'id': row['transaction_id'], 'kind': row['operation_type'], 'state': row['operation_status'].lower()}


@router.post('/operations')
def operate(request: Request, data: dict):
    if data.get('device_id', settings.DEVICE_ID) != settings.DEVICE_ID:
        raise HTTPException(403, 'Device outside local scope')
    identity = session(request)['identity']
    runtime = request.app.state.runtime
    authorize(request, identity, 'inventory.move')
    local_ready(runtime)
    try:
        with runtime.operation_lock:
            authorize(request, identity, 'inventory.move', force=True)
            with operator_authority(session(request)['identity'] if session(request).get('verified_online') else None):
                return public_operation(runtime.transactions.start(identity['id'], data))
    except (ValueError, KeyError) as exc:
        raise HTTPException(409, str(exc)) from None


@router.post('/device-commands')
def device_command(request: Request, data: dict):
    identity = session(request)['identity']
    runtime = request.app.state.runtime
    authorize(request, identity, 'cabinet.control')
    action = str(data.get('kind', '')).upper()
    rack_id, key = data.get('rack_id'), data.get('request_key')
    if action not in {'OPEN', 'CLOSE', 'VENTILATE', 'LIGHT', 'HOME', 'LIGHT_OFF', 'STOP', 'RESET', 'STATUS'} or type(rack_id) is not int or rack_id < 1:
        raise HTTPException(400, 'Invalid device command')
    if not isinstance(key, str) or not 1 <= len(key) <= 128:
        raise HTTPException(400, 'A stable request_key is required')
    local_ready(runtime)
    try:
        with runtime.operation_lock:
            authorize(request, identity, 'cabinet.control', force=True)
            with runtime.store.transaction() as db:
                if (runtime.transactions.repo.active(db) and
                        action not in ({'STOP', 'RESET', 'STATUS'} if settings.DEVICE_TYPE == 'IPC' else {'STOP'})):
                    raise ValueError('Finish the active PUT/PICK before issuing another hardware command')
            state = runtime.store.execute_local(key, rack_id, action, runtime.send_checked)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(503, 'Serial result uncertain; inspect hardware before retrying') from None
    return {'id': key, 'rack_id': rack_id, 'kind': action, 'state': state}


@router.post('/operations/{operation_id}/confirm')
def confirm(request: Request, operation_id: str, data: dict):
    identity = session(request)['identity']
    authorize(request, identity, 'inventory.move')
    if type(data.get('success', True)) is not bool:
        raise HTTPException(400, 'success must be boolean')
    if type(data.get('keep_open', False)) is not bool:
        raise HTTPException(400, 'keep_open must be boolean')
    if type(data.get('decision_pending', False)) is not bool:
        raise HTTPException(400, 'decision_pending must be boolean')
    runtime = request.app.state.runtime
    if data.get('success', True):
        local_ready(runtime)
    try:
        with runtime.operation_lock:
            authorize(request, identity, 'inventory.move', force=True)
            with operator_authority(session(request)['identity'] if session(request).get('verified_online') else None):
                return public_operation(runtime.transactions.confirm(identity['id'], operation_id,
                                    data.get('success', True), data.get('note', ''), data.get('keep_open', False), data.get('decision_pending', False)))
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.post('/operations/{operation_id}/finish')
def finish_operation(request: Request, operation_id: str, data: dict):
    identity = session(request)['identity']
    authorize(request, identity, 'inventory.move')
    runtime = request.app.state.runtime
    local_ready(runtime)
    try:
        with runtime.operation_lock:
            authorize(request, identity, 'inventory.move', force=True)
            with operator_authority(session(request)['identity'] if session(request).get('verified_online') else None):
                return public_operation(runtime.transactions.finish(identity['id'], operation_id, data.get('action')))
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.get('/simulation-state')
def simulation_state(request: Request):
    identity = session(request)['identity']
    authorize(request, identity, 'cabinet.control')
    runtime = request.app.state.runtime
    if not runtime.recovery:
        raise HTTPException(409, 'Simulation recovery is unavailable for this hardware')
    with runtime.store.transaction() as db:
        history = [dict(row) for row in db.execute('SELECT * FROM simulation_history ORDER BY id DESC LIMIT 100')]
    return {'states': runtime.recovery.states(), 'history': history}


@router.post('/simulation-recovery')
def simulation_recovery(request: Request, data: dict):
    identity = session(request)['identity']
    authorize(request, identity, 'cabinet.control')
    runtime = request.app.state.runtime
    try:
        if not runtime.recovery:
            raise ValueError('Simulation only')
        if type(data.get('cabinet_index')) is not int or type(data.get('confirmed', False)) is not bool:
            raise ValueError('Invalid recovery request')
        with runtime.operation_lock:
            authorize(request, identity, 'cabinet.control', force=True)
            request_id = runtime.recovery.recover(data['cabinet_index'], data.get('action'),
                                                  data.get('fault_id'), data.get('confirmed', False))
        return {'request_id': request_id, 'state': 'RECOVERING'}
    except (ValueError, KeyError) as exc:
        raise HTTPException(409, str(exc)) from None


@router.post('/simulation-check')
def simulation_check(request: Request, data: dict):
    identity = session(request)['identity']
    authorize(request, identity, 'cabinet.control')
    runtime = request.app.state.runtime
    try:
        group = data.get('cabinet_index')
        if not runtime.recovery or type(group) is not int or group not in runtime.recovery.groups():
            raise ValueError('Simulation cabinet outside assignment')
        with runtime.operation_lock:
            authorize(request, identity, 'cabinet.control', force=True)
            request_id = runtime.recovery.send(group, 'REQUEST_STATE')
        return {'request_id': request_id, 'state': 'REQUESTED'}
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.post('/simulation-stop')
def simulation_stop(request: Request, data: dict):
    identity = session(request)['identity']
    authorize(request, identity, 'cabinet.control')
    runtime = request.app.state.runtime
    try:
        if not runtime.recovery or type(data.get('address')) is not int:
            raise ValueError('Simulation address required')
        group = (data['address']-1)//6+1
        if group not in runtime.recovery.groups():
            raise ValueError('Cabinet outside assignment')
        runtime.recovery.send(group, 'STOP', address=data['address'], error_code='SENSOR_TIMEOUT')
        return {'state': 'ERROR'}
    except (ValueError, KeyError) as exc:
        raise HTTPException(409, str(exc)) from None


@router.get('/command-approvals')
def command_approvals(request: Request):
    """Server commands held until the local operator confirms the Serial write."""
    authorize_read(request)
    return request.app.state.runtime.pending_approvals()


@router.post('/command-approvals/{command_id}')
def decide_command_approval(command_id: str, request: Request, data: dict):
    identity = session(request)['identity']
    runtime = request.app.state.runtime
    from ipc_core.operator_projection import Scope
    with runtime.operation_lock:
        held = next((r for r in runtime.pending_approvals() if r['id'] == command_id), None)
        # Manual OPEN/CLOSE have no kind and move no goods, so rack control is enough.
        manual = not (held and held.get('kind'))
        authorize(request, identity, 'cabinet.control' if manual and 'cabinet.control' in identity.get('permissions', [])
                  else 'inventory.move', force=True)
        if type(data.get('approve')) is not bool:
            raise HTTPException(400, 'approve must be true or false')
        if held and str(held.get('address')) not in Scope(runtime).addresses:
            raise HTTPException(403, 'Command outside local assignment')
        try:
            return {'id': command_id, 'state': runtime.decide_approval(command_id, data['approve'])}
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None


@router.post('/command-approvals/{command_id}/confirm')
def confirm_command_goods(command_id: str, request: Request, data: dict):
    """Goods outcome of a Server command; official stock changes only on the Server."""
    identity = session(request)['identity']
    runtime = request.app.state.runtime
    from ipc_core.operator_projection import Scope
    with runtime.operation_lock:
        authorize(request, identity, 'inventory.move', force=True)
        if type(data.get('success')) is not bool or not isinstance(data.get('note'), str):
            raise HTTPException(400, 'success must be true or false and note must be text')
        held = next((r for r in runtime.pending_approvals() if r['id'] == command_id), None)
        if held and str(held.get('address')) not in Scope(runtime).addresses:
            raise HTTPException(403, 'Command outside local assignment')
        try:
            with operator_authority(session(request)['identity'] if session(request).get('verified_online') else None):
                return {'id': command_id, 'state': runtime.confirm_goods(identity['id'], command_id, data['success'], data['note'])}
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None


@router.post('/command-approvals/{command_id}/finish')
def finish_command(command_id: str, request: Request, data: dict):
    """Keep the rack open or close the cabinet, only for the goods command that opened it."""
    identity = session(request)['identity']
    runtime = request.app.state.runtime
    from ipc_core.operator_projection import Scope
    with runtime.operation_lock:
        authorize(request, identity, 'inventory.move', force=True)
        held = next((r for r in runtime.pending_approvals() if r['id'] == command_id), None)
        if held and str(held.get('address')) not in Scope(runtime).addresses:
            raise HTTPException(403, 'Command outside local assignment')
        try:
            return {'id': command_id, 'state': runtime.finish_command(command_id, data.get('action'))}
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None
        except Exception:
            raise HTTPException(503, 'Serial result uncertain; inspect hardware before retrying') from None
