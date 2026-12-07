"""Account mutations: serialize admin safety checks and authenticate every write."""
from django.contrib.auth.models import User, Group
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import PermissionDenied, ValidationError
from django.db import transaction
from django.db.models.deletion import ProtectedError
from .permissions import account_role, business_role
from .models import Device


def save_account(actor, data, method, *, validate_only=False):
    from .console import audit
    from .services import refresh
    if account_role(actor) != 'Admin':
        raise PermissionDenied('Only Admin can manage accounts.')
    if set(data) - {'id', 'username', 'email', 'password', 'is_active', 'roles', 'role', 'admin_password'}:
        raise PermissionDenied('Account privilege fields cannot be set through this API')
    with transaction.atomic():
        # Same lock order for every mutation, including creation and deletion.
        accounts = list(User.objects.select_for_update().order_by('pk'))
        actor = next(u for u in accounts if u.pk == actor.pk)
        if account_role(actor) != 'Admin':
            raise PermissionDenied('Only Admin can manage accounts.')
        password = data.get('admin_password')
        if not validate_only and (not isinstance(password, str) or not password or not actor.check_password(password)):
            raise ValueError('Admin password is incorrect. No changes were saved.')
        obj = User.objects.get(pk=data['id']) if method != 'POST' else User()
        if obj.is_superuser:
            raise ValueError('Manage superusers through Django administration')
        before = {'username': obj.username, 'email': obj.email, 'is_active': obj.is_active,
                  'roles': list(obj.groups.values_list('pk', flat=True))} if obj.pk else {}
        was_admin = account_role(obj) == 'Admin'
        if method == 'DELETE':
            if obj.pk == actor.pk:
                raise ValueError('Cannot delete yourself.')
        else:
            if 'role' in data and 'roles' in data:
                raise ValueError('Send role or roles, not both')
            groups = list(Group.objects.select_for_update().order_by('pk'))
            assigned = list(obj.groups.all()) if obj.pk else []
            if 'roles' in data:
                ids = data['roles']
                if not isinstance(ids, list) or len(ids) != 1 or type(ids[0]) is not int:
                    raise ValueError('Assign exactly one supported role')
                assigned = [g for g in groups if g.pk == ids[0]]
            elif 'role' in data:
                assigned = [g for g in groups if g.name == data['role']]
            if len(assigned) != 1 or business_role(assigned[0]) is None:
                raise ValueError('Assign exactly one supported role')
            if 'is_active' in data and type(data['is_active']) is not bool:
                raise ValueError('is_active must be boolean')
            obj.is_active = data.get('is_active', obj.is_active)
            if obj.pk == actor.pk and not obj.is_active:
                raise ValueError('Cannot deactivate yourself')
            obj.username = data.get('username', obj.username)
            obj.email = data.get('email', obj.email)
            if not isinstance(obj.username, str) or not obj.username.strip():
                raise ValueError('Username is required.')
            obj.username = obj.username.strip()
            if not isinstance(obj.email, str):
                raise ValueError('Enter a valid email address.')
            obj.email = obj.email.strip()
            if any(u.pk != obj.pk and u.username.casefold() == obj.username.casefold() for u in accounts):
                raise ValueError('Username already exists.')
            if obj.email and any(u.pk != obj.pk and u.email.casefold() == obj.email.casefold() for u in accounts):
                raise ValueError('Email already exists.')
            if data.get('password'):
                validate_password(data['password'], obj)
                obj.set_password(data['password'])
            elif method == 'POST':
                raise ValueError('Password required')
            obj.is_staff = obj.is_active and business_role(assigned[0]) == 'Admin'
            try:
                obj.full_clean()
            except ValidationError as exc:
                raise ValidationError(exc.messages) from None
        remains_admin = method != 'DELETE' and obj.is_active and business_role(assigned[0]) == 'Admin'
        if was_admin and not remains_admin and not any(u.pk != obj.pk and account_role(u) == 'Admin' for u in accounts):
            raise ValueError('Cannot remove the last active Admin.')
        if validate_only:
            return {'valid': True}
        pk = obj.pk
        if method == 'DELETE':
            try:
                obj.delete()
            except ProtectedError:
                raise ValueError('Account has related records. Deactivate it instead.') from None
            after = {}
        else:
            obj.save()
            obj.groups.set(assigned)
            pk = obj.pk
            after = {'username': obj.username, 'email': obj.email, 'is_active': obj.is_active,
                     'roles': [g.pk for g in assigned]}
        audit(actor, method.lower(), 'users', pk, before=before, after=after)
        for device in Device.objects.select_for_update().order_by('pk'):
            refresh(device)
        return {'id': pk}
