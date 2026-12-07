"""Additive Server session identity contract; only isolated test accounts."""
from django.contrib.auth.models import Group, User
from django.test import TestCase
from .models import RolePermission
from .permissions import initialize_roles


class OperatorSessionTests(TestCase):
    def setUp(self):
        initialize_roles()
        self.user = User.objects.create_user('session-fixture', password='Fixture-password!29')
        self.user.groups.add(Group.objects.get(name='Operator'))

    def test_stable_id_is_additive_and_business_grants_keep_source_scope(self):
        role = self.user.groups.get()
        RolePermission.objects.filter(role=role, permission='cabinet.control').update(scope='REAL')
        self.client.force_login(self.user)
        data = self.client.get('/api/session').json()
        self.assertEqual(data['id'], self.user.pk)
        self.assertEqual(data['username'], self.user.username)
        self.assertTrue(data['authenticated'])
        self.assertIn('permissions', data)
        self.assertIn('role', data)
        self.assertEqual(data['grants']['cabinet.control'], ['REAL'])
        self.assertNotIn('password', data)

    def test_deactivated_account_has_no_identity_or_grants(self):
        self.client.force_login(self.user)
        self.user.is_active = False
        self.user.save(update_fields=['is_active'])
        data = self.client.get('/api/session').json()
        self.assertFalse(data['authenticated'])
        self.assertIsNone(data['id'])
        self.assertEqual(data['grants'], {})
