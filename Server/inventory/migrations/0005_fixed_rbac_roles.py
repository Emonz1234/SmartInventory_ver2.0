from django.db import migrations


def migrate_roles(apps, schema_editor):
    Group = apps.get_model('auth', 'Group')
    User = apps.get_model('auth', 'User')
    Grant = apps.get_model('inventory', 'RolePermission')
    # Frozen matrix: migration behavior must not depend on future application code.
    common = {'dashboard.view', 'environment.view', 'alarm.view'}
    technical = {'ipc.view', 'ipc.manage', 'cabinet.view', 'cabinet.control',
                 'alarm.acknowledge', 'system.manage'}
    stock = {'inventory.view', 'inventory.create', 'inventory.update',
             'inventory.delete', 'inventory.move'}
    roles = {'Admin': common | technical | stock | {'user.view', 'user.manage', 'role.manage', 'audit.view'},
             'Operator': common | technical, 'Storekeeper': common | stock}
    for name, permissions in roles.items():
        group, _ = Group.objects.get_or_create(name=name)
        Grant.objects.filter(role=group).exclude(permission__in=permissions).delete()
        for permission in sorted(permissions):
            if not Grant.objects.filter(role=group, permission=permission).exists():
                Grant.objects.create(role=group, permission=permission, scope='ALL')
        group.permissions.clear()
    admin = Group.objects.get(name='Admin')
    for user in User.objects.filter(is_superuser=True).iterator():
        user.groups.add(admin)
    # Keep legacy/custom membership and account data. Unknown or ambiguous
    # membership is denied until an Admin explicitly assigns one supported role.


class Migration(migrations.Migration):
    dependencies = [('inventory', '0004_category_active')]
    operations = [migrations.RunPython(migrate_roles, migrations.RunPython.noop)]
