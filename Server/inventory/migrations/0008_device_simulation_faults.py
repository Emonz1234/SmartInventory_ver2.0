from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0007_device_simulation_groups'),
    ]

    operations = [
        migrations.AddField(
            model_name='device',
            name='simulation_faults',
            field=models.JSONField(blank=True, null=True),
        ),
    ]
