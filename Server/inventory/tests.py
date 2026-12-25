from datetime import timedelta
from django.test import TestCase, Client
from django.contrib.auth import get_user_model
from django.utils import timezone
from ipc_core.protocol import envelope, encode, topic
from .models import Device, Cabinet, Rack, Shelf, Bin, Item, Stock, Operation, Ledger, Outbox
from .services import assign, create_operation, confirm_operation, refresh
from .mqtt import receive


class InventoryTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("operator", "", "test-password")
        self.item = Item.objects.create(code="PART", name="Part", unit="piece")
        self.devices = []
        for idx, kind in enumerate(["IPC", "IPCSIM", "IPCSIM"]):
            d = Device.objects.create(device_id=f"device-{idx}", device_type=kind, name=kind, last_seen=timezone.now(), serial_connected=True)
            c = Cabinet.objects.create(code=f"cab-{idx}", name="Cabinet", domain=kind)
            r = Rack.objects.create(cabinet=c, address=1)
            s = Shelf.objects.create(rack=r, code="shelf")
            b = Bin.objects.create(shelf=s, code="bin")
            Stock.objects.create(item=self.item, bin=b, quantity=10)
            assign(c.pk, d.pk)
            d.refresh_from_db()
            d.acknowledged_revision = d.revision
            d.save()
            self.devices.append((d, c, r, b))

    def command(self, index=1):
        d, c, r, b = self.devices[index]
        return create_operation(self.user, dict(device_id=d.pk, rack_id=r.pk, item_id=self.item.pk,
            bin_id=b.pk, kind="PICK", quantity=3, request_key=f"request-{index}"))

    def result(self, op, state="sent"):
        d = op.device
        msg = envelope(d.pk, d.device_type, "events.command_result", {"state": state}, command_id=str(op.pk))
        receive(topic(d.pk, "up", "events"), encode(msg))
        return msg

    def test_inventory_confirmation_is_atomic_idempotent_and_domain_isolated(self):
        op = self.command()
        self.assertEqual(Stock.objects.get(bin=op.bin).quantity, 10)
        msg = self.result(op)
        receive(topic(op.device_id, "up", "events"), encode(msg))
        confirm_operation(self.user, op.pk, "Operator counted actual removal")
        confirm_operation(self.user, op.pk, "Duplicate confirmation")
        self.assertEqual(Stock.objects.get(bin=op.bin).quantity, 7)
        self.assertEqual(Stock.objects.get(bin=self.devices[0][3]).quantity, 10)
        self.assertEqual(Ledger.objects.count(), 1)

    def test_scoped_snapshots_and_assignment_domain(self):
        for d, c, r, b in self.devices:
            d.refresh_from_db()
            ids = [x["data"]["id"] for x in d.snapshot if x["kind"] == "rack"]
            self.assertEqual(ids, [r.pk])
        with self.assertRaises(ValueError):
            assign(self.devices[0][1].pk, self.devices[1][0].pk)

    def test_reassignment_revokes_old_read_model(self):
        d, c, r, b = self.devices[1]
        assign(c.pk, None)
        d.refresh_from_db()
        self.assertFalse(any(x["kind"] == "rack" for x in d.snapshot))

    def test_spoofed_type_and_cross_device_result(self):
        op = self.command()
        d = op.device
        msg = envelope(d.pk, "IPC", "events.command_result", {"state": "sent"}, command_id=str(op.pk))
        with self.assertRaises(ValueError):
            receive(topic(d.pk, "up", "events"), encode(msg))
        msg["device_type"] = d.device_type
        msg["device_id"] = "another-device"
        with self.assertRaises(ValueError):
            receive(topic(d.pk, "up", "events"), encode(msg))

    def test_offline_no_operation(self):
        d = self.devices[1][0]
        d.last_seen = timezone.now()-timedelta(minutes=5)
        d.save()
        with self.assertRaises(ValueError):
            self.command()

    def test_request_dedup_and_pending_assignment_block(self):
        first = self.command()
        self.assertEqual(self.command().pk, first.pk)
        with self.assertRaises(ValueError):
            assign(self.devices[1][1].pk, None)

    def test_ack_cannot_advance_arbitrary_revision(self):
        d = self.devices[1][0]
        out = Outbox.objects.filter(device=d, channel="sync").first()
        msg = envelope(d.pk, d.device_type, "ack.applied", {}, correlation_id=str(out.pk), dataset_id=d.pk, revision=999)
        with self.assertRaises(ValueError):
            receive(topic(d.pk, "up", "ack"), encode(msg))

    def test_rest_authentication_and_csrf(self):
        c = Client(enforce_csrf_checks=True)
        self.assertEqual(c.get("/api/devices").status_code, 401)
        self.assertEqual(c.post("/api/session", {}, content_type="application/json").status_code, 403)
        c.force_login(self.user)
        self.assertEqual(c.get("/api/devices").status_code, 200)
        self.assertEqual(c.post("/api/operations", {}, content_type="application/json").status_code, 403)

    def test_device_registration_does_not_issue_device_secret(self):
        self.client.force_login(self.user)
        response = self.client.post(
            "/api/devices",
            '{"device_id":"registered-sim","device_type":"IPCSIM","name":"Simulation"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json(), {"device_id": "registered-sim"})

    def expire(self, op):
        from .services import expire_operations
        Outbox.objects.filter(body__command_id=str(op.pk)).update(attempts=1)
        Operation.objects.filter(pk=op.pk).update(expires_at=timezone.now()-timedelta(minutes=2))
        expire_operations()
        op.refresh_from_db()
        return op.state, op.execution_state

    def rack_command(self, index=1, kind='OPEN'):
        d, c, r, b = self.devices[index]
        return create_operation(self.user, dict(device_id=d.pk, rack_id=r.pk, kind=kind, request_key=f'{kind}-{index}'))

    def execution(self, op, execution):
        d = op.device
        receive(topic(d.pk, 'up', 'events'), encode(envelope(d.pk, d.device_type, 'events.command_result', dict(
            state='sent', execution_state=execution, address=op.rack.address, action=op.kind, cabinet_index=1), command_id=str(op.pk))))
        op.refresh_from_db()
        return op.state, op.execution_state

    def test_moving_command_timeout_is_uncertain_and_late_result_still_counts(self):
        from .models import AuditLog
        for index, result, final in ((1, 'completed', ('confirmed', 'completed')), (2, 'fault', ('sent', 'fault'))):
            op = self.rack_command(index)
            self.result(op)
            self.execution(op, 'moving')
            self.assertEqual(self.expire(op), ('uncertain', 'timeout'))
            self.assertFalse(Outbox.objects.filter(body__message_type='command.finalize', body__command_id=str(op.pk)).exists())
            # Later sweeps neither fail it nor log it again, and the device takes no new command.
            self.assertEqual(self.expire(op), ('uncertain', 'timeout'))
            self.assertEqual(AuditLog.objects.filter(action='operation.uncertain', object_id=str(op.pk)).count(), 1)
            with self.assertRaisesMessage(ValueError, 'Resolve pending operation'):
                self.rack_command(index, 'CLOSE')
            self.assertEqual(self.execution(op, result), final)

    def test_late_progress_restarts_the_response_window(self):
        from .services import expire_operations
        op = self.rack_command()
        self.result(op)
        self.expire(op)
        self.assertEqual(self.execution(op, 'moving'), ('sent', 'moving'))
        expire_operations()
        op.refresh_from_db()
        self.assertEqual((op.state, op.execution_state), ('sent', 'moving'))

    def test_unanswered_command_is_released_by_the_late_edge_answer(self):
        from .services import expire_operations
        # Never executed: the edge received it after its deadline.
        op = self.command()
        self.assertEqual(self.expire(op), ('uncertain', 'timeout'))
        execute = Outbox.objects.filter(body__message_type='command.execute', body__command_id=str(op.pk), acknowledged=False)
        self.assertTrue(execute.exists())
        self.result(op, 'expired')
        self.assertFalse(execute.exists())
        expire_operations()
        op.refresh_from_db()
        self.assertEqual(op.state, 'failed')
        # Held for the local operator: back to waiting for the approval.
        d, c, r, b = self.devices[2]
        held = self.command(2)
        self.expire(held)
        self.result(held, 'awaiting_approval')
        held.refresh_from_db()
        self.assertEqual((held.state, held.execution_state), ('queued', 'awaiting_operator'))
        # A stale copy never pulls back a command that was already released to the rack.
        self.result(held)
        self.expire(held)
        self.result(held, 'awaiting_approval')
        held.refresh_from_db()
        self.assertEqual((held.state, held.execution_state), ('uncertain', 'timeout'))
        self.assertEqual(Stock.objects.get(bin=b).quantity, 10)

    def test_uncertain_command_is_resolved_by_an_authorized_person(self):
        op = self.command()
        self.assertEqual(self.expire(op), ('uncertain', 'timeout'))
        self.assertEqual(Stock.objects.get(bin=op.bin).quantity, 10)
        confirm_operation(self.user, op.pk, 'Inspected: the rack never opened', success=False)
        self.assertEqual(Stock.objects.get(bin=op.bin).quantity, 10)
        finalize = Outbox.objects.get(body__message_type='command.finalize', body__command_id=str(op.pk))
        self.assertEqual(finalize.body['payload']['state'], 'failed')
        # The device is released for the next command.
        d, c, r, b = self.devices[1]
        retry = create_operation(self.user, dict(device_id=d.pk, rack_id=r.pk, item_id=self.item.pk,
            bin_id=b.pk, kind="PICK", quantity=3, request_key="request-after-timeout"))
        self.assertNotEqual(retry.pk, op.pk)

    def test_never_published_command_fails_as_not_sent(self):
        from .services import expire_operations
        op = self.command()
        Operation.objects.filter(pk=op.pk).update(expires_at=timezone.now()-timedelta(minutes=2))
        expire_operations()
        op.refresh_from_db()
        self.assertEqual((op.state, op.execution_state), ('failed', 'not_sent'))
        self.assertFalse(Outbox.objects.filter(body__message_type='command.execute', body__command_id=str(op.pk),
                                               acknowledged=False).exists())
        self.assertEqual(Stock.objects.get(bin=op.bin).quantity, 10)

    def test_timeout_keeps_completed_or_faulted_command_for_operator(self):
        from .services import expire_operations
        op = self.command()
        for execution in ('completed', 'fault'):
            Operation.objects.filter(pk=op.pk).update(state='sent', execution_state=execution,
                                                      expires_at=timezone.now()-timedelta(minutes=2))
            expire_operations()
            op.refresh_from_db()
            self.assertEqual((op.state, op.execution_state), ('sent', execution))

    def test_initial_endpoint_is_not_execution_confirmation(self):
        op = self.command()
        device = op.device
        def telemetry(payload):
            message = envelope(device.pk, device.device_type, 'events.serial', dict(rack_id=op.rack.address, **payload))
            receive(topic(device.pk, 'up', 'events'), encode(message))
            op.refresh_from_db()
        telemetry(dict(state=-1, is_endpoint=1, displacement=64))
        self.assertEqual(op.execution_state, 'awaiting_device')
        telemetry(dict(state=1, is_endpoint=0, displacement=20))
        self.assertEqual(op.execution_state, 'moving')
        telemetry(dict(state=-1, is_endpoint=1, displacement=64))
        self.assertEqual(op.execution_state, 'completed')
        # Positions queued while offline arrive after the result and must not reopen the command.
        telemetry(dict(state=1, is_endpoint=0, displacement=20))
        self.assertEqual(op.execution_state, 'completed')
        self.assertEqual(Stock.objects.get(bin=op.bin).quantity, 10)

    def test_simulation_rejection_faults_command_and_clears_once_cabinet_is_home(self):
        from .models import RackStatus
        d, c, r, b = self.devices[1]
        op = create_operation(self.user, dict(device_id=d.pk, rack_id=r.pk, kind='CLOSE', request_key='close-1'))
        self.result(op)
        def telemetry(payload):
            message = envelope(d.pk, d.device_type, 'events.serial', dict(rack_id=r.address, **payload))
            receive(topic(d.pk, 'up', 'events'), encode(message))
        telemetry(dict(state=-2, is_endpoint=1, displacement=0, movement_speed=0))
        op.refresh_from_db()
        self.assertEqual(op.execution_state, 'fault')
        # The unresolved command keeps the rejection visible.
        self.assertEqual(RackStatus.objects.get(rack=r).values['state'], -2)
        confirm_operation(self.user, op.pk, 'Duplicate command', success=False)
        self.assertEqual(RackStatus.objects.get(rack=r).values['state'], -1)
        # A rack stopped mid-travel is not home, so the rejection stays.
        telemetry(dict(state=-2, is_endpoint=0, displacement=20, movement_speed=0))
        self.assertEqual(RackStatus.objects.get(rack=r).values['state'], -2)
        telemetry(dict(state=-2, is_endpoint=1, displacement=0, movement_speed=0))
        self.assertEqual(RackStatus.objects.get(rack=r).values['state'], -1)

    def test_completed_rack_command_resolves_itself_but_goods_wait_for_operator(self):
        from .services import expire_operations
        d, c, r, b = self.devices[1]
        close = create_operation(self.user, dict(device_id=d.pk, rack_id=r.pk, kind='CLOSE', request_key='close-done'))
        self.result(close)
        def telemetry(payload):
            receive(topic(d.pk, 'up', 'events'), encode(envelope(d.pk, d.device_type, 'events.serial', dict(rack_id=r.address, **payload))))
        telemetry(dict(state=2, is_endpoint=0, displacement=30))
        telemetry(dict(state=-1, is_endpoint=1, displacement=0))
        close.refresh_from_db()
        self.assertEqual((close.state, close.execution_state), ('confirmed', 'completed'))
        self.assertTrue(Outbox.objects.filter(device=d, body__message_type='command.finalize', body__command_id=str(close.pk)).exists())
        # The next command is accepted at once.
        pick = self.command()
        self.result(pick)
        Operation.objects.filter(pk=pick.pk).update(execution_state='completed')
        expire_operations()
        pick.refresh_from_db()
        self.assertEqual(pick.state, 'sent')
        # A rack command left completed before this rule is resolved by the sweep.
        confirm_operation(self.user, pick.pk, 'Counted', success=True)
        d.refresh_from_db()
        Device.objects.filter(pk=d.pk).update(acknowledged_revision=d.revision)
        stale = create_operation(self.user, dict(device_id=d.pk, rack_id=r.pk, kind='OPEN', request_key='open-stale'))
        Operation.objects.filter(pk=stale.pk).update(state='sent', execution_state='completed')
        expire_operations()
        self.assertEqual(Operation.objects.get(pk=stale.pk).state, 'confirmed')

    def test_read_only_operator_cannot_request_operation(self):
        user = get_user_model().objects.create_user('viewer', password='test')
        self.client.force_login(user)
        self.assertEqual(self.client.post('/api/operations', {}, content_type='application/json').status_code, 403)

    def test_heartbeat_reports_live_simulation_groups_and_blocks_others(self):
        d, c, r, b = self.devices[1]
        msg = envelope(d.pk, d.device_type, 'status.heartbeat', {'serial_connected': True, 'simulation_groups': [2]})
        receive(topic(d.pk, 'up', 'status'), encode(msg))
        d.refresh_from_db()
        self.assertEqual(d.simulation_groups, [2])
        with self.assertRaisesMessage(ValueError, 'Simulation for this cabinet group is not connected'):
            self.command()
        Device.objects.filter(pk=d.pk).update(simulation_groups=[1])
        self.assertEqual(self.command().state, 'queued')

    def test_ipc_rejection_before_serial_fails_command_immediately(self):
        op = self.command()
        d = op.device
        msg = envelope(d.pk, d.device_type, 'events.command_result',
                       {'state': 'expired', 'not_executed': True, 'error': 'Reconcile a fresh Simulation snapshot before sending commands'},
                       command_id=str(op.pk))
        receive(topic(d.pk, 'up', 'events'), encode(msg))
        op.refresh_from_db()
        self.assertEqual((op.state, op.execution_state), ('failed', 'rejected'))
        self.assertEqual(Stock.objects.get(bin=op.bin).quantity, 10)
        self.assertEqual(create_operation(self.user, dict(device_id=d.pk, rack_id=op.rack_id, item_id=self.item.pk,
            bin_id=op.bin_id, kind='PICK', quantity=1, request_key='retry')).state, 'queued')

    def test_ipc_operator_approval_window_for_goods_commands(self):
        from .services import command_payload, expire_operations
        op = self.command()
        details = command_payload(op)['details']
        self.assertEqual((details['item_code'], details['quantity'], details['rack_index']), (self.item.code, 3, op.rack.rack_index))
        self.result(op, 'awaiting_approval')
        op.refresh_from_db()
        self.assertEqual((op.state, op.execution_state), ('queued', 'awaiting_operator'))
        # No deadline while the IPC operator decides.
        Operation.objects.filter(pk=op.pk).update(expires_at=timezone.now() - timedelta(minutes=10))
        expire_operations()
        op.refresh_from_db()
        self.assertEqual((op.state, op.execution_state), ('queued', 'awaiting_operator'))
        # Releasing the command starts the normal response window.
        self.result(op, 'sent')
        op.refresh_from_db()
        self.assertEqual((op.state, op.execution_state), ('sent', 'sent_to_serial'))
        self.assertGreater(op.expires_at, timezone.now() + timedelta(seconds=20))
        self.assertEqual(Stock.objects.get(bin=op.bin).quantity, 10)

    def test_confirmed_transactions_sync_to_assigned_device_only(self):
        op = self.command()
        self.result(op)
        confirm_operation(self.user, op.pk, 'Counted')
        d = op.device
        d.refresh_from_db()
        rows = [r['data'] for r in d.snapshot if r['kind'] == 'transaction']
        self.assertEqual([(r['transaction_type'], r['quantity'], r['reference_no'], r['bin_id']) for r in rows],
                         [('PICK', 3, str(op.pk), op.bin_id)])
        other = self.devices[2][0]
        other.refresh_from_db()
        self.assertFalse(any(r['kind'] == 'transaction' for r in other.snapshot))
