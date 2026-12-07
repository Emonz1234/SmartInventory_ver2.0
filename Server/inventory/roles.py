"""Role editor validation and serialization; business ceilings remain in permissions."""
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.exceptions import PermissionDenied
from django.db import transaction
from .models import RoleDefinition, RolePermission, Device
from .permissions import account_role, business_role, ROLE_PERMISSIONS

REQUIRED_PERMISSIONS = frozenset({'environment.view', 'alarm.view'})


def role_row(group):
    kind = business_role(group)
    grants = ([{'permission': p, 'scope': 'ALL'} for p in sorted(ROLE_PERMISSIONS['Admin'])]
              if kind == 'Admin' else list(group.rolepermission_set.filter(
                  permission__in=ROLE_PERMISSIONS.get(kind, ())).order_by('permission', 'scope').values('permission', 'scope')))
    return {'id': group.pk, 'name': group.name, 'business_role': kind,
            'editable': kind != 'Admin' and kind is not None, 'permissions': grants}


def save_role(user, data, method):
    from .console import audit
    from .services import refresh
    if account_role(user) != 'Admin':
        raise PermissionDenied('Chỉ Admin được quản lý vai trò.')
    if set(data) - {'id', 'name', 'business_role', 'permissions', 'password'}:
        raise ValueError('Trường dữ liệu vai trò không hợp lệ.')
    with transaction.atomic():
        # Serialize role creation and case-insensitive name checks on PostgreSQL.
        locked_groups = list(Group.objects.select_for_update().order_by('pk'))
        group = Group.objects.get(pk=data['id']) if method == 'PATCH' else None
        kind = business_role(group) if group else data.get('business_role')
        if kind == 'Admin':
            raise PermissionDenied('Không hỗ trợ sửa vai trò Admin.')
        if kind not in ('Operator', 'Storekeeper'):
            raise ValueError('Chọn nhóm nghiệp vụ Operator hoặc Storekeeper.')
        if group:
            if data.get('business_role', kind) != kind:
                raise ValueError('Không được đổi nhóm nghiệp vụ của vai trò.')
            actor = get_user_model().objects.select_for_update().get(pk=user.pk)
            if account_role(actor) != 'Admin':
                raise PermissionDenied('Chỉ Admin được quản lý vai trò.')
            password = data.get('password')
            if not isinstance(password, str) or not password or not actor.check_password(password):
                raise ValueError('Mật khẩu Admin không đúng. Nội dung chỉnh sửa chưa được lưu.')
        name = data.get('name')
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 150:
            raise ValueError('Tên vai trò bắt buộc và tối đa 150 ký tự.')
        name = name.strip()
        if name.casefold() in {'admin', 'operator', 'storekeeper'} and (not group or name != group.name):
            raise ValueError('Tên vai trò hệ thống đã được dành riêng.')
        if any(g.pk != (group.pk if group else None) and g.name.casefold() == name.casefold() for g in locked_groups):
            raise ValueError('Tên vai trò đã tồn tại.')
        grants = data.get('permissions')
        if not isinstance(grants, list) or not all(isinstance(g, dict) and set(g) == {'permission', 'scope'}
                and isinstance(g['permission'], str) and isinstance(g['scope'], str) for g in grants):
            raise ValueError('Danh sách quyền không hợp lệ.')
        pairs = {(g['permission'], g['scope']) for g in grants}
        if len(pairs) != len(grants):
            raise ValueError('Không được chọn quyền trùng.')
        if any(p not in ROLE_PERMISSIONS[kind] or s not in ('ALL', 'REAL', 'SIMULATION') for p, s in pairs):
            raise ValueError('Quyền vượt quá phạm vi nghiệp vụ của vai trò.')
        if not all((p, 'ALL') in pairs for p in REQUIRED_PERMISSIONS):
            raise ValueError('Phải giữ quyền xem môi trường và cảnh báo môi trường ở cả hai nguồn.')
        before = role_row(group) if group else {}
        if group is None:
            group = Group.objects.create(name=name)
            RoleDefinition.objects.create(role=group, business_role=kind)
        else:
            RoleDefinition.objects.get_or_create(role=group, defaults={'business_role': kind, 'builtin_name': kind})
            group.name = name
            group.full_clean()
            group.save(update_fields=['name'])
        group.permissions.clear()
        RolePermission.objects.filter(role=group).delete()
        RolePermission.objects.bulk_create([RolePermission(role=group, permission=p, scope=s) for p, s in sorted(pairs)])
        after = role_row(group)
        audit(user, method.lower(), 'roles', group.pk, before=before, after=after)
        # Reuse the device revision / signed offline grant synchronization pipeline.
        for device in Device.objects.select_for_update().order_by('pk'):
            refresh(device)
        return after
