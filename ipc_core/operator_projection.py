"""HTTP operator projections. MQTT master snapshots/outboxes are never filtered."""
import json
import re
from fastapi import HTTPException


def pick(value, fields):
    return {key: value[key] for key in fields.split() if key in value}


class Scope:
    def __init__(self, runtime):
        self.device_id = runtime.store.device_id
        self.device_type = runtime.store.device_type
        records = runtime.store.public_records()
        self.kinds = {}
        for record in records:
            if record.get('domain', self.device_type) != self.device_type:
                continue
            self.kinds.setdefault(record['kind'], []).append(record['data'])
        domain = 'REAL' if self.device_type == 'IPC' else 'SIMULATION'
        self.cabinets = {r['id'] for r in self.kinds.get('cabinet', [])
                         if r.get('device_code', self.device_id) == self.device_id and r.get('device_type', domain) == domain}
        self.racks = {r['id'] for r in self.kinds.get('rack', []) if r.get('cabinet_id') in self.cabinets}
        self.shelves = {r['id'] for r in self.kinds.get('shelf', []) if r.get('rack_id') in self.racks}
        self.bins = {r['id'] for r in self.kinds.get('bin', []) if r.get('shelf_id') in self.shelves}
        self.items = {r['id'] for r in self.kinds.get('item', [])}
        self.groups = {r.get('cabinet_index') for r in self.kinds.get('cabinet', []) if r['id'] in self.cabinets} - {None}
        self.addresses = {str(r.get('rack_code')) for r in self.kinds.get('rack', []) if r['id'] in self.racks}

    def records(self, inventory, topology):
        fields = {
            'item': 'id item_code item_name unit min_qty max_qty description category is_active is_demo',
            'cabinet': 'id cabinet_code cabinet_name cabinet_index status device_code device_type',
            'rack': 'id cabinet_id rack_code rack_name rack_index rack_identity_code',
            'shelf': 'id rack_id shelf_code level_no', 'bin': 'id shelf_id bin_code capacity',
            'stock': 'id item_id bin_id quantity',
        }
        ids = {'item': self.items, 'cabinet': self.cabinets, 'rack': self.racks,
               'shelf': self.shelves, 'bin': self.bins}
        result = []
        for kind, rows in self.kinds.items():
            if kind not in fields or (kind not in {'cabinet', 'rack'} and not inventory) or (not inventory and not topology):
                continue
            for row in rows:
                if kind == 'stock':
                    if row.get('bin_id') not in self.bins or row.get('item_id') not in self.items:
                        continue
                elif row.get('id') not in ids[kind]:
                    continue
                selected = fields[kind] + (' description' if kind == 'cabinet' and topology else '')
                result.append({'key': f"{kind}:{row['id']}", 'kind': kind, 'data': pick(row, selected)})
        return result


def read_permission(path):
    """Known HTTP GET families only. Unknown diagnostics fail closed."""
    if path in {'/', '/api/system/health'}:
        return ()
    if path in {'/api/device/snapshot', '/api/dashboard/summary', '/api/summary'}:
        return ('inventory.view', 'ipc.view', 'cabinet.view', 'environment.view')
    if re.fullmatch(r'/api/cabinets(?:/\d+/racks)?', path):
        return ('inventory.view', 'cabinet.view')
    if re.match(r'^/api/(?:items|inventory|bins|transactions)(?:/|$)', path) or path == '/api/operator/operations':
        return ('inventory.view',)
    if re.match(r'^/api/(?:environment|telemetry/environment|history)(?:/|$)', path):
        return ('environment.view',)
    if path.startswith('/api/operator/'):
        if path == '/api/operator/session':
            return ()
        if path == '/api/operator/simulation-state':
            return ('ipc.view',)
        if path == '/api/operator/command-approvals':
            return ('inventory.view', 'cabinet.control')
        raise HTTPException(403, 'Operator read endpoint is not authorized')
    if (re.match(r'^/api/(?:faults|operation|breakdown|telemetry/(?:operation|breakdown)|rack|racks)(?:/|$)', path)
            or path in {'/serial/status', '/api/serial/status', '/health', '/api/operations/pending'}):
        return ('ipc.view',)
    raise HTTPException(403, 'Operator read endpoint is not authorized')


def js_truthy(value):
    # Preserve the existing UI predicate even for an empty JSON object/array.
    return value is not None and value is not False and value != 0 and value != ''


def availability(state):
    if not state.get('online'):
        return 'OFFLINE'
    if js_truthy(state.get('fault_context')):
        return 'FAULT'
    if state.get('active_command_id') or state.get('command_pending'):
        return 'MOVING'
    return 'READY' if state.get('system_state') in {'IDLE', 'OPEN', 'VENTILATED'} else state.get('system_state', 'UNKNOWN')


def inventory_blocked(states):
    # The InventoryWorkspace's existing safety predicate, projected to a bool.
    return any(js_truthy(s.get('fault_context')) and s.get('system_state') in {'ERROR', 'RECOVERING', 'STOPPED', 'COMMUNICATION_LOST'}
               and (s['fault_context'].get('error_code') != 'COMMUNICATION_LOST' or
                    js_truthy(s.get('active_rack')) or js_truthy(s.get('active_command_id')) or js_truthy(s.get('current_command')) or js_truthy(s['fault_context'].get('command_id')))
               for s in states)


def health_projection(data, permissions, scope):
    result = pick(data, 'device_id device_type')
    states = [s for s in data.get('simulation_states', []) if s.get('cabinet_index') in scope.groups]
    if 'inventory.view' in permissions:
        result.update(pick(data, 'serial_connected hardware_status server_online server_synced offline_mode local_operation_available database_healthy pending_transactions'))
        result['inventory_blocked'] = bool(inventory_blocked(states))
    if 'ipc.view' in permissions:
        result.update(pick(data, 'serial_connected hardware_status server_online server_synced offline_mode local_operation_available database_healthy hardware_enabled hardware_commands_supported hardware_capability simulation_online revision server_connection_status last_successful_sync pending_transactions'))
        result['simulation_states'] = [mechanical_projection(s, scope) for s in states]
        result['hardware_racks'] = {k: pick(v, 'hardware_state hardware_error position_stale last_confirmed_state open_limit close_limit state movement_speed displacement is_endpoint is_obstructed is_skewed is_overload_motor') for k, v in data.get('hardware_racks', {}).items() if str(k) in scope.addresses}
        result['hardware_pending'] = [a for a in data.get('hardware_pending', []) if str(a) in scope.addresses]
        result['serial_routes'] = {k: v for k, v in data.get('serial_routes', {}).items() if str(k) in {str(r) for r in scope.racks}}
        result['serial_groups'] = {k: v for k, v in data.get('serial_groups', {}).items() if int(k) in scope.groups}
        result['fault_reasons'] = [pick(r, 'error_code command_id cabinet_index rack_id current_step system_state online') for r in data.get('fault_reasons', [])
                                   if r.get('cabinet_index') in scope.groups or str(r.get('rack_id')) in scope.addresses]
    return result


def mechanical_projection(state, scope):
    # Explicit technical state fields; no auth/session/account or warehouse data.
    result = pick(state, 'cabinet_index boot_id sequence online system_state current_gap active_rack active_command_id last_command_id command_pending allowed_actions event request_id progress')
    for key in ('moving', 'current_step'):
        value = state.get(key)
        result[key] = pick(value, 'rack_id address position_mm target_position_mm progress action') if isinstance(value, dict) else value if isinstance(value, (str, int, float)) else None
    for key in ('current_command', 'fault_context'):
        value = state.get(key)
        result[key] = pick(value, 'action command_id fault_id error_code cleared resumed rack_id moving_rack_id operation current_position target_position progress') if isinstance(value, dict) else None
    result['racks'] = {k: pick(v, 'position_mm target_position_mm is_moving access_state light_on') for k, v in state.get('racks', {}).items() if str(k) in scope.addresses}
    sensors = state.get('sensors') or {}
    result['sensors'] = pick(sensors, 'position_trusted')
    result['sensors']['faults'] = {k: v for k, v in sensors.get('faults', {}).items() if str(k) in scope.addresses}
    result['lights'] = {k: v for k, v in state.get('lights', {}).items() if str(k) in scope.addresses}
    result['pending_commands'] = [pick(v, 'command_id action address') for v in state.get('pending_commands', []) if isinstance(v, dict) and str(v.get('address')) in scope.addresses]
    return result


def decode_object(value):
    if isinstance(value, dict):
        return value
    try:
        value = json.loads(value or '{}')
        return value if isinstance(value, dict) else {}
    except (ValueError, TypeError):
        return {}


def command_rows(rows, scope):
    result = []
    for row in rows:
        body = decode_object(row.get('body'))
        if body.get('rack_id') not in scope.racks or str(body.get('address')) not in scope.addresses:
            continue
        current = pick(row, 'id state execution_state execution_error created_at updated_at completed_at')
        current['body'] = pick(body, 'rack_id address action kind created_at')
        result.append(current)
    return result


def transaction_rows(rows, scope):
    fields = 'id transaction_id request_key ipc_id operation_type kind state product_id item_id item_code item_name cabinet_id cabinet_code cabinet_index rack_id rack rack_code rack_index location_id location quantity user_id user created_at completed_at operation_status sync_status phase note operation_confirmed inventory_applied'
    return [pick(r, fields) for r in rows if r.get('ipc_id', scope.device_id) == scope.device_id and
            r.get('item_id', r.get('product_id')) in scope.items and
            (r.get('location_id') is None or r['location_id'] in scope.bins)]


def project(path, data, runtime, permissions):
    if path == '/api/operator/session':
        return pick(data, 'id username permissions roles authenticated')
    scope = Scope(runtime)
    inventory = 'inventory.view' in permissions
    technical = 'ipc.view' in permissions
    topology = 'cabinet.view' in permissions
    environment = 'environment.view' in permissions
    if path == '/':
        return pick(data, 'app device_id device_type')
    if path == '/api/system/health':
        return health_projection(data, permissions, scope)
    if path == '/api/device/snapshot':
        result = {'health': health_projection(data.get('health', {}), permissions, scope),
                'records': scope.records(inventory, topology),
                'racks': legacy_racks_projection(data.get('racks', {}), scope, technical, environment),
                'pending': command_rows(data.get('pending', []), scope) if technical else [],
                'operation_history': command_rows(data.get('operation_history', []), scope) if technical else [],
                # Raw edge_runtime messages can contain sync/error payloads. Do
                # not publish them as generic technical events.
                'events': []}
        if technical and inventory:
            result['outbox_count'] = data.get('outbox_count', 0)
        return result
    if path == '/api/dashboard/summary':
        result = {}
        records = scope.records(inventory, topology)
        if inventory:
            items = {r['data']['id']: r['data'] for r in records if r['kind'] == 'item'}
            quantities = {key: 0 for key in items}
            for row in records:
                if row['kind'] == 'stock':
                    quantities[row['data']['item_id']] += row['data']['quantity']
            result['inventory_summary'] = {'total_items': len(items), 'total_stock': sum(quantities.values()),
                'low_stock_count': sum(quantities[k] < (items[k].get('min_qty') or 0) for k in items)}
        if topology:
            active = [pick(r, 'id name code last_telemetry') for r in data.get('cabinet_status', {}).get('active_groups', []) if r.get('id') in scope.cabinets]
            active_ids = {r['id'] for r in active}
            result['cabinet_status'] = {'total_cabinets': len(scope.cabinets), 'total_racks': len(scope.racks), 'active_cabinets': len(active),
                'inactive_cabinets': len(scope.cabinets) - len(active), 'active_groups': active,
                'active_racks': sum(r.get('cabinet_id') in active_ids for r in scope.kinds.get('rack', []))}
        if technical:
            result['system_status'] = pick(data.get('system_status', {}), 'serial_connected simulation_online database_healthy server_synced')
        # Recompute environment summaries from the scoped environment endpoint;
        # an unscoped aggregate is never trusted merely because one row is local.
        if environment:
            result['environment_summary'] = pick(data.get('environment_summary', {}), 'temperature humidity weight smoke smoke_detected last_updated')
        return result
    if re.fullmatch(r'/api/cabinets(?:/\d+/racks)?', path):
        rack_list = path.endswith('/racks')
        ids = scope.racks if rack_list else scope.cabinets
        fields = ('id cabinet_id cabinet_index cabinet_code rack_code rack_name rack_index rack_identity_code device_code device_type status' if rack_list else
                  'id cabinet_code cabinet_name cabinet_index device_code device_type rack_count status')
        result = []
        for row in data:
            if row.get('id') not in ids:
                continue
            item = pick(row, fields)
            if not rack_list:
                item['rack_count'] = sum(r.get('id') in scope.racks and r.get('cabinet_id') == row['id'] for r in scope.kinds.get('rack', []))
            if inventory and not rack_list:
                state = row.get('mechanical')
                item['availability_status'] = availability(state) if state else None
                item['inventory_ready'] = str(row.get('status', '')).upper() == 'ACTIVE' and (not js_truthy(state) or availability(state) == 'READY')
            if technical:
                item.update(pick(row, 'position target_position position_unit last_updated active_command_id'))
                if isinstance(row.get('mechanical'), dict):
                    item['mechanical'] = mechanical_projection(row['mechanical'], scope)
            result.append(item)
        return result
    if path == '/api/operations/pending':
        return command_rows(data, scope)
    if path == '/api/operator/operations':
        return transaction_rows(data, scope)
    if path == '/api/operator/command-approvals':
        return [r for r in data if str(r.get('address')) in scope.addresses and (inventory or not r.get('kind'))]
    if path == '/api/operator/simulation-state':
        return {'states': [mechanical_projection(s, scope) for s in data.get('states', []) if s.get('cabinet_index') in scope.groups],
                'history': [pick(r, 'id cabinet_index timestamp event') | {'body': pick(decode_object(r.get('body')), 'action operation address command_id request_id fault_id')}
                            for r in data.get('history', []) if r.get('cabinet_index') in scope.groups]}
    if path in {'/serial/status', '/api/serial/status'}:
        return {'connected': bool(data.get('connected')), 'groups': {k: v for k, v in data.get('groups', {}).items() if int(k) in scope.groups}}
    if path == '/health':
        return pick(data, 'status')
    if path == '/api/racks':
        return legacy_racks_projection(data, scope, technical, environment)
    if path.startswith('/api/rack/'):
        address = path.rsplit('/', 1)[-1]
        if address not in scope.addresses:
            raise HTTPException(404, 'Rack outside local assignment')
        return pick(data, 'rack_id position error status last_update') | (pick(data, 'temperature humidity gas smoke') if environment else {})
    if path == '/api/summary':
        # Legacy aggregates mix environment and technical information. Omit
        # them instead of leaking unscoped counters; current UI uses dashboard.
        return {}
    if path.startswith('/api/faults'):
        return fault_projection(data, scope, inventory)
    if re.match(r'^/api/(?:environment|telemetry/environment|operation|telemetry/operation|breakdown|telemetry/breakdown|history)(?:/|$)', path):
        env = 'environment' in path or path.startswith('/api/history/')
        fields = 'id rack_id created_at time temperature humidity weight gas smoke smoke_detected' if env else 'id rack_id created_at movement_speed displacement is_hard_locked is_endpoint state is_obstructed is_skewed is_overload_motor active'
        def reading(row):
            result = pick(row, fields)
            if env:
                rack = next((r for r in scope.kinds.get('rack', []) if r.get('id') == row.get('rack_id')), {})
                cabinet = next((r for r in scope.kinds.get('cabinet', []) if r.get('id') == rack.get('cabinet_id')), {})
                result.update(pick(rack, 'cabinet_id rack_index rack_name'))
                result.update(pick(cabinet, 'cabinet_index cabinet_name cabinet_code'))
            return result
        def permitted(row):
            return row.get('rack_id') in scope.racks
        if isinstance(data, list):
            # Legacy history's rack address was authorized by the path.
            if path.startswith('/api/history/'):
                if path.rsplit('/', 1)[-1] not in scope.addresses:
                    raise HTTPException(404, 'Rack outside local assignment')
                return [pick(r, fields) for r in data]
            return [reading(r) for r in data if permitted(r)]
        if 'data' in data:
            rows = [reading(r) for r in data['data'] if permitted(r)]
            return {'count': len(rows), 'data': rows}
        return reading(data) if permitted(data) else {}
    if path.startswith('/api/items'):
        fields = 'id item_code item_name unit min_qty max_qty description category is_active is_demo'
        if isinstance(data, list):
            return [pick(r, fields) for r in data if r.get('id') in scope.items]
        if data.get('id') not in scope.items:
            raise HTTPException(404, 'Item outside local assignment')
        return pick(data, fields)
    if path.startswith('/api/bins'):
        fields = 'id shelf_id bin_code bin_name capacity'
        if isinstance(data, list):
            return [pick(r, fields) for r in data if r.get('id') in scope.bins]
        if data.get('id') not in scope.bins:
            raise HTTPException(404, 'Location outside local assignment')
        return pick(data, fields)
    if path.startswith('/api/transactions'):
        # This legacy table has no device/location column. Only references
        # backed by the existing device-bound journal establish its scope.
        references = {r['transaction_id'] for r in runtime.transactions.repo.transactions() if r.get('ipc_id') == scope.device_id}
        fields = 'id item_id item_code item_name transaction_type quantity reference_no user_id user created_at source'
        return [pick(r, fields) for r in data if r.get('item_id') in scope.items and r.get('reference_no') in references
                and r.get('source', 'IPC') == 'IPC'] + \
               [pick(r, fields + ' bin_id cabinet_index rack_index') for r in data
                if r.get('source') == 'SERVER' and r.get('item_id') in scope.items and r.get('bin_id') in scope.bins]
    if path.startswith('/api/inventory'):
        return inventory_projection(data, scope)
    if path == '/api/operator/session':
        return pick(data, 'id username permissions roles authenticated')
    raise HTTPException(403, 'No operator projection for this endpoint')


def legacy_racks_projection(data, scope, technical, environment):
    fields = ('position error status last_update ' if technical else '') + ('temperature humidity gas smoke last_update' if environment else '')
    return {k: pick(v, fields) for k, v in data.items() if str(k) in scope.addresses} if fields else {}


def inventory_projection(data, scope):
    def item(row):
        if row.get('item_id') not in scope.items:
            return None
        result = pick(row, 'item_id item_code item_name')
        result['locations'] = [pick(r, 'bin_id bin_code shelf_id shelf_code rack_id rack_code cabinet_id cabinet_code cabinet_name cabinet_index rack_index quantity capacity') for r in row.get('locations', []) if r.get('bin_id') in scope.bins]
        result['total_quantity'] = sum(r.get('quantity', 0) for r in result['locations'])
        return result
    if isinstance(data, list):
        return [result for row in data if (result := item(row)) is not None]
    if 'bin_id' in data:
        if data['bin_id'] not in scope.bins:
            raise HTTPException(404, 'Location outside local assignment')
        return pick(data, 'bin_id bin_code bin_name') | {'items': [pick(r, 'item_id item_code item_name quantity') for r in data.get('items', []) if r.get('item_id') in scope.items]}
    result = item(data)
    if result is None:
        raise HTTPException(404, 'Item outside local assignment')
    return result


def fault_projection(data, scope, inventory=False):
    fields = 'id cabinet_id cabinet_index rack_id address rack_index error_code codes description severity status detected_at resolved_at duration_seconds last_seen_at online recent_fault_count'
    def own(row):
        checks = [('cabinet_id', scope.cabinets), ('cabinet_index', scope.groups), ('rack_id', scope.racks)]
        if any(row.get(key) is not None and row[key] not in allowed for key, allowed in checks):
            return False
        if row.get('address') is not None and str(row['address']) not in scope.addresses:
            return False
        return any(row.get(key) in allowed for key, allowed in checks) or str(row.get('address')) in scope.addresses
    def fault(row):
        result = pick(row, fields)
        context = decode_object(row.get('context'))
        result['context'] = pick(context, 'sequence boot_id command_id error_code fault_id cleared resumed')
        step = context.get('current_step')
        result['context']['current_step'] = pick(step, 'rack_id address position_mm target_position_mm progress action') if isinstance(step, dict) else step if isinstance(step, (str, int, float)) else None
        if inventory:
            result.update(pick(row, 'transaction_id'))
        return result
    if 'history' not in data:
        if not own(data):
            raise HTTPException(404, 'Fault outside local assignment')
        return fault(data)
    # HTTP endpoints pass the authoritative addresses into FaultService before
    # counting/pagination. Retain those scoped counts, never raw runtime data.
    history = [fault(r) for r in data.get('history', []) if own(r)]
    active = [fault(r) for r in data.get('active_faults', []) if own(r)]
    warnings = [pick(r, 'address cabinet_id cabinet_index rack_id rack_index count window_minutes maintenance_status last_fault last_detected_at common_code same_fault_repeated latest_occurrence_id active_fault acknowledgement') for r in data.get('maintenance_warnings', []) if own(r)]
    for warning in warnings:
        if isinstance(warning.get('acknowledgement'), dict):
            warning['acknowledgement'] = pick(warning['acknowledgement'], 'username acknowledged_at')
    summary = pick(data.get('summary', {}), 'safety_status active_faults warning_racks faults_24h')
    most = data.get('summary', {}).get('most_affected_rack')
    summary['most_affected_rack'] = pick(most, 'address rack_id cabinet_id cabinet_index rack_index count') if isinstance(most, dict) and own(most) else None
    return {'history': history, 'history_total': data.get('history_total', len(history)), 'active_faults': active, 'maintenance_warnings': warnings,
            'summary': summary,
            'racks': [pick(r, 'address rack_id cabinet_id cabinet_index rack_index online active_fault maintenance_warning safety_status') for r in data.get('racks', []) if own(r)],
            'recovery_pending': [pick(r, 'cabinet_id cabinet_index') for r in data.get('recovery_pending', []) if own(r)],
            'config': pick(data.get('config', {}), 'threshold window_minutes')}
