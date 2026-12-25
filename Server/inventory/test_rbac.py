import json
from unittest.mock import patch
from uuid import uuid4
from django.contrib.auth.models import User, Group, Permission
from django.test import TestCase, Client, override_settings
from django.utils import timezone
from .models import (Device, Cabinet, Rack, Shelf, Bin, Item, Stock, Operation,
                     Outbox, Alarm, EnvironmentStatus, RolePermission)
from .permissions import ROLE_PERMISSIONS, allowed, account_role, initialize_roles
from .services import create_operation, refresh
from .offline import auth_records


class RBACTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        initialize_roles()
        cls.users = {}
        for role in ROLE_PERMISSIONS:
            user = User.objects.create_user(role.lower(), password='Test-role-password-927!')
            user.groups.add(Group.objects.get(name=role))
            cls.users[role] = user
        cls.unassigned = User.objects.create_user('unassigned', password='test-password')
        cls.item = Item.objects.create(code='PART', name='Part', unit='pcs')
        cls.targets = {}
        for kind in ('IPC', 'IPCSIM'):
            d = Device.objects.create(device_id=kind, device_type=kind, name=kind,
                                      last_seen=timezone.now(), serial_connected=True)
            c = Cabinet.objects.create(code=kind, name=kind, domain=kind, device=d)
            r = Rack.objects.create(cabinet=c, address=1, name='Rack')
            s = Shelf.objects.create(rack=r, code='S1')
            b = Bin.objects.create(shelf=s, code='B1', capacity=100)
            Stock.objects.create(item=cls.item, bin=b, quantity=10)
            refresh(d)
            d.acknowledged_revision = d.revision
            d.save()
            EnvironmentStatus.objects.create(rack=r, device=d, source_type='REAL' if kind == 'IPC' else 'SIMULATION',
                values={'temperature': 55, 'humidity': 90, 'speed': 999, 'displacement': 88}, created_at=timezone.now())
            for code in ('temperature', 'humidity', 'smoke', 'is_skewed'):
                Alarm.objects.create(rack=r, device=d, source_type='REAL' if kind == 'IPC' else 'SIMULATION',
                                     code=code, severity='warning', created_at=timezone.now())
            cls.targets[kind] = (d, r, b)

    def client_for(self, role):
        client = Client()
        client.force_login(self.users[role])
        return client

    def send(self, client, path, data, method='post'):
        if path == 'users' and client.session.get('_auth_user_id') == str(self.users['Admin'].pk):
            data = dict(data, admin_password='Test-role-password-927!')
        return getattr(client, method)('/api/' + path, json.dumps(data), content_type='application/json')

    def command(self, kind, device='IPCSIM', **extra):
        d, r, b = self.targets[device]
        data = dict(device_id=d.pk, rack_id=r.pk, kind=kind, request_key=str(uuid4()))
        if kind in {'PUT', 'PICK', 'ADJUST'}:
            data.update(item_id=self.item.pk, bin_id=b.pk, quantity=2)
        return data | extra

    def test_bin_capacity_cannot_drop_below_total_stock(self):
        client = self.client_for('Storekeeper')
        location = self.targets['IPC'][2]
        Stock.objects.create(item=Item.objects.create(code='OTHER', name='Other', unit='pcs'), bin=location, quantity=5)
        for capacity, status in ((14, 400), ('14', 400), (15, 200), (0, 200)):
            with self.subTest(capacity=capacity):
                before = Bin.objects.get(pk=location.pk).capacity
                response = self.send(client, 'bins', {'id': location.pk, 'capacity': capacity}, 'patch')
                self.assertEqual(response.status_code, status, response.content)
                self.assertEqual(Bin.objects.get(pk=location.pk).capacity, before if status == 400 else capacity)
        # A location already over its capacity can still be edited without touching the capacity.
        Bin.objects.filter(pk=location.pk).update(capacity=1)
        self.assertEqual(self.send(client, 'bins', {'id': location.pk, 'code': 'B1-NEW'}, 'patch').status_code, 200)

    def test_read_matrix_in_both_sources(self):
        endpoints = {
            'environment': {'Admin', 'Operator', 'Storekeeper'},
            'alarms': {'Admin', 'Operator', 'Storekeeper'},
            'dashboard': {'Admin', 'Operator', 'Storekeeper'},
            'inventory-overview': {'Admin', 'Storekeeper'},
            'goods': {'Admin', 'Storekeeper'},
            'items': {'Admin', 'Storekeeper'},
            'categories': {'Admin', 'Storekeeper'},
            'shelves': {'Admin', 'Storekeeper'},
            'bins': {'Admin', 'Storekeeper'},
            'storage-locations': {'Admin', 'Storekeeper'},
            'inventory-transactions': {'Admin', 'Storekeeper'},
            'ledger': {'Admin', 'Storekeeper'},
            'ipcs': {'Admin', 'Operator'},
            'devices': {'Admin', 'Operator'},
            'cabinet-groups': {'Admin', 'Operator'},
            'rack-status': {'Admin', 'Operator'},
            'cabinets': {'Admin', 'Operator'},
            'racks': {'Admin', 'Operator'},
            'events': {'Admin', 'Operator'},
            'audit': {'Admin'}, 'audit-logs': {'Admin'},
            'settings': {'Admin', 'Operator'},
            'users': {'Admin'}, 'roles': {'Admin'}, 'permissions': {'Admin'},
        }
        for role in ROLE_PERMISSIONS:
            client = self.client_for(role)
            for scope in ('REAL', 'SIMULATION', 'ALL'):
                for endpoint, roles in endpoints.items():
                    with self.subTest(role=role, scope=scope, endpoint=endpoint):
                        self.assertEqual(client.get('/api/' + endpoint, {'source_type': scope}).status_code,
                                         200 if role in roles else 403)

    def test_environment_values_and_alarms_are_scoped(self):
        for role in ROLE_PERMISSIONS:
            client = self.client_for(role)
            identity = next(r['data'] for r in auth_records(self.targets['IPCSIM'][0])
                            if r['data']['id'] == self.users[role].pk)
            self.assertIn('environment.view', identity['permissions'])
            self.assertIn('alarm.view', identity['permissions'])
            rows = client.get('/api/environment?source_type=SIMULATION').json()
            self.assertEqual(rows[0]['values'], {'temperature': 55, 'humidity': 90})
            codes = {a['code'] for a in client.get('/api/alarms?source_type=SIMULATION').json()}
            self.assertEqual(codes, {'temperature', 'humidity', 'smoke'} |
                             ({'is_skewed'} if role != 'Storekeeper' else set()))
        dashboard = self.client_for('Operator').get('/api/dashboard?source_type=SIMULATION').json()
        self.assertIsNone(dashboard['quantity'])
        self.assertEqual(dashboard['quantity_by_source'], {})

    @override_settings(HARDWARE_ENABLED=True)
    def test_command_matrix_and_generated_ipc_payload(self):
        for role in ROLE_PERMISSIONS:
            client = self.client_for(role)
            for device in self.targets:
                for kind in ('OPEN', 'CLOSE', 'VENTILATE', 'LIGHT', 'PUT', 'PICK', 'ADJUST'):
                    permitted = role == 'Admin' or (role == 'Operator' and kind in {'OPEN','CLOSE','VENTILATE','LIGHT'}) or (role == 'Storekeeper' and kind in {'PUT','PICK','ADJUST'})
                    supported = device != 'IPC' or kind not in {'VENTILATE', 'LIGHT'}
                    with self.subTest(role=role, device=device, kind=kind):
                        before = Outbox.objects.filter(channel='command').count()
                        response = self.send(client, 'operations', self.command(kind, device))
                        self.assertEqual(response.status_code, (201 if supported else 400) if permitted else 403, response.content)
                        self.assertEqual(Outbox.objects.filter(channel='command').count(), before + int(permitted and supported))
                        if permitted and supported:
                            op = Operation.objects.get(pk=response.json()['id'])
                            payload = Outbox.objects.get(body__command_id=str(op.pk)).body['payload']
                            self.assertEqual(payload['action'], kind if kind in {'OPEN','CLOSE','VENTILATE','LIGHT'} else 'OPEN')
                            self.assertEqual(payload['address'], self.targets[device][1].address)
                            op.state = 'cancelled'
                            op.save()

    def test_storekeeper_cannot_inject_ipc_actions_or_roles(self):
        client = self.client_for('Storekeeper')
        for extra in ({'action': 'VENTILATE'}, {'payload': {'action': 'VENTILATE'}},
                      {'address': 99}, {'command': 'OPEN'}, {'role': 'Admin'}, {'device_type': 'IPC'}):
            with self.subTest(extra=extra):
                before = Outbox.objects.filter(channel='command').count()
                self.assertEqual(self.send(client, 'operations', self.command('PUT', **extra)).status_code, 400)
                self.assertEqual(Outbox.objects.filter(channel='command').count(), before)
        _, rack, _ = self.targets['IPCSIM']
        for command in ('OPEN', 'CLOSE', 'VENTILATE'):
            self.assertEqual(self.send(client, f'racks/{rack.pk}/commands', {'command': command}).status_code, 403)

    def test_technical_configuration_and_account_mutations(self):
        for role in ROLE_PERMISSIONS:
            client = self.client_for(role)
            self.assertEqual(self.send(client, 'settings', {'key': 'temperature_max', 'value': 60}).status_code,
                             201 if role != 'Storekeeper' else 403)
            self.assertEqual(self.send(client, 'users', {'id': self.unassigned.pk, 'role': 'Admin'}, 'patch').status_code,
                             200 if role == 'Admin' else 403)
            alarm = Alarm.objects.filter(code='temperature').first()
            self.assertEqual(self.send(client, f'alarms/{alarm.pk}/acknowledge', {}).status_code,
                             200 if role != 'Storekeeper' else 403)
            d, r, b = self.targets['IPCSIM']
            self.assertEqual(self.send(client, 'devices', {'device_id': d.pk, 'enabled': True}, 'patch').status_code,
                             200 if role != 'Storekeeper' else 403)
            self.assertEqual(self.send(client, 'items', {'code': role, 'name': role, 'unit': 'pcs'}).status_code,
                             201 if role != 'Operator' else 403)

    def test_stock_transactions_and_confirmations(self):
        d, r, b = self.targets['IPCSIM']
        for role in ROLE_PERMISSIONS:
            client = self.client_for(role)
            data = dict(kind='INBOUND', quantity=1, item_id=self.item.pk, to_location_id=b.pk,
                        note='Physical count', request_key=str(uuid4()))
            self.assertEqual(self.send(client, 'inventory-transactions', data).status_code,
                             403 if role == 'Operator' else 201)
        # Existing business operation confirmation keeps all safety/evidence checks.
        d.refresh_from_db()
        d.acknowledged_revision = d.revision
        d.save()
        op = create_operation(self.users['Storekeeper'], self.command('PUT'))
        op.state = 'sent'
        op.save()
        self.assertEqual(self.send(self.client_for('Operator'), f'operations/{op.pk}/confirm', {'note': 'Count'}).status_code, 403)
        self.assertEqual(self.send(self.client_for('Storekeeper'), f'operations/{op.pk}/confirm', {'note': 'Count'}).status_code, 200)
        self.assertEqual(Stock.objects.get(bin=b, item=self.item).quantity, 14)

    @override_settings(HARDWARE_ENABLED=True)
    def test_storekeeper_closes_only_after_own_confirmed_operation(self):
        store, other = self.client_for('Storekeeper'), self.client_for('Operator')
        op = create_operation(self.users['Storekeeper'], self.command('PUT'))
        # Not confirmed yet: no close.
        self.assertEqual(self.send(store, f'operations/{op.pk}/close', {}).status_code, 400)
        op.state = 'sent'
        op.save()
        self.assertEqual(self.send(store, f'operations/{op.pk}/confirm', {'note': 'Count'}).status_code, 200)
        # Operator lacks inventory.move; Storekeeper still cannot close manually.
        self.assertEqual(self.send(other, f'operations/{op.pk}/close', {}).status_code, 403)
        _, rack, _ = self.targets['IPCSIM']
        self.assertEqual(self.send(store, f'racks/{rack.pk}/commands', {'command': 'CLOSE'}).status_code, 403)
        # Confirmation changed stock, so the IPC must acknowledge the new revision first.
        self.assertEqual(self.send(store, f'operations/{op.pk}/close', {}).status_code, 400)
        d = Device.objects.get(pk=op.device_id)
        d.acknowledged_revision = d.revision
        d.save()
        response = self.send(store, f'operations/{op.pk}/close', {})
        self.assertEqual(response.status_code, 201, response.content)
        close = Operation.objects.get(pk=response.json()['id'])
        self.assertEqual((close.kind, close.rack_id), ('CLOSE', op.rack_id))
        self.assertEqual(Outbox.objects.get(body__command_id=str(close.pk)).body['payload']['action'], 'CLOSE')
        # Repeating is idempotent and cannot open a second command.
        self.assertEqual(self.send(store, f'operations/{op.pk}/close', {}).json()['id'], str(close.pk))
        self.assertEqual(Operation.objects.filter(kind='CLOSE').count(), 1)

    def test_storekeeper_cannot_close_after_another_users_operation(self):
        admin = User.objects.create_superuser('root', password='Root-password-927!')
        op = create_operation(admin, self.command('PICK'))
        op.state, op.confirmed_by = 'confirmed', admin
        op.save()
        self.assertEqual(self.send(self.client_for('Storekeeper'), f'operations/{op.pk}/close', {}).status_code, 400)
        # The IPC operator usually confirms; the user who requested the operation may still close the rack.
        Operation.objects.filter(pk=op.pk).update(requested_by=self.users['Storekeeper'])
        with patch('Server.inventory.services.create_operation', return_value=op) as created:
            self.assertEqual(self.send(self.client_for('Storekeeper'), f'operations/{op.pk}/close', {}).status_code, 201)
        self.assertEqual(created.call_args.args[1]['kind'], 'CLOSE')

    def test_operation_read_visibility(self):
        for kind, role in (('OPEN', 'Operator'), ('PUT', 'Storekeeper')):
            op = create_operation(self.users[role], self.command(kind))
            op.state = 'cancelled'
            op.save()
        for role, kinds in [('Admin', {'OPEN', 'PUT'}), ('Operator', {'OPEN'}), ('Storekeeper', {'PUT'})]:
            rows = self.client_for(role).get('/api/operations?source_type=SIMULATION').json()
            self.assertEqual({r['kind'] for r in rows}, kinds)

    def test_rack_status_explains_simulation_fault_and_recovery_is_operator_only(self):
        d, r, b = self.targets['IPCSIM']
        fault = dict(cabinet_index=1, online=True, system_state='RECOVERING', error_code='OBSTRUCTED',
                     classification='REQUIRES_CONFIRMATION', fault_id='f-1', cleared=True,
                     sensor_faults={}, allowed_actions=['RESUME', 'ABORT', 'HOME'])
        Device.objects.filter(pk=d.pk).update(simulation_faults=[fault])
        row = self.client_for('Operator').get('/api/rack-status?source_type=SIMULATION').json()[0]
        self.assertEqual(row['simulation_fault']['error_code'], 'OBSTRUCTED')
        self.assertEqual({a['code'] for a in row['active_alarms']}, {'temperature', 'humidity', 'smoke', 'is_skewed'})
        self.assertIsNone(row['pending_operation'])
        path = f'racks/{r.pk}/recovery'
        self.assertEqual(self.send(self.client_for('Storekeeper'), path, {'action': 'ABORT', 'fault_id': 'f-1'}).status_code, 403)
        operator = self.client_for('Operator')
        self.assertEqual(self.send(operator, path, {'action': 'RESUME', 'fault_id': 'f-1'}).status_code, 400)
        self.assertEqual(self.send(operator, path, {'action': 'REBOOT'}).status_code, 400)
        response = self.send(operator, path, {'action': 'ABORT', 'fault_id': 'f-1'})
        self.assertEqual(response.status_code, 202)
        out = Outbox.objects.get(pk=response.json()['request_id'])
        self.assertEqual((out.channel, out.body['payload']['action'], out.body['payload']['fault_id']), ('command', 'ABORT', 'f-1'))
        self.assertEqual(self.send(operator, path, {'action': 'REQUEST_STATE'}).status_code, 202)
        real = self.targets['IPC'][1]
        self.assertEqual(self.send(self.client_for('Admin'), f'racks/{real.pk}/recovery', {'action': 'REQUEST_STATE'}).status_code, 400)

    def test_change_role_applies_to_existing_session_and_prefetched_user(self):
        client = self.client_for('Operator')
        user = User.objects.prefetch_related('groups').get(pk=self.users['Operator'].pk)
        self.assertTrue(allowed(user, 'cabinet.control', 'SIMULATION'))
        d = self.targets['IPCSIM'][0]
        revision = Device.objects.get(pk=d.pk).revision
        response = self.send(self.client_for('Admin'), 'users', {'id': user.pk, 'role': 'Storekeeper'}, 'patch')
        self.assertEqual(response.status_code, 200)
        self.assertFalse(allowed(user, 'cabinet.control', 'SIMULATION'))
        self.assertTrue(allowed(user, 'inventory.move', 'SIMULATION'))
        self.assertEqual(client.get('/api/settings').status_code, 403)
        self.assertEqual(client.get('/api/inventory-overview?source_type=SIMULATION').status_code, 200)
        self.assertEqual(client.get('/api/session').json()['role'], 'Storekeeper')
        self.assertGreater(Device.objects.get(pk=d.pk).revision, revision)
        grant = next(r['data'] for r in auth_records(d) if r['data']['id'] == user.pk)
        self.assertNotIn('cabinet.control', grant['permissions'])
        self.assertIn('inventory.move', grant['permissions'])

    def test_invalid_unassigned_or_multiple_roles_fail_closed(self):
        user = self.unassigned
        client = Client()
        client.force_login(user)
        self.assertEqual(client.get('/api/environment').status_code, 403)
        unknown = Group.objects.create(name='Legacy')
        RolePermission.objects.create(role=unknown, permission='user.manage', scope='ALL')
        user.groups.add(unknown)
        self.assertEqual(self.send(client, 'users', {'id': user.pk, 'role': 'Admin'}, 'patch').status_code, 403)
        user.groups.set([Group.objects.get(name='Operator'), Group.objects.get(name='Storekeeper')])
        self.assertEqual(client.get('/api/environment').status_code, 403)
        self.assertIsNone(account_role(user))

    def test_legacy_grants_cannot_expand_roles(self):
        user = self.users['Storekeeper']
        RolePermission.objects.create(role=Group.objects.get(name='Storekeeper'), permission='cabinet.control', scope='ALL')
        self.assertFalse(allowed(user, 'cabinet.control', 'SIMULATION'))
        user.is_staff = True
        user.save()
        user.user_permissions.add(Permission.objects.get(codename='change_user'))
        self.assertNotEqual(self.client_for('Storekeeper').get('/admin/').status_code, 200)

    def test_scope_can_narrow_but_never_widen(self):
        group = Group.objects.get(name='Operator')
        RolePermission.objects.filter(role=group, permission='cabinet.control').update(scope='SIMULATION')
        self.assertFalse(allowed(self.users['Operator'], 'cabinet.control', 'REAL'))
        self.assertTrue(allowed(self.users['Operator'], 'cabinet.control', 'SIMULATION'))
        initialize_roles()
        self.assertFalse(allowed(self.users['Operator'], 'cabinet.control', 'REAL'))
        self.assertTrue(allowed(self.users['Operator'], 'cabinet.control', 'SIMULATION'))

    def test_admin_role_and_existing_superuser(self):
        self.assertEqual(self.client_for('Admin').get('/admin/').status_code, 200)
        client = Client()
        response = client.post('/admin/login/', {'username': 'admin', 'password': 'Test-role-password-927!', 'next': '/admin/'})
        self.assertEqual(response.status_code, 302)
        self.assertEqual(client.get('/admin/').status_code, 200)
        root = User.objects.create_superuser('existing-root', '', 'test-password')
        self.assertEqual(account_role(root), 'Admin')
        for permission in ROLE_PERMISSIONS['Admin']:
            self.assertTrue(allowed(root, permission, 'ALL'))

    def test_django_admin_login_rejects_nonadmin_staff_and_role_form_rejects_ambiguity(self):
        from .admin import RoleUserChangeForm
        user = self.users['Operator']
        user.is_staff = True
        user.save()
        client = Client()
        self.assertEqual(client.post('/admin/login/', {'username': 'operator', 'password': 'Test-role-password-927!', 'next': '/admin/'}).status_code, 200)
        self.assertEqual(client.get('/admin/').status_code, 302)
        for roles in ([], [Group.objects.get(name='Operator').pk, Group.objects.get(name='Storekeeper').pk]):
            form = RoleUserChangeForm(instance=user, data={'username': user.username, 'groups': roles, 'is_active': True})
            self.assertFalse(form.is_valid())
            self.assertIn('groups', form.errors)

    def test_admin_password_change_refreshes_ipc_identity(self):
        d = self.targets['IPCSIM'][0]
        old = next(r['data']['version'] for r in auth_records(d) if r['data']['id'] == self.unassigned.pk)
        client = self.client_for('Admin')
        response = client.post(f'/admin/auth/user/{self.unassigned.pk}/password/',
                              {'password1': 'New-secure-password-456!', 'password2': 'New-secure-password-456!'})
        self.assertEqual(response.status_code, 302)
        self.unassigned.refresh_from_db()
        self.assertTrue(self.unassigned.check_password('New-secure-password-456!'))
        d.refresh_from_db()
        changed = next(r['data'] for r in d.snapshot if r['key'] == f'auth:{self.unassigned.pk}')
        self.assertNotEqual(changed['version'], old)

    def test_admin_can_delete_unused_account_and_revoke_ipc_identity(self):
        client = self.client_for('Admin')
        user_id = self.unassigned.pk
        response = client.post(f'/admin/auth/user/{user_id}/delete/', {'post': 'yes'})
        self.assertEqual(response.status_code, 302)
        self.assertFalse(User.objects.filter(pk=user_id).exists())
        d = Device.objects.get(pk=self.targets['IPCSIM'][0].pk)
        self.assertFalse(any(r['key'] == f'auth:{user_id}' for r in d.snapshot))

    def test_anonymous_and_login_payload_cannot_assign_role(self):
        self.assertEqual(Client().get('/api/environment').status_code, 401)
        client = Client()
        response = self.send(client, 'session', {'username': 'operator', 'password': 'Test-role-password-927!', 'role': 'Admin'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['role'], 'Operator')
        self.assertEqual(self.send(client, 'users', {'id': self.users['Operator'].pk, 'role': 'Admin'}, 'patch').status_code, 403)

    def test_account_validation_and_role_editor_validation(self):
        client = self.client_for('Admin')
        for roles in ([], [Group.objects.get(name='Admin').pk, Group.objects.get(name='Operator').pk], [99999]):
            self.assertEqual(self.send(client, 'users', {'id': self.unassigned.pk, 'roles': roles}, 'patch').status_code, 400)
        self.assertEqual(self.send(client, 'users', {'id': self.unassigned.pk, 'role': 'Unknown'}, 'patch').status_code, 400)
        self.assertEqual(self.send(client, 'users', {'username': 'new', 'password': 'A-secure-test-password-927!', 'role': 'Storekeeper'}).status_code, 201)
        self.assertEqual(self.send(client, 'users', {'id': self.unassigned.pk, 'is_superuser': True}, 'patch').status_code, 403)
        self.assertEqual(self.send(client, 'roles', {'name': 'Custom'}).status_code, 400)
        self.assertEqual(self.send(client, 'roles', {'id': Group.objects.get(name='Operator').pk, 'name': 'Admin'}, 'patch').status_code, 400)

    def test_migration_preserves_accounts_and_does_not_promote_staff_or_legacy_roles(self):
        from importlib import import_module
        from django.apps import apps
        migrate_roles = import_module('Server.inventory.migrations.0005_fixed_rbac_roles').migrate_roles
        legacy = Group.objects.create(name='Viewer')
        staff = User.objects.create_user('legacy-staff', password='Original-password', is_staff=True)
        staff.groups.add(legacy)
        root = User.objects.create_superuser('legacy-root', '', 'Original-password')
        before = User.objects.count()
        RolePermission.objects.filter(role__name='Operator', permission='cabinet.control').update(scope='SIMULATION')
        migrate_roles(apps, None)
        self.assertEqual(User.objects.count(), before)
        staff.refresh_from_db()
        self.assertTrue(staff.check_password('Original-password'))
        self.assertEqual(list(staff.groups.values_list('name', flat=True)), ['Viewer'])
        self.assertIsNone(account_role(staff))
        self.assertTrue(root.groups.filter(name='Admin').exists())
        self.assertEqual(account_role(self.users['Operator']), 'Operator')
        self.assertFalse(allowed(self.users['Operator'], 'inventory.move', 'REAL'))
        self.assertFalse(allowed(self.users['Operator'], 'cabinet.control', 'REAL'))
        self.assertTrue(allowed(self.users['Operator'], 'cabinet.control', 'SIMULATION'))
