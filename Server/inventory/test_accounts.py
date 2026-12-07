import json
from django.test import TestCase
from django.contrib.auth.models import User, Group
from .permissions import initialize_roles, account_role
from .models import AuditLog


class AccountTests(TestCase):
    def setUp(self):
        initialize_roles()
        self.password = 'Secure-admin-password-582!'
        self.admin = self.user('admin', 'Admin')
        self.target = self.user('target', 'Storekeeper')
        self.client.force_login(self.admin)

    def user(self, name, role):
        u = User.objects.create_user(name, password=self.password)
        u.groups.add(Group.objects.get(name=role))
        return u

    def send(self, method, data, password=True, validate=False):
        if password:
            data = dict(data, admin_password=self.password)
        return getattr(self.client, method)('/api/users' + ('?validate=1' if validate else ''),
            json.dumps(data), content_type='application/json')

    def test_each_write_requires_current_actor_password(self):
        for method, data in [('post', {'username': 'new', 'password': self.password, 'role': 'Operator'}),
                             ('patch', {'id': self.target.pk, 'username': 'changed'}),
                             ('delete', {'id': self.target.pk})]:
            self.target.refresh_from_db()
            before = self.target.username
            count = User.objects.count()
            for secret in ['', 'wrong']:
                response = self.send(method, dict(data, admin_password=secret), password=False)
                self.assertEqual(response.status_code, 400)
            self.target.refresh_from_db()
            self.assertEqual(self.target.username, before)
            self.assertEqual(User.objects.count(), count)
            self.assertIn(self.send(method, data).status_code, [200, 201])
        self.assertFalse(User.objects.filter(pk=self.target.pk).exists())
        self.assertNotIn(self.password, str(list(AuditLog.objects.values())))

    def test_preflight_never_writes_and_validates_data(self):
        payload = {'username': 'new', 'email': 'new@example.com', 'password': self.password, 'role': 'Operator'}
        self.assertEqual(self.send('post', payload, password=False, validate=True).status_code, 201)
        self.assertFalse(User.objects.filter(username='new').exists())
        self.assertEqual(self.send('post', dict(payload, email='invalid'), validate=True).status_code, 400)
        self.assertEqual(self.send('post', dict(payload, username='TARGET'), validate=True).status_code, 400)
        self.assertEqual(self.send('post', payload).status_code, 201)
        self.assertEqual(self.send('post', dict(payload, username='other', email='NEW@example.com')).status_code, 400)

    def test_roles_password_and_last_admin(self):
        self.assertEqual(self.send('patch', {'id': self.admin.pk, 'role': 'Operator'}).status_code, 400)
        self.admin.refresh_from_db()
        self.assertEqual(account_role(self.admin), 'Admin')
        self.assertEqual(self.send('delete', {'id': self.admin.pk}).status_code, 400)
        self.user('second', 'Admin')
        self.assertEqual(self.send('patch', {'id': self.target.pk, 'role': 'Operator', 'password': 'Updated-secret-829!'}).status_code, 200)
        self.target.refresh_from_db()
        self.assertTrue(self.target.check_password('Updated-secret-829!'))
        self.assertEqual(account_role(self.target), 'Operator')
        self.assertEqual(self.send('patch', {'id': self.target.pk}, password=False).status_code, 400)

    def test_non_admin_denied_for_all_methods_including_preflight(self):
        for role in ['Operator', 'Storekeeper']:
            self.client.force_login(self.user(role, role))
            for method in ['post', 'patch', 'delete']:
                for validate in [False, True]:
                    self.assertEqual(self.send(method, {'id': self.target.pk}, validate=validate).status_code, 403)

    def test_related_records_are_preserved(self):
        log = AuditLog.objects.create(actor=self.target, action='test', resource='users')
        response = self.send('delete', {'id': self.target.pk})
        self.assertEqual(response.status_code, 400)
        self.assertTrue(User.objects.filter(pk=self.target.pk).exists())
        self.assertTrue(AuditLog.objects.filter(pk=log.pk).exists())

    def test_target_password_is_not_admin_confirmation(self):
        self.target.set_password('Target-secret-123!')
        self.target.save()
        self.assertEqual(self.send('delete', {'id': self.target.pk, 'admin_password': 'Target-secret-123!'}, password=False).status_code, 400)
