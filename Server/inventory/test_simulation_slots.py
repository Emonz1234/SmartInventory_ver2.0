import io
from datetime import timedelta
from django.contrib.auth.models import User, Group
from django.core.management import call_command
from django.db.models import F
from django.test import SimpleTestCase, TestCase
from django.utils import timezone
from ipc_core.protocol import envelope, encode, topic
from .models import Device, Cabinet, Rack, Operation, Outbox, SystemSetting, AuditLog
from .mqtt import receive
from .permissions import initialize_roles
from .services import create_operation, records_for, request_recovery
from .simulation_slots import SIMULATION_OWNERS, slot_device

PASSWORD = 'Admin-pass-4821!'
RANGES = {'IPCSIM01': range(1, 12), 'IPCSIM02': range(12, 23)}


def addresses_of(indices):
    return list(range((indices.start - 1) * 6 + 1, (indices.stop - 1) * 6 + 1))


class SimulationOwnerMappingTests(SimpleTestCase):
    def test_two_contiguous_ranges_cover_every_group_once(self):
        self.assertEqual(dict(SIMULATION_OWNERS), RANGES)
        self.assertEqual(sorted(n for _, indices in SIMULATION_OWNERS for n in indices), list(range(1, 23)))

    def test_owner_bounds(self):
        for n, owner in ((1, 'IPCSIM01'), (11, 'IPCSIM01'), (12, 'IPCSIM02'), (22, 'IPCSIM02')):
            self.assertEqual(slot_device(n), owner, n)
        for n in (0, 23, -1):
            with self.assertRaises(ValueError):
                slot_device(n)
        # Group from global address stays (address-1)//6+1: 66 is the last IPCSIM01 rack, 67 the first IPCSIM02 rack.
        self.assertEqual(slot_device((66 - 1) // 6 + 1), 'IPCSIM01')
        self.assertEqual(slot_device((67 - 1) // 6 + 1), 'IPCSIM02')
        self.assertEqual(addresses_of(RANGES['IPCSIM01']), list(range(1, 67)))
        self.assertEqual(addresses_of(RANGES['IPCSIM02']), list(range(67, 133)))


class SimulationSlotTests(TestCase):
    def setUp(self):
        call_command('bootstrap_inventory', sim_only=True, stdout=io.StringIO())  # IPCSIM01: C01-C11, IPCSIM02: C12-C22
        initialize_roles()
        self.admin = User.objects.create_user('admin', password=PASSWORD)
        self.admin.groups.add(Group.objects.get(name='Admin'))
        self.client.force_login(self.admin)

    def apply(self, value, password=PASSWORD):
        return self.client.patch('/api/settings', {'key': 'simulation_cabinet_count', 'value': value, 'password': password},
                                 content_type='application/json')

    def online(self, *ids):
        Device.objects.filter(pk__in=ids).update(last_seen=timezone.now())

    def visible_codes(self):
        rows = self.client.get('/api/cabinet-groups?source_type=SIMULATION').json()
        rows = rows.get('results', rows) if isinstance(rows, dict) else rows
        return sorted(r['code'] for r in rows if r['code'].startswith('SIM-'))

    def owned(self, identity):
        return sorted(Cabinet.objects.filter(device_id=identity).values_list('cabinet_index', flat=True))

    def assert_split(self):
        for identity, indices in RANGES.items():
            device = Device.objects.get(pk=identity)
            self.assertTrue(device.enabled)
            self.assertEqual(self.owned(identity), list(indices))
            self.assertEqual(sorted(Rack.objects.filter(cabinet__device=device).values_list('address', flat=True)),
                             addresses_of(indices))
            racks = sorted(int(r['data']['rack_code']) for r in records_for(device) if r['kind'] == 'rack')
            self.assertEqual(racks, addresses_of(indices))
            self.assertEqual(sorted(r['data']['cabinet_index'] for r in records_for(device) if r['kind'] == 'cabinet'), list(indices))

    def test_wrong_password_saves_nothing(self):
        response = self.apply(3, 'wrong')
        self.assertEqual(response.status_code, 400)
        self.assertIn('password', response.json()['error'])
        self.assertFalse(SystemSetting.objects.filter(pk='simulation_cabinet_count').exists())
        self.assertEqual(self.owned('IPCSIM01'), list(range(1, 12)))
        self.assertEqual(self.owned('IPCSIM02'), list(range(12, 23)))

    def test_non_admin_denied_and_range_validated(self):
        for value in (0, 23, '3', 2.5, None):
            self.assertEqual(self.apply(value).status_code, 400, value)
        operator = User.objects.create_user('operator', password=PASSWORD)
        operator.groups.add(Group.objects.get(name='Operator'))
        self.client.force_login(operator)
        self.assertEqual(self.apply(3).status_code, 403)
        self.assertFalse(SystemSetting.objects.filter(pk='simulation_cabinet_count').exists())

    def test_full_count_keeps_split_and_addresses(self):
        response = self.apply(22)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['moved'], [])
        self.assert_split()
        self.assertEqual(Rack.objects.filter(cabinet__domain='IPCSIM').count(), 132)
        self.assertTrue(AuditLog.objects.filter(resource='settings', object_id='simulation_cabinet_count').exists())
        self.assertNotIn(PASSWORD, str(AuditLog.objects.values_list('after', flat=True)))

    def test_legacy_single_ipcsim_topology_is_split_without_renumbering(self):
        Cabinet.objects.filter(domain='IPCSIM').update(device_id='IPCSIM01')  # pre-split database: IPCSIM01 owns C01-C22
        Device.objects.filter(pk='IPCSIM02').delete()
        before = dict(Rack.objects.filter(cabinet__domain='IPCSIM').values_list('pk', 'address'))
        indices = dict(Cabinet.objects.filter(domain='IPCSIM').values_list('code', 'cabinet_index'))
        Outbox.objects.all().delete()
        response = self.apply(22)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['created'], ['IPCSIM02'])
        self.assertEqual([m['cabinet'] for m in response.json()['moved']], [f'SIM-C{n:02d}' for n in range(12, 23)])
        self.assertTrue(all(m['from_device'] == 'IPCSIM01' and m['to_device'] == 'IPCSIM02' for m in response.json()['moved']))
        self.assert_split()
        self.assertEqual(dict(Rack.objects.filter(cabinet__domain='IPCSIM').values_list('pk', 'address')), before)
        self.assertEqual(dict(Cabinet.objects.filter(domain='IPCSIM').values_list('code', 'cabinet_index')), indices)
        self.assertEqual(set(Outbox.objects.filter(channel='sync', body__message_type='sync.full').values_list('device_id', flat=True)),
                         {'IPCSIM01', 'IPCSIM02'})

    def test_pending_operation_on_moving_cabinet_blocks_whole_split(self):
        Cabinet.objects.filter(domain='IPCSIM').update(device_id='IPCSIM01')
        rack = Rack.objects.get(cabinet__code='SIM-C15', rack_index=1)
        Operation.objects.create(device_id='IPCSIM01', rack=rack, kind='OPEN', requested_by=self.admin,
                                 expires_at=timezone.now() + timedelta(minutes=5), request_key='k1')
        response = self.apply(22)
        self.assertEqual(response.status_code, 400)
        self.assertIn('pending', response.json()['error'])
        self.assertEqual(self.owned('IPCSIM01'), list(range(1, 23)))
        self.assertFalse(SystemSetting.objects.filter(pk='simulation_cabinet_count').exists())

    def test_decrease_disables_and_keeps_data_then_restores(self):
        self.assertEqual(self.apply(22).status_code, 200)
        self.online('IPCSIM01', 'IPCSIM02')
        response = self.apply(5)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['disabled'], ['IPCSIM02'])
        self.assertFalse(Device.objects.get(pk='IPCSIM02').enabled)
        self.assertEqual(self.owned('IPCSIM01'), [1, 2, 3, 4, 5])  # running IPCSIM01 stops serving C06-C11
        self.assertEqual(self.owned('IPCSIM02'), list(range(12, 23)))  # disabled IPCSIM02 keeps its cabinets
        self.assertEqual(Cabinet.objects.filter(domain='IPCSIM', device=None).count(), 6)
        self.assertEqual(Rack.objects.filter(cabinet__domain='IPCSIM').count(), 132)
        self.assertEqual(self.visible_codes(), [f'SIM-C{n:02d}' for n in range(1, 6)])
        self.assertEqual(self.apply(22).status_code, 200)
        self.assert_split()

    def test_pending_operation_blocks_whole_change(self):
        self.assertEqual(self.apply(22).status_code, 200)
        rack = Rack.objects.get(cabinet__code='SIM-C14', rack_index=1)
        Operation.objects.create(device_id='IPCSIM02', rack=rack, kind='OPEN', requested_by=self.admin,
                                 expires_at=timezone.now() + timedelta(minutes=5), request_key='k1')
        response = self.apply(11)
        self.assertEqual(response.status_code, 400)
        self.assertIn('pending', response.json()['error'])
        self.assertTrue(Device.objects.get(pk='IPCSIM02').enabled)
        self.assertEqual(SystemSetting.objects.get(pk='simulation_cabinet_count').value, 22)

    def test_visibility_follows_owning_ipcsim_independently(self):
        self.assertEqual(len(self.visible_codes()), 22)  # not configured yet: unchanged behaviour
        self.assertEqual(self.apply(22).status_code, 200)
        self.assertEqual(self.visible_codes(), [])  # nobody connected yet
        self.online('IPCSIM02')
        self.assertEqual(self.visible_codes(), [f'SIM-C{n:02d}' for n in range(12, 23)])
        self.online('IPCSIM01')
        self.assertEqual(len(self.visible_codes()), 22)
        Device.objects.filter(pk='IPCSIM01').update(last_seen=timezone.now() - timedelta(minutes=5))
        self.assertEqual(self.visible_codes(), [f'SIM-C{n:02d}' for n in range(12, 23)])  # IPCSIM02 unaffected


class SimulationRoutingIsolationTests(TestCase):
    """Two IPCSIM instances online together: commands, recovery, telemetry and snapshots stay with the owner."""

    def setUp(self):
        call_command('bootstrap_inventory', sim_only=True, stdout=io.StringIO())
        initialize_roles()
        self.admin = User.objects.create_user('admin', password=PASSWORD)
        self.admin.groups.add(Group.objects.get(name='Admin'))
        for identity, indices in RANGES.items():
            self.heartbeat(identity, list(indices))
        Device.objects.filter(device_type='IPCSIM').update(acknowledged_revision=F('revision'))
        Outbox.objects.all().delete()

    def heartbeat(self, identity, groups, faults=None):
        message = envelope(identity, 'IPCSIM', 'status.heartbeat',
                           {'serial_connected': True, 'simulation_groups': groups, 'simulation_faults': faults or []})
        receive(topic(identity, 'up', 'status'), encode(message))

    def rack(self, cabinet, index=1):
        return Rack.objects.get(cabinet__code=f'SIM-C{cabinet:02d}', rack_index=index)

    def command(self, device_id, rack, key):
        return create_operation(self.admin, dict(device_id=device_id, rack_id=rack.pk, kind='OPEN', quantity=0, request_key=key))

    def outbox(self, identity, kind):
        return [o.body for o in Outbox.objects.filter(device_id=identity, body__message_type=kind)]

    def test_snapshots_contain_only_owned_cabinets_racks_and_stock_locations(self):
        for identity, indices in RANGES.items():
            records = records_for(Device.objects.get(pk=identity))
            cabinets = [r['data'] for r in records if r['kind'] == 'cabinet']
            self.assertEqual(sorted(c['cabinet_index'] for c in cabinets), list(indices))
            self.assertTrue(all(c['device_code'] == identity for c in cabinets))
            racks = [r['data'] for r in records if r['kind'] == 'rack']
            self.assertEqual(len(racks), 66)
            self.assertEqual(sorted(int(r['rack_code']) for r in racks), addresses_of(indices))
            self.assertEqual({r['cabinet_id'] for r in racks}, set(Cabinet.objects.filter(device_id=identity).values_list('pk', flat=True)))

    def test_commands_route_only_to_owner_and_do_not_block_other_instance(self):
        first = self.command('IPCSIM01', self.rack(5, 3), 'op-c05')
        second = self.command('IPCSIM02', self.rack(15, 2), 'op-c15')  # IPCSIM01 still has a pending command
        self.assertEqual((first.state, second.state), ('queued', 'queued'))
        self.assertEqual([m['payload']['address'] for m in self.outbox('IPCSIM01', 'command.execute')], [27])
        self.assertEqual([m['payload']['address'] for m in self.outbox('IPCSIM02', 'command.execute')], [86])
        with self.assertRaises(Rack.DoesNotExist):
            self.command('IPCSIM01', self.rack(12), 'op-cross-1')  # C12 belongs to IPCSIM02
        with self.assertRaises(Rack.DoesNotExist):
            self.command('IPCSIM02', self.rack(11), 'op-cross-2')  # C11 belongs to IPCSIM01
        self.assertEqual(Outbox.objects.filter(body__message_type='command.execute').count(), 2)

    def test_recovery_routes_to_owner_and_faults_do_not_leak(self):
        fault = {'cabinet_index': 15, 'fault_id': 'f-15', 'allowed_actions': ['HOME', 'ABORT']}
        self.heartbeat('IPCSIM02', list(RANGES['IPCSIM02']), [fault])
        request_recovery(self.admin, self.rack(15), {'action': 'HOME', 'fault_id': 'f-15', 'confirmed': True})
        request_recovery(self.admin, self.rack(3), {'action': 'REQUEST_STATE'})
        self.assertEqual([m['payload']['cabinet_index'] for m in self.outbox('IPCSIM02', 'command.recovery')], [15])
        self.assertEqual([m['payload']['cabinet_index'] for m in self.outbox('IPCSIM01', 'command.recovery')], [3])
        # Group 4 on IPCSIM01 has no fault even though IPCSIM02 reported one for group 15.
        with self.assertRaisesMessage(ValueError, 'not allowed'):
            request_recovery(self.admin, self.rack(4), {'action': 'HOME', 'fault_id': 'f-15', 'confirmed': True})
        self.assertEqual(Device.objects.get(pk='IPCSIM01').simulation_faults, [])

    def test_telemetry_outside_assignment_is_rejected(self):
        message = envelope('IPCSIM02', 'IPCSIM', 'telemetry.sample', {'rack_id': 30, 'hardware_state': 'IDLE'})
        with self.assertRaisesMessage(ValueError, 'outside assignment'):
            receive(topic('IPCSIM02', 'up', 'telemetry'), encode(message))
        message = envelope('IPCSIM01', 'IPCSIM', 'telemetry.sample', {'rack_id': 70, 'hardware_state': 'IDLE'})
        with self.assertRaisesMessage(ValueError, 'outside assignment'):
            receive(topic('IPCSIM01', 'up', 'telemetry'), encode(message))

    def test_command_result_from_other_instance_is_rejected(self):
        operation = self.command('IPCSIM01', self.rack(2), 'op-c02')
        message = envelope('IPCSIM02', 'IPCSIM', 'events.command_result', {'state': 'sent'}, command_id=str(operation.pk))
        with self.assertRaises(Operation.DoesNotExist):
            receive(topic('IPCSIM02', 'up', 'events'), encode(message))
        operation.refresh_from_db()
        self.assertEqual(operation.state, 'queued')

    def test_one_instance_offline_or_reconnecting_keeps_the_other_running(self):
        Device.objects.filter(pk='IPCSIM01').update(last_seen=timezone.now() - timedelta(minutes=5))
        with self.assertRaisesMessage(ValueError, 'online'):
            self.command('IPCSIM01', self.rack(1), 'op-offline')
        with self.assertRaisesMessage(ValueError, 'online'):
            request_recovery(self.admin, self.rack(1), {'action': 'REQUEST_STATE'})
        self.assertEqual(self.command('IPCSIM02', self.rack(22, 6), 'op-c22').state, 'queued')
        self.assertEqual(self.outbox('IPCSIM02', 'command.execute')[0]['payload']['address'], 132)
        # IPCSIM01 reconnects with only part of its groups live; IPCSIM02 data is untouched.
        before = Device.objects.values_list('simulation_groups', 'last_seen').get(pk='IPCSIM02')
        self.heartbeat('IPCSIM01', [1, 2])
        self.assertEqual(Device.objects.values_list('simulation_groups', 'last_seen').get(pk='IPCSIM02'), before)
        self.assertEqual(Device.objects.get(pk='IPCSIM01').simulation_groups, [1, 2])
        with self.assertRaisesMessage(ValueError, 'not connected'):
            self.command('IPCSIM01', self.rack(3), 'op-c03')
        self.assertEqual(self.command('IPCSIM01', self.rack(2), 'op-c02').state, 'queued')
        self.assertEqual(Rack.objects.filter(cabinet__device_id='IPCSIM02').count(), 66)
