"""End-to-end business tests with real SQLite and Server MQTT envelopes."""
import json
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4
from django.contrib.auth import get_user_model
from django.test import TestCase
from sqlalchemy import create_engine
from ipc_core.app.database.database import Base
from ipc_core.app.database.models import inventory, environment, runtime as runtime_models, auth, system
from ipc_core.runtime import Runtime
from ipc_core.protocol import envelope, encode, topic, checksum
from ipc_core.snapshot_tables import project
from ipc_core.sync_service import transaction_payload
from .models import Device, Cabinet, Rack, Shelf, Bin, Item, Stock, Outbox, PhysicalTransaction, Ledger
from .services import refresh, full_snapshot, queue
from .mqtt import receive
from Simulation.virtual_serial.virtual_master_controller import MasterCom
from ipc_core.adapters import SimulationAdapter


class OfflineWorkflowTests(TestCase):
    device_kind = 'IPCSIM'
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.user = get_user_model().objects.create_superuser('offline-operator', '', 'offline-password')
        self.device = Device.objects.create(device_id='offline-sim', device_type=self.device_kind, name='SIM')
        cabinet = Cabinet.objects.create(device=self.device, code='1', name='Cabinet', domain=self.device_kind)
        self.rack = Rack.objects.create(cabinet=cabinet, address=1)
        shelf = Shelf.objects.create(rack=self.rack, code='S1')
        self.bin = Bin.objects.create(shelf=shelf, code='B1', capacity=100)
        self.item = Item.objects.create(code='ITEM', name='Item', unit='pcs')
        Stock.objects.create(item=self.item, bin=self.bin, quantity=10)
        refresh(self.device)
        path = Path(self.directory.name)/'edge.db'
        engine = create_engine(f'sqlite:///{path.as_posix()}')
        Base.metadata.create_all(engine)
        engine.dispose()
        self.writes = []
        self.cfg = SimpleNamespace(DB_PATH=str(path), DEVICE_ID=self.device.pk, DEVICE_TYPE=self.device_kind,
                       MQTT_HOST='')
        self.serial = SimpleNamespace(connected=True, send_domain=lambda command: self.writes.append(command))
        self.simulation = MasterCom(0, port='') if self.device_kind == 'IPCSIM' else None
        if self.simulation:
            def send(raw):
                command = json.loads(raw)
                if command['operation'] == 'EXECUTE':
                    self.writes.append({'action': command['action'], 'address': command['address']})
                if not self.simulation.control(command):
                    raise ValueError('Simulation rejected fixture command')
            self.serial.send = send
        self.addCleanup(lambda: self.edge.store.close())
        self.edge = Runtime(self.cfg, self.serial)
        self.handshake()
        self.deliver_snapshot()
        if self.simulation:
            self.edge.recovery.poll()
            self.deliver_mechanics()

    def deliver_mechanics(self):
        if not self.simulation:
            return
        self.simulation.publish_state()
        while not self.simulation.messages.empty():
            message = SimulationAdapter().parse(self.simulation.messages.get_nowait())
            if message:
                self.edge.record_serial(message)

    def down(self, msg):
        self.edge.receive(topic(self.device.pk, 'down', msg['message_type'].split('.')[0]), encode(msg))

    def up(self, msg):
        receive(topic(self.device.pk, 'up', msg['message_type'].split('.')[0]), encode(msg))

    def handshake(self):
        self.edge.sync.connected()
        self.up(self.edge.sync.next_message())
        # UUID ordering is not chronological: select this connection's nonce explicitly.
        msg = Outbox.objects.get(body__message_type='status.ready', body__payload__nonce=self.edge.sync.nonce).body
        self.down(msg)

    def deliver_snapshot(self):
        self.device.refresh_from_db()
        full_snapshot(self.device)
        rows = Outbox.objects.filter(body__message_type='sync.full', body__revision=self.device.revision)
        for row in rows:
            self.down(row.body)

    def qty(self):
        with self.edge.store.transaction() as db:
            return db.execute('SELECT quantity FROM item_locations WHERE item_id=? AND bin_id=?', (self.item.pk,self.bin.pk)).fetchone()[0]

    def test_login_does_not_lock_after_repeated_invalid_passwords(self):
        for _ in range(6):
            with self.assertRaisesMessage(ValueError, 'Invalid credentials or user not yet synchronized'):
                self.edge.auth.login('offline-operator', 'wrong-password')

    def test_user_without_edge_permission_is_synced_for_login(self):
        viewer = get_user_model().objects.create_user('viewer', password='viewer-password')
        refresh(self.device)
        auth_record = next(record for record in self.device.snapshot if record['key'] == f'auth:{viewer.pk}')
        self.assertEqual(auth_record['data']['username'], 'viewer')
        self.assertEqual(auth_record['data']['permissions'], [])

    def server_command(self, kind, **data):
        """Server command approved on the IPC and written to the (fake) Serial link."""
        import time
        from django.utils import timezone
        from .services import create_operation
        self.device.refresh_from_db()
        Device.objects.filter(pk=self.device.pk).update(last_seen=timezone.now(), serial_connected=True,
                                                        acknowledged_revision=self.device.revision)
        self.edge.connected, self.edge.lease_until = True, time.time() + 30
        with self.settings(HARDWARE_ENABLED=True):
            op = create_operation(self.user, dict(device_id=self.device.pk, rack_id=self.rack.pk, kind=kind, request_key=f'server-{kind}', **data))
        self.down(Outbox.objects.get(body__message_type='command.execute', body__command_id=str(op.pk)).body)
        self.deliver_up()
        op.refresh_from_db()
        self.assertEqual(op.execution_state, 'awaiting_operator')
        self.edge.decide_approval(str(op.pk), True)
        self.deliver_up()
        op.refresh_from_db()
        self.assertEqual((op.state, op.execution_state), ('sent', 'sent_to_serial'))
        return op

    def deliver_up(self):
        with self.edge.store.transaction() as db:
            rows = [json.loads(row[0]) for row in db.execute("SELECT body FROM edge_outbox WHERE channel='events' ORDER BY rowid")]
            db.execute("DELETE FROM edge_outbox WHERE channel='events'")
        for message in rows:
            self.up(message)
        return rows

    def goods_command(self, kind='PICK', quantity=2):
        """Server goods command that the device has completed and the IPC operator must now confirm."""
        op = self.server_command(kind, item_id=self.item.pk, bin_id=self.bin.pk, quantity=quantity)
        if self.simulation:
            self.physical('OPEN')
        else:
            from ipc_core.app.serial.protocol.message import SerialMessage
            self.edge.record_serial(SerialMessage(msg_type='event', payload={'rack_id': 1, 'hardware_command': 'OPEN',
                'command_id': str(op.pk), 'hardware_result': 'SUCCESS'}))
        return op

    def stock(self):
        return Stock.objects.get(item=self.item).quantity

    def rejected(self, message):
        """What the MQTT worker answers when receive() refuses a message."""
        with self.assertRaises(ValueError) as refused:
            self.up(message)
        self.down(queue(self.device, 'ack', 'ack.rejected', {'reason': str(refused.exception)},
                        correlation_id=message['message_id']))
        row, = self.edge.pending_approvals()
        self.assertEqual(row['confirmation']['state'], 'rejected')
        return row['confirmation']['error']

    def outbox_confirmations(self):
        with self.edge.store.transaction() as db:
            return [json.loads(r[0]) for r in db.execute(
                "SELECT body FROM edge_outbox WHERE json_extract(body,'$.message_type')='events.operation_confirm'")]

    def test_goods_success_is_confirmed_at_the_ipc_and_applied_once(self):
        op = self.goods_command()
        self.deliver_up()
        self.assertEqual(self.stock(), 10)
        self.assertTrue(self.edge.pending_approvals()[0]['awaiting_confirmation'])
        for _ in range(2):
            self.assertEqual(self.edge.confirm_goods(self.user.pk, str(op.pk), True, 'Counted'), 'sending')
        with self.assertRaisesMessage(ValueError, 'Another outcome'):
            self.edge.confirm_goods(self.user.pk, str(op.pk), False, 'Changed my mind')
        message, = self.outbox_confirmations()
        self.assertEqual(self.qty(), 10)
        self.up(message)
        self.up(message)
        self.up({**message, 'message_id': str(uuid4())})
        op.refresh_from_db()
        self.assertEqual((op.state, op.confirmed_by, op.confirmation_note), ('confirmed', self.user, 'Counted'))
        self.assertEqual((self.stock(), Ledger.objects.count()), (8, 1))
        final = Outbox.objects.get(body__message_type='command.finalize')
        self.down(final.body)
        # The rack is still open: the operator now chooses to keep it open or close the cabinet.
        row, = self.edge.pending_approvals()
        self.assertTrue(row['awaiting_decision'])
        self.edge.finish_command(str(op.pk), 'CLOSE')
        if self.simulation:
            self.physical('CLOSE')
            self.assertEqual(self.simulation.gap_controller.system_state, 'IDLE')
        self.assertEqual(self.edge.pending_approvals(), [])
        with self.edge.store.transaction() as db:
            ack = next(json.loads(r[0]) for r in db.execute("SELECT body FROM edge_outbox WHERE channel='ack'")
                       if json.loads(r[0])['message_type'] == 'ack.command')
        self.up(ack)
        final.refresh_from_db()
        self.assertTrue(final.acknowledged)
        self.deliver_snapshot()
        self.assertEqual(self.qty(), 8)

    def test_goods_failure_at_the_ipc_leaves_stock_unchanged(self):
        op = self.goods_command('PUT', 5)
        self.edge.confirm_goods(self.user.pk, str(op.pk), False, 'Damaged goods')
        self.deliver_up()
        op.refresh_from_db()
        self.assertEqual((op.state, self.stock(), Ledger.objects.count()), ('failed', 10, 0))

    def test_goods_confirmation_made_offline_waits_for_the_execution_result(self):
        op = self.goods_command()
        with self.edge.store.transaction() as db:
            results = [json.loads(r[0]) for r in db.execute(
                "SELECT body FROM edge_outbox WHERE json_extract(body,'$.message_type')='events.command_result'")]
        # The result left the IPC but its answer was lost with the connection.
        for result in results:
            self.edge.store.sent(result['message_id'])
        self.edge.confirm_goods(self.user.pk, str(op.pk), True, 'Counted')
        kinds = lambda: [json.loads(r['body'])['message_type'] for r in self.edge.store.pending()]
        self.assertNotIn('events.operation_confirm', kinds())
        for result in results:
            self.up(result)
            self.edge.store.delivered(result['message_id'])
        self.assertIn('events.operation_confirm', kinds())
        self.deliver_up()
        self.assertEqual(self.stock(), 8)

    def test_server_refuses_goods_confirmation_without_authority(self):
        op = self.goods_command()
        self.deliver_up()
        self.edge.confirm_goods(self.user.pk, str(op.pk), True, 'Counted')
        message, = self.outbox_confirmations()
        other = get_user_model().objects.create_user('other', password='other-password')
        for change in ({'user_id': other.pk}, {'grant': message['payload']['grant'] + 'x'}, {'operation_id': str(uuid4())}):
            with self.assertRaises(ValueError):
                self.up({**message, 'payload': {**message['payload'], **change}})
        get_user_model().objects.filter(pk=self.user.pk).update(is_active=False)
        self.assertIn('no longer active', self.rejected(message))
        get_user_model().objects.filter(pk=self.user.pk).update(is_active=True, is_superuser=False)
        self.edge.confirm_goods(self.user.pk, str(op.pk), True, 'Counted')
        self.assertIn('no longer has permission', self.rejected(self.outbox_confirmations()[0]))
        self.assertEqual(self.stock(), 10)
        # The operator can confirm again once the cause is fixed.
        get_user_model().objects.filter(pk=self.user.pk).update(is_superuser=True)
        self.edge.confirm_goods(self.user.pk, str(op.pk), True, 'Counted')
        self.deliver_up()
        self.assertEqual(self.stock(), 8)

    def test_goods_confirmation_before_completion_is_refused(self):
        op = self.server_command('PICK', item_id=self.item.pk, bin_id=self.bin.pk, quantity=2)
        with self.assertRaisesMessage(ValueError, 'not awaiting'):
            self.edge.confirm_goods(self.user.pk, str(op.pk), True, 'Counted')

    def begin(self, kind='PICK', quantity=2, key='request-1'):
        return self.edge.transactions.start(self.user.pk, dict(kind=kind, quantity=quantity,
            request_key=key, item_id=self.item.pk, bin_id=self.bin.pk, rack_id=self.rack.pk))

    def physical(self, phase):
        if self.simulation:
            for _ in range(50):
                self.simulation.step_operations(0)
                self.simulation.step_operations(4)
                self.deliver_mechanics()
                if not self.simulation.gap_controller.current_command and not self.simulation.gap_controller.pending_commands:
                    return
            self.fail('Simulation fixture motion did not complete')
        self.hardware_result(phase, 'SUCCESS')

    def hardware_result(self, phase, result, **extra):
        with self.edge.store.transaction() as db:
            row = self.edge.transactions.repo.active(db)
        if row:
            self.edge.transactions.observe_hardware({'rack_id': 1, 'hardware_command': phase, 'hardware_result': result,
                                                     'command_id': row['motion_command_id'], **extra})

    def complete(self, kind='PICK', quantity=2, key='request-1'):
        tx = self.begin(kind, quantity, key)
        self.physical('OPEN')
        self.edge.transactions.confirm(self.user.pk, tx['transaction_id'], True, 'Count verified')
        self.physical('CLOSE')
        return self.edge.transactions.get(tx['transaction_id'])

    def replay_one(self, lose_ack=False):
        with self.edge.store.transaction() as db:
            db.execute('UPDATE local_transactions SET last_attempt=0')
        message = self.edge.sync.next_message()
        self.assertEqual(message['message_type'], 'events.transaction')
        self.up(message)
        ack = Outbox.objects.get(body__message_type='ack.transaction', body__correlation_id=message['message_id']).body
        if not lose_ack:
            self.down(ack)
        return message, ack

    def test_online_commit_then_ack_and_reconcile(self):
        self.edge.connected = True
        self.complete()
        self.assertEqual(self.qty(), 8)
        self.assertEqual(Stock.objects.get(item=self.item).quantity, 10)
        self.replay_one()
        self.deliver_snapshot()
        self.assertEqual(self.qty(), 8)
        self.assertEqual(Stock.objects.get(item=self.item).quantity, 8)
        self.assertEqual(self.edge.sync.repo.state()['pending_transactions'], 0)

    def test_keep_open_commits_and_reuses_open_rack_without_another_open_command(self):
        first = self.begin(key='keep-open')
        self.physical('OPEN')
        completed = self.edge.transactions.confirm(self.user.pk, first['transaction_id'], True, 'Count verified', keep_open=True)
        self.assertEqual(completed['operation_status'], 'COMPLETED')
        self.assertTrue(json.loads(completed['evidence'])['kept_open'])
        self.assertEqual(self.qty(), 8)
        self.assertEqual([command['action'] for command in self.writes], ['OPEN'])

        second = self.begin('PUT', 1, 'same-rack-reuse')
        if self.simulation:
            self.assertEqual(second['operation_status'], 'AWAITING_CONFIRMATION')
            self.assertEqual(second['phase'], 'OPEN_REUSED')
            self.assertEqual([command['action'] for command in self.writes], ['OPEN'])
        else:
            # The IPC never assumes an ESP32 rack is still open: it waits for a new OPEN result.
            self.assertEqual((second['operation_status'], second['phase']), ('EXECUTING', 'OPEN'))
            self.physical('OPEN')
        self.edge.transactions.confirm(self.user.pk, second['transaction_id'], True, 'Placed in same rack')
        self.assertEqual(self.writes[-1]['action'], 'HOME' if self.simulation else 'CLOSE')
        self.physical('CLOSE')
        self.assertEqual(self.qty(), 9)

        first_message, _ = self.replay_one()
        self.assertTrue(json.loads(first_message['payload']['evidence'])['kept_open'])
        self.replay_one()
        self.assertEqual(Stock.objects.get(item=self.item).quantity, 9)

    def test_offline_login_operations_and_ordered_reconnect(self):
        self.edge.sync.disconnected()
        self.assertEqual(self.edge.auth.login('offline-operator','offline-password')['id'], self.user.pk)
        self.complete('PUT', 3, 'put')
        self.complete('PICK', 4, 'pick')
        self.assertEqual(self.qty(), 9)
        self.handshake()
        first, _ = self.replay_one()
        self.assertEqual(first['payload']['operation_type'], 'PUT')
        second, _ = self.replay_one()
        self.assertEqual(second['payload']['operation_type'], 'PICK')
        self.deliver_snapshot()
        self.assertEqual(self.qty(), Stock.objects.get(item=self.item).quantity)
        self.assertEqual(Ledger.objects.count(), 2)

    def test_duplicate_and_lost_ack_apply_once_after_server_restart(self):
        tx = self.complete()
        message, ack = self.replay_one(lose_ack=True)
        self.up(message)
        self.assertEqual(Stock.objects.get(item=self.item).quantity, 8)
        self.assertEqual(PhysicalTransaction.objects.count(), 1)
        self.assertEqual(Ledger.objects.count(), 1)
        self.handshake()  # no worker-memory dependency
        self.replay_one()
        self.assertEqual(self.edge.transactions.get(tx['transaction_id'])['sync_status'], 'SYNCED')

    def test_ipc_restart_preserves_pending_transaction_and_local_auth(self):
        tx = self.complete()
        self.edge.stop()
        self.edge = Runtime(self.cfg, self.serial)
        self.assertEqual(self.qty(), 8)
        self.assertEqual(self.edge.auth.login('offline-operator','offline-password')['id'], self.user.pk)
        self.assertEqual(self.edge.transactions.get(tx['transaction_id'])['sync_status'], 'PENDING')
        self.handshake()
        self.replay_one()
        self.deliver_snapshot()
        self.assertEqual(self.qty(), 8)

    def test_master_cannot_overwrite_unacknowledged_physical_stock(self):
        self.complete()
        self.deliver_snapshot()
        self.assertEqual(self.qty(), 8)
        self.assertEqual(self.edge.sync.repo.state()['pending_transactions'], 1)
        self.replay_one()
        self.deliver_snapshot()
        self.assertEqual(self.qty(), 8)
        self.assertTrue(self.edge.sync.repo.state()['last_successful_sync'])

    def test_hardware_failure_and_cancel_do_not_change_inventory(self):
        tx = self.begin()
        if self.simulation:
            self.simulation.set_errors(1, [1])
            self.deliver_mechanics()
        else:
            self.edge.transactions.observe({'rack_id':1,'is_obstructed':True})
        self.assertEqual(self.qty(), 10)
        self.assertEqual(self.edge.transactions.get(tx['transaction_id'])['operation_status'], 'UNCERTAIN' if self.simulation else 'FAILED')
        if self.simulation:
            self.simulation.set_errors(1, [])
            self.deliver_mechanics()
            fault = self.edge.recovery.states()[0]['fault_context']
            self.edge.recovery.recover(1, 'HOME', fault['fault_id'], True)
            self.physical('CLOSE')
        tx = self.begin(key='cancelled')
        self.edge.transactions.confirm(self.user.pk, tx['transaction_id'], False, 'Cancelled before taking goods')
        self.physical('CLOSE')
        self.assertEqual(self.qty(), 10)

    def test_server_recovers_simulation_fault_through_edge(self):
        if not self.simulation:
            self.skipTest('Simulation recovery only')
        from .services import request_recovery
        self.begin()
        self.simulation.set_errors(1, [1])
        self.deliver_mechanics()
        fault = self.edge.simulation_faults()[0]
        self.assertEqual((fault['system_state'], fault['sensor_faults'], fault['allowed_actions']), ('ERROR', {'1': [1]}, []))
        self.simulation.set_errors(1, [])
        self.deliver_mechanics()
        fault = self.edge.simulation_faults()[0]
        self.assertTrue(fault['cleared'])
        self.assertIn('HOME', fault['allowed_actions'])
        self.up(envelope(self.device.pk, self.device_kind, 'status.heartbeat',
                         {'serial_connected': True, 'simulation_groups': [1], 'simulation_faults': self.edge.simulation_faults()}))
        self.device.refresh_from_db()
        self.assertEqual(self.device.simulation_faults[0]['fault_id'], fault['fault_id'])
        with self.assertRaisesMessage(ValueError, 'Confirm inspected sensors'):
            request_recovery(self.user, self.rack, {'action': 'HOME', 'fault_id': fault['fault_id']})
        with self.assertRaisesMessage(ValueError, 'Fault context changed'):
            request_recovery(self.user, self.rack, {'action': 'HOME', 'fault_id': 'stale', 'confirmed': True})
        request_recovery(self.user, self.rack, {'action': 'HOME', 'fault_id': fault['fault_id'], 'confirmed': True})
        message = Outbox.objects.get(device=self.device, body__message_type='command.recovery').body
        self.down(message)
        self.down(message)  # QoS 1 redelivery is ignored
        self.assertTrue(self.edge.recovery_results[1]['ok'])
        self.physical('CLOSE')
        remaining = self.edge.simulation_faults()
        self.assertEqual([f['system_state'] for f in remaining], ['IDLE'])
        self.assertEqual(remaining[0]['last_recovery']['action'], 'HOME')

    def test_idle_endpoint_and_user_click_cannot_commit_stock(self):
        tx = self.begin()
        self.edge.transactions.observe({'rack_id':1,'state':-1,'is_endpoint':1,'displacement':20})
        with self.assertRaises(ValueError):
            self.edge.transactions.confirm(self.user.pk, tx['transaction_id'], True, 'Clicked')
        self.assertEqual(self.qty(), 10)
        self.physical('OPEN')
        self.edge.transactions.confirm(self.user.pk, tx['transaction_id'], True, 'Counted')
        # Confirmation commits locally; CLOSE finishes the journal. Server still
        # waits for authenticated replay, so do not change the production workflow.
        self.assertEqual(self.qty(), 8)
        self.assertEqual(Stock.objects.get(item=self.item).quantity, 10)
        self.physical('CLOSE')
        self.physical('CLOSE')
        self.assertEqual(self.qty(), 8)

    def test_conflict_retains_evidence_and_retry_after_baseline_reconcile(self):
        tx = self.complete()
        Stock.objects.filter(item=self.item).update(quantity=0)
        _, ack = self.replay_one()
        self.assertEqual(ack['payload']['status'], 'CONFLICT')
        self.assertEqual(self.edge.transactions.get(tx['transaction_id'])['sync_status'], 'FAILED')
        self.deliver_snapshot()
        self.assertEqual(self.qty(), 8)
        Stock.objects.filter(item=self.item).update(quantity=10)
        self.replay_one()
        self.deliver_snapshot()
        self.assertEqual(self.qty(), 8)
        self.assertEqual(PhysicalTransaction.objects.get().status, 'APPLIED')

    def test_tampered_ack_and_duplicate_id_payload_are_rejected(self):
        tx = self.complete()
        message, ack = self.replay_one(lose_ack=True)
        ack['payload']['digest'] = 'wrong'
        with self.assertRaises(ValueError):
            self.down(ack)
        message['payload']['quantity'] = 3
        with self.assertRaises(ValueError):
            self.up(message)
        self.assertNotEqual(self.edge.transactions.get(tx['transaction_id'])['sync_status'], 'SYNCED')

    def test_uncertain_restart_never_reexecutes_hardware(self):
        tx = self.begin()
        writes = len(self.writes)
        self.edge.stop()
        self.edge = Runtime(self.cfg, self.serial)
        self.assertEqual(self.edge.transactions.get(tx['transaction_id'])['operation_status'], 'UNCERTAIN')
        with self.assertRaises(ValueError):
            self.edge.transactions.confirm(self.user.pk, tx['transaction_id'], True, 'No evidence')
        self.assertEqual(len(self.writes), writes)
        self.assertEqual(self.qty(), 10)

    def test_ipc_and_ipcsim_share_the_same_business_result(self):
        # Inherited by the IPC fixture too; use actual adapter/mechanical evidence.
        for key in ('first-put', 'second-put'):
            self.complete('PUT', 1, key)
        self.assertEqual(self.qty(), 12)

    def test_passwords_and_grants_are_not_in_public_snapshot(self):
        data = json.dumps(self.edge.store.public_records())
        self.assertNotIn('password_hash', data)
        self.assertNotIn('grant', data)

    def test_auth_revocation_applies_on_next_master_sync(self):
        self.user.is_active = False
        self.user.save()
        self.handshake()
        self.deliver_snapshot()
        with self.assertRaises(ValueError):
            self.edge.auth.login('offline-operator','offline-password')

    def test_revision_equal_reconnect_does_not_resend_entire_snapshot(self):
        before = Outbox.objects.filter(body__message_type='sync.full').count()
        self.up(self.edge.sync.next_message())
        self.assertEqual(Outbox.objects.filter(body__message_type='sync.full').count(), before)
        self.assertTrue(Outbox.objects.filter(body__message_type='status.reconciled').exists())


class OfflineHardwareWorkflowTests(OfflineWorkflowTests):
    device_kind = 'IPC'

    def test_failed_or_unknown_close_still_updates_server_stock(self):
        for number, result in enumerate(('FAILED', 'UNKNOWN'), 1):
            tx = self.begin(key=result)
            self.physical('OPEN')
            self.edge.transactions.confirm(self.user.pk, tx['transaction_id'], True, 'Counted')
            self.hardware_result('CLOSE', result, hardware_error='CLOSE_TIMEOUT')
            message, ack = self.replay_one()
            self.assertEqual(ack['payload']['status'], 'APPLIED', ack['payload'])
            self.up(message)
            self.deliver_snapshot()
            self.assertEqual(self.qty(), 10 - 2 * number)
            self.assertEqual(Stock.objects.get(item=self.item).quantity, 10 - 2 * number)

    def test_open_without_kept_open_or_close_result_is_rejected(self):
        tx = self.complete()
        with self.edge.store.transaction() as db:
            db.execute('UPDATE local_transactions SET evidence=?', (json.dumps(
                {'hardware_command': 'OPEN', 'hardware_result': 'SUCCESS', 'command_id': f"{tx['transaction_id']}-OPEN"}),))
        _, ack = self.replay_one()
        self.assertEqual(ack['payload']['status'], 'CONFLICT')

    def frame(self, op, **payload):
        from ipc_core.app.serial.protocol.message import SerialMessage
        self.edge.record_serial(SerialMessage(msg_type='event', payload={'rack_id': 1, **payload}))
        self.deliver_up()
        op.refresh_from_db()
        return op.state, op.execution_state

    def test_server_command_follows_the_esp32_result(self):
        for kind, moving, state, position in (('OPEN', 'OPENING', 1, 20), ('CLOSE', 'CLOSING', 2, 0)):
            op = self.server_command(kind)
            command = dict(hardware_command=kind, command_id=str(op.pk))
            # Another rack of the group moves first; the result still belongs to the commanded rack.
            self.assertEqual(self.frame(op, **{**command, 'rack_id': 2}, hardware_state=moving, state=state), ('sent', 'moving'))
            # The end position alone is not a result.
            self.assertEqual(self.frame(op, state=-1, is_endpoint=1, displacement=position), ('sent', 'moving'))
            self.assertEqual(self.frame(op, **command, hardware_result='SUCCESS'), ('confirmed', 'completed'))

    def test_esp32_failure_after_the_end_position_is_a_fault(self):
        op = self.server_command('OPEN')
        command = dict(hardware_command='OPEN', command_id=str(op.pk))
        self.frame(op, **command, hardware_state='OPENING', state=1)
        self.frame(op, state=-1, is_endpoint=1, displacement=20)
        self.assertEqual(self.frame(op, **command, hardware_result='FAILED', hardware_error='OPEN_TIMEOUT'), ('sent', 'fault'))
        self.assertEqual(self.frame(op, state=-1, is_endpoint=1, displacement=20), ('sent', 'fault'))

    def test_esp32_result_for_another_rack_or_action_is_rejected(self):
        op = self.server_command('OPEN')
        good = dict(state='sent', execution_state='completed', address=1, action='OPEN', cabinet_index=1)
        for wrong in ({'address': 2}, {'action': 'CLOSE'}, {'cabinet_index': 2}, {'execution_state': 'paused'}):
            with self.assertRaisesMessage(ValueError, 'Execution result does not match assigned command'):
                self.up(envelope(self.device.pk, 'IPC', 'events.command_result', {**good, **wrong}, command_id=str(op.pk)))
        op.refresh_from_db()
        self.assertEqual(op.execution_state, 'sent_to_serial')
