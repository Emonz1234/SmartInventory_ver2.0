import json
from django.contrib.auth.models import Group, User
from django.test import Client, TestCase
from .models import AuditLog, Device, RolePermission, RoleDefinition
from .permissions import initialize_roles, ROLE_PERMISSIONS, allowed, account_role
from .offline import auth_records


class RoleEditorTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        initialize_roles()
        cls.admin = User.objects.create_user('actual-admin', password='Actual-admin-password!29')
        cls.admin.groups.add(Group.objects.get(name='Admin'))
        cls.other_admin = User.objects.create_user('other-admin', password='Other-admin-password!29')
        cls.other_admin.groups.add(Group.objects.get(name='Admin'))
        cls.operator = User.objects.create_user('technical', password='Technical-password!29')
        cls.operator.groups.add(Group.objects.get(name='Operator'))
        cls.storekeeper = User.objects.create_user('warehouse', password='Warehouse-password!29')
        cls.storekeeper.groups.add(Group.objects.get(name='Storekeeper'))
        cls.device = Device.objects.create(device_id='IPCSIM01', device_type='IPCSIM', name='Simulation')

    def client_for(self, user):
        client = Client()
        client.force_login(user)
        return client

    def send(self, client, data, method='post'):
        return getattr(client, method)('/api/roles', data=json.dumps(data), content_type='application/json')

    def draft(self, name='Kho ca chiều', kind='Storekeeper', permissions=None):
        return {'name': name, 'business_role': kind, 'permissions': [
            {'permission': p, 'scope': 'ALL'} for p in sorted(ROLE_PERMISSIONS[kind] if permissions is None else permissions)]}

    def edit(self, group, **changes):
        return self.draft(group.name, 'Operator') | {'id': group.pk, 'password': 'Actual-admin-password!29'} | changes

    def test_catalog_and_details_are_effective_permissions(self):
        client = self.client_for(self.admin)
        policy = client.get('/api/permissions?editor=1').json()
        self.assertEqual(set(policy['business_roles']), {'Operator', 'Storekeeper'})
        self.assertNotIn('cabinet.control', policy['business_roles']['Storekeeper'])
        rows = client.get('/api/roles').json()
        self.assertEqual({r['name'] for r in rows}, set(ROLE_PERMISSIONS))
        self.assertFalse(next(r for r in rows if r['name'] == 'Admin')['editable'])
        for row in rows:
            self.assertEqual({g['permission'] for g in row['permissions']}, ROLE_PERMISSIONS[row['name']])

    def test_create_assign_and_enforce_custom_role(self):
        client = self.client_for(self.admin)
        response = self.send(client, self.draft(permissions={'environment.view', 'alarm.view', 'inventory.view'}))
        self.assertEqual(response.status_code, 201, response.content)
        role = response.json()
        assigned = client.patch('/api/users', data=json.dumps({'id': self.storekeeper.pk, 'roles': [role['id']], 'admin_password': 'Actual-admin-password!29'}), content_type='application/json')
        self.assertEqual(assigned.status_code, 200, assigned.content)
        user_client = self.client_for(self.storekeeper)
        self.assertEqual(account_role(self.storekeeper), 'Storekeeper')
        self.assertEqual(user_client.get('/api/environment?source_type=ALL').status_code, 200)
        self.assertEqual(user_client.get('/api/goods?source_type=ALL').status_code, 200)
        self.assertFalse(allowed(self.storekeeper, 'inventory.move', 'ALL'))
        self.assertFalse(allowed(self.storekeeper, 'cabinet.control', 'SIMULATION'))
        self.assertEqual(user_client.get('/api/settings').status_code, 403)
        self.assertEqual(next(r for r in client.get('/api/users').json() if r['id'] == self.storekeeper.pk)['role_names'], ['Kho ca chiều'])

    def test_wrong_password_is_atomic_and_uses_current_admin(self):
        group = Group.objects.get(name='Operator')
        before = list(group.rolepermission_set.values_list('permission', 'scope'))
        revision = Device.objects.get(pk=self.device.pk).revision
        audit_count = AuditLog.objects.count()
        for password in ('wrong-secret-value', 'Other-admin-password!29', '', None):
            response = self.send(self.client_for(self.admin), self.edit(group, name='Kỹ thuật ca tối', password=password), 'patch')
            self.assertEqual(response.status_code, 400, response.content)
            self.assertIn('Mật khẩu Admin không đúng', response.json()['error'])
        group.refresh_from_db()
        self.assertEqual(group.name, 'Operator')
        self.assertEqual(list(group.rolepermission_set.values_list('permission', 'scope')), before)
        self.assertEqual(Device.objects.get(pk=self.device.pk).revision, revision)
        self.assertEqual(AuditLog.objects.count(), audit_count)

    def test_edit_revokes_existing_session_and_signed_ipc_permissions(self):
        group = Group.objects.get(name='Operator')
        client = self.client_for(self.operator)
        prefetched = User.objects.prefetch_related('groups').get(pk=self.operator.pk)
        self.assertTrue(allowed(prefetched, 'cabinet.control', 'ALL'))
        revision = Device.objects.get(pk=self.device.pk).revision
        draft = self.edit(group, name='Kỹ thuật ca tối', permissions=[
            {'permission': p, 'scope': 'ALL'} for p in ('environment.view', 'alarm.view')])
        response = self.send(self.client_for(self.admin), draft, 'patch')
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(account_role(prefetched), 'Operator')
        self.assertFalse(allowed(prefetched, 'cabinet.control', 'ALL'))
        self.assertEqual(client.get('/api/settings').status_code, 403)
        self.assertEqual(client.get('/api/environment?source_type=ALL').status_code, 200)
        identity = next(r['data'] for r in auth_records(self.device) if r['data']['id'] == self.operator.pk)
        self.assertNotIn('cabinet.control', identity['permissions'])
        self.assertIn('environment.view', identity['permissions'])
        self.assertGreater(Device.objects.get(pk=self.device.pk).revision, revision)
        audit = AuditLog.objects.get(resource='roles')
        self.assertEqual(audit.after['name'], 'Kỹ thuật ca tối')
        self.assertNotIn('password', json.dumps(audit.after))
        self.assertNotIn('Actual-admin-password!29', json.dumps(audit.before) + json.dumps(audit.after))
        initialize_roles()
        self.assertFalse(Group.objects.filter(name='Operator').exists())
        self.assertFalse(allowed(self.operator, 'cabinet.control', 'ALL'))

    def test_validation_business_boundaries_and_admin_immutable(self):
        client = self.client_for(self.admin)
        self.assertEqual(self.send(client, self.draft()).status_code, 201)
        invalid = [self.draft(name=''), self.draft(name='  '), self.draft(name='x' * 151),
            self.draft(name='kHO CA CHIỀU'), self.draft(name=' admin '), self.draft(kind='Operator', permissions={'environment.view', 'alarm.view', 'inventory.move'}),
            self.draft(permissions={'environment.view', 'alarm.view', 'cabinet.control'}),
            self.draft(permissions={'inventory.view'}), self.draft(permissions={'environment.view', 'alarm.view', 'made.up'})]
        for draft in invalid:
            with self.subTest(draft=draft):
                self.assertEqual(self.send(client, draft).status_code, 400)
        draft = self.draft('Duplicate scopes')
        draft['permissions'].append(draft['permissions'][0])
        self.assertEqual(self.send(client, draft).status_code, 400)
        draft = self.draft('Bad scope')
        draft['permissions'][0]['scope'] = 'UNTRUSTED'
        self.assertEqual(self.send(client, draft).status_code, 400)
        for permissions in (None, {}, ['inventory.view'], [{'permission': [], 'scope': 'ALL'}]):
            self.assertEqual(self.send(client, self.draft() | {'permissions': permissions}).status_code, 400)
        admin = Group.objects.get(name='Admin')
        self.assertEqual(self.send(client, self.edit(admin), 'patch').status_code, 403)
        self.assertTrue(allowed(self.admin, 'role.manage', 'ALL'))
        group = Group.objects.get(name='Operator')
        self.assertEqual(self.send(client, self.edit(group, business_role='Storekeeper'), 'patch').status_code, 400)

    def test_scopes_are_preserved_and_enforced(self):
        group = Group.objects.get(name='Operator')
        draft = self.edit(group)
        next(g for g in draft['permissions'] if g['permission'] == 'cabinet.control')['scope'] = 'SIMULATION'
        self.assertEqual(self.send(self.client_for(self.admin), draft, 'patch').status_code, 200)
        self.assertTrue(allowed(self.operator, 'cabinet.control', 'SIMULATION'))
        self.assertFalse(allowed(self.operator, 'cabinet.control', 'REAL'))
        initialize_roles()
        self.assertFalse(allowed(self.operator, 'cabinet.control', 'REAL'))

    def test_non_admin_and_anonymous_cannot_access_role_api(self):
        for user in (self.operator, self.storekeeper):
            client = self.client_for(user)
            self.assertEqual(client.get('/api/roles').status_code, 403)
            self.assertEqual(client.get('/api/permissions?editor=1').status_code, 403)
            self.assertEqual(self.send(client, self.draft()).status_code, 403)
            self.assertEqual(self.send(client, self.edit(Group.objects.get(name='Operator')), 'patch').status_code, 403)
        self.assertEqual(Client().get('/api/roles').status_code, 401)
        self.assertEqual(self.send(Client(), self.draft()).status_code, 401)
