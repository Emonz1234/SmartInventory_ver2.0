"""Auth/offline regression fixtures on SQLite :memory:, without running migrations.

This runner cannot target the deployed database. Schema exists only for the
duration of this process; edge workflow fixtures use TemporaryDirectory.
"""
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ['SERVER_TEST_SQLITE'] = '1'
os.environ['DJANGO_SETTINGS_MODULE'] = 'Server.settings'
import django
django.setup()
from django.apps import apps
from django.conf import settings
from django.db import connection
from django.test.utils import setup_test_environment, teardown_test_environment

assert settings.DATABASES['default']['ENGINE'] == 'django.db.backends.sqlite3'
assert settings.DATABASES['default']['NAME'] == ':memory:'
with connection.schema_editor() as schema:
    for model in apps.get_models():
        schema.create_model(model)

setup_test_environment()
try:
    suite = unittest.defaultTestLoader.loadTestsFromNames([
        'Server.inventory.test_operator_session.OperatorSessionTests',
        'Server.inventory.test_roles.RoleEditorTests',
        'Server.inventory.test_accounts.AccountTests',
        'Server.inventory.test_offline.OfflineWorkflowTests',
        'Server.inventory.test_offline.OfflineHardwareWorkflowTests',
    ])
    result = unittest.TextTestRunner(verbosity=1).run(suite)
finally:
    teardown_test_environment()
    connection.close()
sys.exit(0 if result.wasSuccessful() else 1)
