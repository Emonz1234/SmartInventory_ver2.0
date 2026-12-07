from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0006_roledefinition'),
    ]

    operations = [
        migrations.AddField(
            model_name='device',
            name='simulation_groups',
            field=models.JSONField(blank=True, null=True),
        ),
    ]
