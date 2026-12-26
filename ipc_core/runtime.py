import json
import logging
import threading
import time
from datetime import datetime, timezone
from uuid import uuid4
from ipc_core.protocol import decode, encode, validate, topic, envelope, canonical
from ipc_core.store import Store, RevisionGap
from ipc_core.snapshot_tables import project

log = logging.getLogger(__name__)
if not log.handlers:
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(name)s %(message)s'))
    log.addHandler(handler)
log.setLevel(logging.INFO)
log.propagate = False


class Runtime:
    def __init__(self, settings, serial):
        self.settings, self.serial = settings, serial
        self.operation_lock = threading.RLock()
        self.store = Store(settings.DB_PATH, settings.DEVICE_ID, settings.DEVICE_TYPE)
        if settings.DEVICE_TYPE == 'IPC':
            with self.store.transaction() as db:
                serial.rack_states = {row['address']: {**json.loads(row['body']), 'position_stale': True}
                                      for row in db.execute('SELECT * FROM hardware_rack_state')}
        from ipc_core.recovery_service import RecoveryService
        self.recovery = RecoveryService(self.store, serial) if settings.DEVICE_TYPE == 'IPCSIM' else None
        from ipc_core.fault_service import FaultService
        self.faults = FaultService(self.store, settings, self.recovery)
        from ipc_core.auth_service import AuthService
        from ipc_core.transaction_service import TransactionService
        from ipc_core.sync_service import SyncService
        self.auth = AuthService(self.store)
        self.transactions = TransactionService(self.store, self.auth, self.send_checked)
        self.transactions.recovery = self.recovery
        self.transactions.recover()
        self.sync = SyncService(self.store)
        self.lease_until = 0
        self.connected = False
        self.hardware_fault = False
        self.hardware_fault_details = {}
        self.person_stopped_motion = False
        self.reported_clear = {}
        self.remote_revision = None
        self._reported_server_online = None
        self._reported_synced = None
        self.recovery_results, self.handled_recoveries = {}, set()
        self.heartbeat_due = False
        self.reported_groups = None
        self.stop_event = threading.Event()
        self.client = None
        self.thread = None
        self.restore_operation_history()

    @property
    def online(self):
        return self.connected and time.time() < self.lease_until

    @property
    def synced(self):
        return self.online and self.remote_revision is not None and self.remote_revision > 0 and self.store.revision() == self.remote_revision and not self.sync.repo.state()['pending_transactions']

    def request_sync(self):
        self.sync.full_required = True
        self.sync.requested_at = 0

    def report_server_state(self):
        online, synced = self.online, self.synced
        if online != self._reported_server_online:
            state = "online" if online else "offline (no valid Server lease)"
            print(f"[Server] MQTT status: {state}")
            self._reported_server_online = online
        if synced != self._reported_synced:
            if synced:
                print(f"[Server] Database synchronized at revision {self.store.revision()}")
            else:
                print("[Server] Database not synchronized")
            self._reported_synced = synced

    def simulation_rejection(self, body):
        """Reason the Simulation guard refuses this command before any Serial write."""
        if not self.recovery:
            return None
        try:
            self.recovery.guard(body['address'])
        except (ValueError, KeyError, TypeError) as exc:
            return str(exc)
        return None

    RECOVERY_ACTIONS = {'RESUME', 'ABORT', 'HOME', 'REQUEST_STATE'}
    RECOVERY_RESULT_LINGER = 120

    def simulation_faults(self):
        """Compact fault context per cabinet group so the Server can explain and recover it."""
        from ipc_core.recovery_service import LOCKED
        now = datetime.now(timezone.utc)
        result = []
        for state in self.recovery.states():
            group = state['cabinet_index']
            context = state.get('fault_context') or {}
            sensors = state.get('sensors') or {}
            faults = {str(rack): codes for rack, codes in (sensors.get('faults') or {}).items() if codes}
            last = self.recovery_results.get(group)
            if last and (now - datetime.fromisoformat(last['at'])).total_seconds() > self.RECOVERY_RESULT_LINGER:
                last = None
            if state['system_state'] not in LOCKED and not faults and sensors.get('position_trusted', True) is True and not last:
                continue
            result.append(dict(
                cabinet_index=group, online=state['online'], system_state=state['system_state'],
                previous_state=state.get('previous_state') or context.get('previous_state'),
                error_code='COMMUNICATION_LOST' if not state['online'] else context.get('error_code'),
                classification=context.get('classification'), fault_id=context.get('fault_id'),
                cleared=bool(context.get('cleared')), rack_id=context.get('rack_id'),
                command_id=context.get('command_id'), operation=context.get('operation'),
                position_trusted=sensors.get('position_trusted'), sensor_faults=faults,
                allowed_actions=state.get('allowed_actions') or [], last_recovery=last))
        return result

    def handle_recovery(self, message):
        """Server-requested Simulation recovery; the edge re-validates every precondition."""
        if message['message_id'] in self.handled_recoveries:
            return
        self.handled_recoveries.add(message['message_id'])
        body = message['payload']
        group, action = body.get('cabinet_index'), body.get('action')
        outcome = dict(action=action, request_id=message['message_id'], at=datetime.now(timezone.utc).isoformat())
        try:
            if not self.recovery:
                raise ValueError('Simulation recovery is unavailable')
            if type(group) is not int or group not in self.recovery.groups():
                raise ValueError('Cabinet group outside assignment')
            if action not in self.RECOVERY_ACTIONS:
                raise ValueError('Unsupported recovery action')
            if datetime.fromisoformat(body['expires_at']) < datetime.now(timezone.utc):
                raise ValueError('Recovery request expired')
            with self.operation_lock:
                if action == 'REQUEST_STATE':
                    self.recovery.send(group, 'REQUEST_STATE')
                else:
                    self.recovery.recover(group, action, body.get('fault_id'), body.get('confirmed') is True)
            outcome['ok'] = True
        except (ValueError, KeyError, TypeError) as exc:
            outcome.update(ok=False, error=str(exc))
        if type(group) is int:
            self.recovery_results[group] = outcome
        self.heartbeat_due = True
        log.info('simulation.recovery device=%s group=%s action=%s ok=%s error=%s', self.settings.DEVICE_ID,
                 group, action, outcome['ok'], outcome.get('error'))

    def report_command(self, command_id, state):
        with self.store.transaction() as db:
            saved = db.execute('SELECT result FROM edge_operations WHERE id=?', (command_id,)).fetchone()
        result = json.loads(saved[0]) if saved and saved[0] else {"state": state}
        log.info('command.result device=%s command=%s state=%s', self.settings.DEVICE_ID, command_id, state)
        self.store.emit("events", "events.command_result", result, command_id=command_id)

    def reject_command(self, command_id, body, reason, approval_state=None):
        """Definite non-execution: nothing was written to Serial, so the Server may release it."""
        with self.store.transaction() as db:
            db.execute("INSERT OR IGNORE INTO edge_operations(id,body,state,result) VALUES(?,?,?,?)",
                       (command_id, canonical(body), "expired",
                        canonical({"state": "expired", "error": reason, "not_executed": True})))
            if approval_state:
                db.execute("UPDATE edge_command_approvals SET state=? WHERE id=?", (approval_state, command_id))
        self.report_command(command_id, "expired")

    def needs_approval(self, body):
        # Server goods movements wait for the local operator; on real hardware every Server OPEN/CLOSE does.
        return body.get('kind') in {'PUT', 'PICK', 'ADJUST'} or (
            self.settings.DEVICE_TYPE == 'IPC' and body.get('action') in {'OPEN', 'CLOSE'})

    def is_held(self, command_id):
        with self.store.transaction() as db:
            return db.execute("SELECT 1 FROM edge_command_approvals WHERE id=?", (command_id,)).fetchone() is not None

    def hold_command(self, message):
        command_id = message["command_id"]
        with self.store.transaction() as db:
            held = db.execute("SELECT 1 FROM edge_command_approvals WHERE id=?", (command_id,)).fetchone()
            current = message.get("revision") == self.store.revision(db=db)
            if not held and current:
                from ipc_core.transaction_journal import now
                db.execute("INSERT INTO edge_command_approvals VALUES(?,?,?,?)",
                           (command_id, canonical(message), now(), "pending"))
        if not held and not current:
            self.request_sync()
            return
        log.info('command.awaiting_approval device=%s command=%s', self.settings.DEVICE_ID, command_id)
        self.store.emit("events", "events.command_result", {"state": "awaiting_approval"}, command_id=command_id)

    APPROVAL_LINGER = 5      # seconds a finished command stays visible to the operator
    APPROVAL_TRACK_LIMIT = 600

    def pending_approvals(self):
        """Held commands plus confirmed ones the device has not finished yet."""
        with self.store.transaction(write=False) as db:
            rows = db.execute("""SELECT a.*, o.state AS operation_state, o.result, t.created_at AS sent_at, t.updated_at,
                c.state AS confirmation_state, c.success, c.error AS confirmation_error
                FROM edge_command_approvals a LEFT JOIN edge_operations o ON o.id=a.id
                LEFT JOIN edge_operation_times t ON t.id=a.id
                LEFT JOIN edge_operation_confirmations c ON c.id=a.id
                WHERE a.state IN ('pending','approved') ORDER BY a.received_at""").fetchall()
        states = {s['cabinet_index']: s for s in self.recovery.states()} if self.recovery else {}
        now = datetime.now(timezone.utc)
        result = []
        for row in rows:
            body = json.loads(row['message'])['payload']
            entry = {'id': row['id'], 'state': row['state'], 'kind': body.get('kind'), 'address': body.get('address'),
                     'action': body.get('action'), 'received_at': row['received_at'], **(body.get('details') or {})}
            if row['state'] == 'approved':
                outcome = json.loads(row['result'] or '{}')
                execution = outcome.get('execution_state') or ('failed' if outcome.get('error') else
                            {'uncertain': 'sending', 'sent': 'sent'}.get(row['operation_state'], 'failed'))
                finished = execution in {'completed', 'fault', 'paused', 'failed'}
                since = row['updated_at'] if finished else row['sent_at']
                # Moved goods stay listed until the Server records the operator's outcome.
                awaiting = bool(body.get('kind')) and execution == 'completed' and row['operation_state'] in {'sent', 'uncertain'}
                settled = bool(body.get('kind')) and row['operation_state'] in {'confirmed', 'failed'}
                if settled and not (execution == 'completed' and self.left_open(row['id'], body['address'], states)):
                    continue
                if not awaiting and not settled and (not since or (now - datetime.fromisoformat(since)).total_seconds() > (
                        self.APPROVAL_LINGER if finished else self.APPROVAL_TRACK_LIMIT)):
                    continue
                address = body.get('address')
                entry.update(execution=execution, finished=finished, error=outcome.get('error'),
                             awaiting_confirmation=awaiting, awaiting_decision=settled,
                             confirmation=row['confirmation_state'] and {'state': row['confirmation_state'],
                                 'success': bool(row['success']), 'error': row['confirmation_error']})
                if not self.recovery:
                    state = self.serial.rack_states.get(address, {}).get('hardware_state')
                    entry['device'] = {'online': self.serial.connected, 'system_state': state,
                                       'is_moving': state in {'OPENING', 'CLOSING'}}
                    result.append(entry)
                    continue
                simulation = states.get((int(address) - 1) // 6 + 1) if address is not None else None
                rack = ((simulation or {}).get('racks') or {}).get(str(address)) or {}
                entry['device'] = {'online': bool(simulation and simulation.get('online')),
                                   'system_state': (simulation or {}).get('system_state'),
                                   'position_mm': rack.get('position_mm'),
                                   'target_position_mm': rack.get('target_position_mm'),
                                   'is_moving': bool(rack.get('is_moving'))}
            result.append(entry)
        return result

    def left_open(self, command_id, address, states):
        """The rack still stands open from this command and nothing has moved the cabinet since."""
        if self.recovery:
            state = states.get((int(address) - 1) // 6 + 1) or {}
            return bool(state.get('online') and state.get('system_state') == 'OPEN' and state.get('active_rack') == address
                        and state.get('last_command_id') == command_id)
        # Rack 1 is fixed to the Master and always reports UNKNOWN, even while its aisle is open.
        if self.serial.rack_states.get(address, {}).get('hardware_state') == 'CLOSED':
            return False
        with self.store.transaction(write=False) as db:
            return not db.execute("""SELECT 1 FROM edge_operations WHERE rowid > (SELECT rowid FROM edge_operations WHERE id=?)
                AND state NOT IN ('rejected','expired')
                AND COALESCE(json_extract(body,'$.action'),json_extract(body,'$.kind')) != 'STATUS'""", (command_id,)).fetchone()

    def finish_command(self, command_id, action):
        """After the goods outcome is settled, the operator keeps the rack open or closes the cabinet."""
        if action not in {'KEEP_OPEN', 'CLOSE'}:
            raise ValueError('Choose KEEP_OPEN or CLOSE')
        with self.operation_lock:
            if not any(row['id'] == command_id and row.get('awaiting_decision') for row in self.pending_approvals()):
                raise ValueError('The transaction rack is no longer open')
            if action == 'CLOSE':
                with self.store.transaction(write=False) as db:
                    body = json.loads(db.execute('SELECT body FROM edge_operations WHERE id=?', (command_id,)).fetchone()[0])
                self.store.execute_local(str(uuid4()), body['rack_id'], 'HOME' if self.recovery else 'CLOSE', self.send_checked)
            with self.store.transaction() as db:
                db.execute("UPDATE edge_command_approvals SET state='finished' WHERE id=?", (command_id,))
        return action

    def decide_approval(self, command_id, approve):
        """Operator decision on a held Server command. Only an approval writes to Serial."""
        with self.operation_lock:
            with self.store.transaction() as db:
                row = db.execute("SELECT * FROM edge_command_approvals WHERE id=?", (command_id,)).fetchone()
            if not row or row['state'] != 'pending':
                raise ValueError('Command is no longer awaiting confirmation')
            message = json.loads(row['message'])
            body = message['payload']
            if not approve:
                self.reject_command(command_id, body, 'Người vận hành tại IPC đã hủy lệnh', 'cancelled')
                return 'cancelled'
            if (rejection := self.simulation_rejection(body)):
                self.reject_command(command_id, body, rejection, 'cancelled')
                raise ValueError(rejection)
            with self.store.transaction() as db:
                if self.transactions.repo.active(db):
                    raise ValueError('Local physical transaction is active')
            # Before execute(), which records an uncertain command: this one stays pending instead.
            self.check_infrared(body)
            # The cache was validated on receipt; rack and address are re-checked against it here.
            try:
                state = self.store.execute({**message, 'revision': self.store.revision()}, self.send_checked, self.online)
            except Exception:
                with self.store.transaction() as db:
                    done = db.execute("SELECT state FROM edge_operations WHERE id=?", (command_id,)).fetchone()
                if not done:
                    raise
                state = done[0]
            with self.store.transaction() as db:
                db.execute("UPDATE edge_command_approvals SET state='approved' WHERE id=?", (command_id,))
            self.report_command(command_id, state)
            return state

    def confirm_goods(self, user_id, command_id, success, note):
        """Queue the operator's goods outcome. Only the Server changes stock, then finalizes the command."""
        with self.operation_lock:
            grant = self.auth.authorize(user_id, 'inventory.move').get('grant')
            if not note.strip():
                raise ValueError('Record operator evidence of actual business outcome')
            with self.store.transaction() as db:
                row = db.execute("""SELECT o.body, o.state, o.result, c.state AS confirmation, c.success
                    FROM edge_command_approvals a JOIN edge_operations o ON o.id=a.id
                    LEFT JOIN edge_operation_confirmations c ON c.id=a.id
                    WHERE a.id=? AND a.state='approved'""", (command_id,)).fetchone()
                if (not row or not json.loads(row['body']).get('kind') or row['state'] not in {'sent', 'uncertain'}
                        or json.loads(row['result'] or '{}').get('execution_state') != 'completed'):
                    raise ValueError('Command is not awaiting a goods confirmation')
                if row['confirmation'] == 'sending':
                    if bool(row['success']) != success:
                        raise ValueError('Another outcome was already sent to the Server')
                    return 'sending'
                message = envelope(self.settings.DEVICE_ID, self.settings.DEVICE_TYPE, 'events.operation_confirm',
                                   {'operation_id': command_id, 'success': success, 'note': note.strip(),
                                    'user_id': user_id, 'grant': grant}, command_id=command_id)
                db.execute("INSERT OR REPLACE INTO edge_operation_confirmations VALUES(?,?,?,?,'sending',NULL)",
                           (command_id, message['message_id'], success, note.strip()))
                self.store.enqueue(db, 'events', message)
            return 'sending'

    def check_infrared(self, body):
        if self.settings.DEVICE_TYPE == 'IPC' and self.serial.rack_states.get(body['address'], {}).get('infrared_detected'):
            raise ValueError('Person detected by infrared safety sensor; rack motion is stopped')

    def send_checked(self, body):
        if self.recovery:
            self.recovery.guard(body['address'])
        with self.store.transaction() as db:
            active = self.transactions.repo.active(db)
            if active and active['transaction_id'] != body.get('transaction_id') and body['action'] not in ({'STOP', 'RESET', 'STATUS'} if self.settings.DEVICE_TYPE == 'IPC' else {'STOP'}):
                raise ValueError('A local physical transaction owns the hardware')
        # Preserve the existing physical breakdown interlock for open/close.
        if body["action"] in {"OPEN", "CLOSE", "VENTILATE"}:
            self.check_infrared(body)
            with self.store.transaction() as db:
                exists = db.execute("SELECT 1 FROM sqlite_master WHERE name='breakdown_snapshots'").fetchone()
                row = db.execute("SELECT * FROM breakdown_snapshots WHERE rack_id=? ORDER BY id DESC LIMIT 1", (body["rack_id"],)).fetchone() if exists else None
                if self.settings.DEVICE_TYPE != 'IPC' and row and any(row[k] for k in ("is_obstructed", "is_skewed", "is_overload_motor")):
                    raise ValueError("Active hardware breakdown; wait for an explicit clear snapshot")
        if self.recovery:
            self.recovery.send((int(body['address'])-1)//6+1, 'EXECUTE',
                               address=body['address'], action=body['action'],
                               command_id=body.get('command_id') or body.get('transaction_id') or str(__import__('uuid').uuid4()))
        else:
            if self.settings.DEVICE_TYPE == 'IPC' and body['action'] in {'STOP', 'RESET'}:
                profile = getattr(self.serial, 'capability', None)
                if profile and not 1 <= body['address'] <= profile['rack_count']:
                    raise ValueError('Rack outside firmware capability')
                body = {**body, 'address': 1}
            self.serial.send_domain(body)

    def receive(self, route, raw):
        cfg = self.settings
        message = decode(raw)
        validate(route, message, cfg.DEVICE_ID, cfg.DEVICE_TYPE, "down")
        kind = message["message_type"]
        if kind == 'ack.transaction':
            self.sync.acknowledge(message)
        elif kind == 'status.ready':
            self.sync.handshake(message['payload'])
        elif kind == 'status.reconciled':
            if self.sync.ready and message['payload'].get('revision') == self.store.revision():
                with self.store.transaction() as db:
                    allowed = self.sync.repo.can_pull(db)
                if allowed:
                    self.sync.reconciled()
        elif kind == "ack.received":
            self.store.delivered(message["correlation_id"])
        elif kind == "ack.rejected":
            self.sync.failed(message.get('correlation_id'), message['payload'].get('reason', 'Rejected'))
            with self.store.transaction() as db:
                db.execute("INSERT INTO edge_runtime(body) VALUES(?)", (json.dumps(message),))
                db.execute("DELETE FROM edge_outbox WHERE id=?", (message["correlation_id"],))
                db.execute("UPDATE edge_operation_confirmations SET state='rejected', error=? WHERE message_id=?",
                           (message['payload'].get('reason', 'Rejected'), message["correlation_id"]))
        elif kind == "status.lease":
            until = datetime.fromisoformat(message["payload"]["expires_at"]).timestamp()
            self.lease_until = min(until, time.time()+35)
            self.remote_revision = message["payload"]["revision"]
        elif kind.startswith("sync."):
            if not self.sync.accept_master(message):
                return
            try:
                result = self.store.apply(message, project, allow_revision_reset=True)
                if result in ('applied', 'duplicate'):
                    self.sync.reconciled()
                if result != 'deferred':
                    self.remote_revision = max(self.remote_revision or 0, message["revision"])
            except (RevisionGap, ValueError, KeyError):
                self.request_sync()
                raise
        elif kind == "command.finalize":
            state = message["payload"]["state"]
            if state not in {"confirmed", "failed"}:
                raise ValueError("Invalid final operation state")
            with self.store.transaction() as db:
                body = canonical(message["payload"]["command"])
                previous = db.execute("SELECT body FROM edge_operations WHERE id=?", (message["command_id"],)).fetchone()
                # Display details (product names) may be edited on the Server meanwhile, and the
                # Server extends expires_at once the IPC operator releases an approval command.
                strip = lambda raw: {k: v for k, v in json.loads(raw).items() if k not in {'details', 'expires_at'}}
                if previous and strip(previous[0]) != strip(body):
                    raise ValueError("Finalization command mismatch")
                body = previous[0] if previous else body
                db.execute("INSERT INTO edge_operations(id,body,state) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state",
                           (message["command_id"], body, state))
                ack = envelope(cfg.DEVICE_ID, cfg.DEVICE_TYPE, "ack.command", {}, correlation_id=message["message_id"])
                self.store.enqueue(db, "ack", ack)
        elif kind == "command.recovery":
            self.handle_recovery(message)
        elif kind == "command.execute":
            log.info('command.receive device=%s command=%s rack=%s address=%s action=%s', cfg.DEVICE_ID,
                     message['command_id'], message['payload'].get('rack_id'), message['payload'].get('address'), message['payload'].get('action'))
            with self.store.transaction() as db:
                if self.transactions.repo.active(db):
                    raise ValueError('Local physical transaction is active')
            body = message["payload"]
            with self.store.transaction() as db:
                old = db.execute("SELECT * FROM edge_operations WHERE id=?", (message["command_id"],)).fetchone()
            if old:
                if old["body"] != canonical(body):
                    raise ValueError("Command ID collision")
                state = old["state"]
            elif self.needs_approval(body) and self.is_held(message["command_id"]):
                self.hold_command(message)
                return
            elif datetime.fromisoformat(body["expires_at"]) < datetime.now(timezone.utc):
                state = "expired"
                with self.store.transaction() as db:
                    db.execute("INSERT OR IGNORE INTO edge_operations(id,body,state) VALUES(?,?,?)",
                               (message["command_id"], canonical(body), state))
            elif (rejection := self.simulation_rejection(body)):
                # Nothing was written to Serial: report a definite non-execution
                # so the Server releases the command instead of leaving it uncertain.
                self.reject_command(message["command_id"], body, rejection)
                return
            elif self.needs_approval(body):
                self.hold_command(message)
                return
            else:
                try:
                    state = self.store.execute(message, self.send_checked, self.online)
                except RevisionGap:
                    self.request_sync()
                    return
                except Exception:
                    with self.store.transaction() as db:
                        row = db.execute("SELECT state FROM edge_operations WHERE id=?", (message["command_id"],)).fetchone()
                    if not row:
                        raise
                    state = row[0]
            self.report_command(message["command_id"], state)
        else:
            raise ValueError("Unsupported downlink")

    def record_serial(self, message):
        if self.settings.DEVICE_TYPE == 'IPC':
            address = message.payload.get('rack_id')
            if (message.payload.get('hardware_result') == 'FAILED' and
                    message.payload.get('hardware_error') == 'PERSON_DETECTED' and
                    message.payload.get('hardware_command') in {'OPEN', 'CLOSE'}):
                # The Master sends the infrared frame of the aisle right after this result.
                self.person_stopped_motion = True
            if message.payload.get('infrared_detected') is not None and address:
                detected = bool(message.payload['infrared_detected'])
                rack_state = self.serial.rack_states.setdefault(address, {})
                # A person beside a stationary rack only blocks commands; stopping a motion is a fault.
                fault = detected and bool(self.person_stopped_motion or rack_state.get('infrared_fault'))
                self.person_stopped_motion = False
                rack_state.update(infrared_detected=detected, infrared_fault=fault)
                message.payload['is_obstructed'] = int(fault)
                # Persist the explicit sensor edge into the same occurrence
                # service consumed by the Faults page.
                group = (int(address) - 1) // 6 + 1
                # Each observation covers the whole cabinet: list every faulted rack so that
                # a clear frame from one sensor does not resolve another rack's fault.
                faulted = {rack: ['PERSON_DETECTED'] for rack, state in self.serial.rack_states.copy().items()
                           if state.get('infrared_fault')}
                self.faults.observe({
                    'cabinet_index': group, 'system_state': 'ERROR' if faulted else 'IDLE',
                    'online': True, 'fault_context': {'rack_id': int(address),
                    'error_code': 'PERSON_DETECTED'} if fault else {},
                    'sensors': {'faults': faulted},
                    'racks': {}, 'active_command_id': None,
                })
            cached = self.serial.rack_states.get(address)
            if cached:
                with self.store.transaction() as db:
                    db.execute('INSERT OR REPLACE INTO hardware_rack_state VALUES(?,?)', (address, canonical(cached)))
            self.report_hardware_command(message.payload)
        if message.msg_type == 'simulation_state':
            if self.recovery:
                try:
                    accepted = self.recovery.receive(message.payload)
                except (ValueError, KeyError, TypeError):
                    self.recovery.lost(message.payload.get('cabinet_index'))
                    raise
                if accepted:
                    state = next((s for s in self.recovery.states() if s['cabinet_index'] == message.payload['cabinet_index']), None)
                    if state:
                        self.faults.observe(state)
                    if state:
                        self.report_simulation_command(state)
                    # An operator request may hold the lock across a Server round trip. Waiting here
                    # would stall every Serial link; the next snapshot (2 s) reconciles instead.
                    if state and self.operation_lock.acquire(blocking=False):
                        try:
                            self.transactions.reconcile(state)
                        finally:
                            self.operation_lock.release()
            return
        if message.msg_type not in {"telemetry", "event", "ack"}:
            return
        # Extended Simulation faults suspend the journal until reconciliation.
        # Legacy fault frames remain visible but do not destroy resumable context.
        locked = self.recovery and any(s['cabinet_index'] == (int(message.payload.get('rack_id', 1))-1)//6+1 and
                                      s['system_state'] in {'ERROR', 'RECOVERING', 'STOPPED', 'COMMUNICATION_LOST'} for s in self.recovery.states())
        if not self.recovery and not locked:
            if self.settings.DEVICE_TYPE == 'IPC':
                self.transactions.observe_hardware(message.payload)
            else:
                self.transactions.observe(message.payload)
        fault_keys = ('is_obstructed', 'is_skewed', 'is_overload_motor')
        if any(key in message.payload for key in fault_keys):
            self.hardware_fault = any(message.payload.get(key) for key in fault_keys)
            self.hardware_fault_details = dict(message.payload) if self.hardware_fault else {}
        if self.settings.DEVICE_TYPE == 'IPC':
            faults = [{**rack, 'rack_id': address} for address, rack in self.serial.rack_states.copy().items()
                      if rack.get('hardware_state') == 'ERROR' or rack.get('infrared_fault')]
            self.hardware_fault = bool(faults)
            self.hardware_fault_details = faults[0] if faults else {}
        kind = "telemetry.sample" if message.msg_type == "telemetry" else "events.serial"
        channel = kind.split(".")[0]
        outgoing = envelope(self.settings.DEVICE_ID, self.settings.DEVICE_TYPE, kind, message.payload)
        with self.store.transaction() as db:
            db.execute("INSERT INTO edge_runtime(body) VALUES(?)", (json.dumps(outgoing),))
            address = message.payload.get("rack_id")
            assigned = any(r.get("kind") == "rack" and str(r["data"]["rack_code"]) == str(address)
                           for r in (json.loads(row[0]) for row in db.execute("SELECT body FROM edge_records")))
            # Simulation repeats fault flags every cycle; the Server needs "no fault" only once.
            clear = message.payload.keys() == {'rack_id', *fault_keys} and not any(message.payload[key] for key in fault_keys)
            if assigned and not (clear and self.reported_clear.get(address)):
                self.store.enqueue(db, channel, outgoing)
            if any(key in message.payload for key in fault_keys):
                self.reported_clear[address] = assigned and clear

    def report_hardware_command(self, payload):
        command_id = payload.get('command_id')
        if not command_id:
            return
        result_status = payload.get('hardware_result')
        state = payload.get('hardware_state')
        error = payload.get('hardware_error')
        if result_status:
            execution = 'completed' if result_status == 'SUCCESS' else 'fault'
        elif state in {'OPENING', 'CLOSING'}:
            execution = 'moving'
        else:
            return
        timestamp = datetime.now(timezone.utc).isoformat()
        with self.store.transaction() as db:
            row = db.execute('SELECT * FROM edge_operations WHERE id=?', (command_id,)).fetchone()
            if not row:
                return
            # Frames may name another rack of the sequence; the Server matches the commanded one.
            body = json.loads(row['body'])
            result = {'state': 'sent', 'execution_state': execution, 'address': body['address'],
                      'action': body.get('action') or body.get('kind'), 'cabinet_index': (body['address'] - 1) // 6 + 1,
                      'hardware_state': state, 'error': error, 'evidence': payload}
            previous = json.loads(row['result'] or '{}')
            if previous.get('execution_state') in {'completed','fault'}:
                return
            db.execute('UPDATE edge_operations SET result=? WHERE id=?', (canonical(result), command_id))
            db.execute('UPDATE edge_operation_times SET updated_at=?,completed_at=CASE WHEN ?=\'completed\' THEN ? ELSE completed_at END WHERE id=?', (timestamp,execution,timestamp,command_id))
            if row['state'] in {'sent','uncertain'}:
                outgoing = envelope(self.settings.DEVICE_ID, self.settings.DEVICE_TYPE, 'events.command_result', result, command_id=command_id)
                self.store.enqueue(db, 'events', outgoing)

    def report_simulation_command(self, snapshot, observed_at=None, publish=True):
        """Persist actual local/Server execution independently of delivery state."""
        from ipc_core.operation_history import execution_result
        command_id = snapshot.get('active_command_id') or snapshot.get('last_command_id')
        if not command_id:
            return
        timestamp = datetime.fromtimestamp(observed_at, timezone.utc).isoformat() if observed_at is not None else datetime.now(timezone.utc).isoformat()
        with self.store.transaction() as db:
            row = db.execute('SELECT * FROM edge_operations WHERE id=?', (command_id,)).fetchone()
            if not row or row['state'] in {'rejected','expired','failed'}:
                return
            body = json.loads(row['body'])
            result = execution_result(snapshot, command_id, body['address'], body.get('action') or body.get('kind'))
            if not result:
                return
            db.execute('INSERT OR IGNORE INTO edge_operation_times(id,created_at,updated_at) VALUES(?,?,?)', (command_id,timestamp,timestamp))
            previous = json.loads(row['result'] or '{}')
            if result['execution_state'] == 'completed':
                db.execute('UPDATE edge_operation_times SET completed_at=COALESCE(completed_at,?) WHERE id=?', (timestamp,command_id))
            if previous.get('execution_state') == 'completed' or row['result'] == canonical(result):
                return
            db.execute('UPDATE edge_operations SET result=? WHERE id=?', (canonical(result), command_id))
            db.execute('UPDATE edge_operation_times SET updated_at=? WHERE id=?', (timestamp,command_id))
            if publish and row['state'] == 'sent':
                # MQTT retains its existing moving/completed/fault vocabulary.
                wire_result = {**result,'execution_state':'fault'} if result['execution_state']=='paused' else result
                outgoing = envelope(self.settings.DEVICE_ID, self.settings.DEVICE_TYPE, 'events.command_result', wire_result, command_id=command_id)
                self.store.enqueue(db, 'events', outgoing)
        log.info('command.execution device=%s command=%s execution=%s address=%s', self.settings.DEVICE_ID, command_id, result['execution_state'],body['address'])

    def restore_operation_history(self):
        if not self.recovery:
            return
        with self.store.transaction() as db:
            history = [(row['timestamp'],json.loads(row['body'])) for row in db.execute('SELECT timestamp,body FROM simulation_history ORDER BY id')]
            history += [(row['received_at'],json.loads(row['body'])) for row in db.execute('SELECT received_at,body FROM simulation_state')]
        for timestamp,snapshot in history:
            if 'cabinet_index' in snapshot and 'racks' in snapshot and snapshot.get('system_state') != 'COMMUNICATION_LOST':
                self.report_simulation_command(snapshot,observed_at=timestamp,publish=False)

    def start(self):
        if not self.settings.MQTT_HOST:
            print("[MQTT] Disabled: MQTT_HOST is empty")
            return
        from ipc_core.mqtt_client import create_client
        cfg = self.settings
        self.client = create_client(cfg)
        def connected(c, userdata, flags, reason, properties):
            self.connected = not reason.is_failure
            self.lease_until = 0
            if self.connected:
                print(f"[MQTT] Broker connected: {cfg.MQTT_HOST}:{cfg.MQTT_PORT} (TLS {'on' if cfg.MQTT_TLS else 'off'})")
                c.subscribe(f"inventory/v1/{cfg.DEVICE_ID}/down/+", qos=1)
                self.sync.connected()
            else:
                print(f"[MQTT] Broker connection failed: {reason}")
            self.report_server_state()
        def disconnected(*args):
            self.connected, self.lease_until = False, 0
            self.sync.disconnected()
            reason = args[3] if len(args) > 3 else "connection closed"
            print(f"[MQTT] Broker disconnected: {reason}")
            self.report_server_state()
        def incoming(c, userdata, msg):
            if msg.retain and msg.topic.endswith('/command'):
                log.error("Rejected retained command")
                c.ack(msg.mid, msg.qos)
                return
            try:
                self.receive(msg.topic, msg.payload)
            except (ValueError, KeyError, TypeError):
                log.exception("Rejected downlink")
            except Exception:
                log.exception("Transient processing failure")
                return
            c.ack(msg.mid, msg.qos)
        self.client.on_connect, self.client.on_disconnect, self.client.on_message = connected, disconnected, incoming
        print(f"[MQTT] Connecting to broker {cfg.MQTT_HOST}:{cfg.MQTT_PORT} (TLS {'on' if cfg.MQTT_TLS else 'off'})")
        self.client.connect_async(cfg.MQTT_HOST, cfg.MQTT_PORT, keepalive=20)
        self.client.loop_start()
        self.thread = threading.Thread(target=self.pump, daemon=True)
        self.thread.start()

    def pump(self):
        heartbeat = 0
        while not self.stop_event.wait(2):
            try:
                self.report_server_state()
                if not self.connected:
                    continue
                outgoing = self.sync.next_message()
                if outgoing:
                    try:
                        info = self.client.publish(topic(self.settings.DEVICE_ID, 'up', outgoing['message_type'].split('.')[0]), encode(outgoing), qos=1)
                        info.wait_for_publish(timeout=2)
                        if not info.is_published():
                            self.sync.failed(outgoing['message_id'], 'MQTT publish not acknowledged')
                    except Exception as exc:
                        self.sync.failed(outgoing['message_id'], exc)
                        raise
                # Lets the Server offer only cabinet groups whose Simulation answers;
                # a group going on/offline is reported at once, not on the next beat.
                groups = sorted(s['cabinet_index'] for s in self.recovery.states() if s['online']) if self.recovery else None
                if time.monotonic()-heartbeat > 10 or self.heartbeat_due or groups != self.reported_groups:
                    self.heartbeat_due, self.reported_groups = False, groups
                    status = {"serial_connected": self.serial.connected}
                    if self.recovery:
                        status["simulation_groups"] = groups
                        status["simulation_faults"] = self.simulation_faults()
                    self.store.emit("status", "status.heartbeat", status)
                    heartbeat = time.monotonic()
                batch_started = time.monotonic()
                for row in self.store.pending():
                    # SyncService owns reconnect ordering; discard obsolete legacy sync requests.
                    if row['channel'] == 'sync':
                        self.store.delivered(row['id'])
                        continue
                    msg = json.loads(row["body"])
                    info = self.client.publish(topic(self.settings.DEVICE_ID, "up", row["channel"]), encode(msg), qos=1)
                    info.wait_for_publish(timeout=2)
                    if row["channel"] == "ack" and info.is_published():
                        self.store.delivered(row["id"])
                    elif info.is_published():
                        self.store.sent(row["id"])
                    else:
                        break
                    if time.monotonic()-batch_started >= 2:
                        break
            except Exception:
                log.exception("Outbox send failed; retrying")

    def stop(self):
        self.stop_event.set()
        if self.thread:
            self.thread.join(timeout=5)
        if self.client:
            self.client.disconnect()
            self.client.loop_stop()
        self.store.close()
