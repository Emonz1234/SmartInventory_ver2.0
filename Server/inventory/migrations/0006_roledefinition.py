from django.db import migrations, models
import django.db.models.deletion


def preserve_business_roles(apps, schema_editor):
    Group = apps.get_model('auth', 'Group')
    Definition = apps.get_model('inventory', 'RoleDefinition')
    for name in ('Operator', 'Storekeeper'):
        for group in Group.objects.using(schema_editor.connection.alias).filter(name=name):
            Definition.objects.using(schema_editor.connection.alias).get_or_create(
                role_id=group.pk, defaults={'business_role': name, 'builtin_name': name})


class Migration(migrations.Migration):
    dependencies = [('inventory', '0005_fixed_rbac_roles')]
    operations = [
        migrations.CreateModel(name='RoleDefinition', fields=[
            ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
            ('business_role', models.CharField(choices=[('Operator', 'Operator'), ('Storekeeper', 'Storekeeper')], max_length=16)),
            ('builtin_name', models.CharField(blank=True, max_length=16, null=True, unique=True)),
            ('role', models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name='definition', to='auth.group')),
        ]),
        migrations.RunPython(preserve_business_roles, migrations.RunPython.noop),
    ]
