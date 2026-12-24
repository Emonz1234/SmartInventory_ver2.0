"""Run application imports in an isolated process so instance settings cannot leak."""
import os
import subprocess
import sys


def test_both_launchers_use_shared_api_and_database(tmp_path):
    code = '''
from fastapi.testclient import TestClient
from ipc_core.api import app
import IPC.main, IPCSIM.main
assert IPC.main.app is IPCSIM.main.app
with TestClient(app) as c:
    # Without an operator session the API only identifies the device.
    assert c.get('/api/system/health').json() == {'device_id':'test-api','device_type':'IPCSIM'}
    for path in ('/api/inventory','/api/items/search?q=part','/api/dashboard/summary','/api/device/snapshot'):
        assert c.get(path).status_code == 403
    assert c.post('/api/transactions/pick',json={}).status_code == 409
    assert c.get('/api/racks/1/open').status_code == 409
    assert c.post('/api/operator/login',json={}).status_code == 403
    assert c.get('/api/operator/session').status_code == 403
    assert c.get('/api/operator/operations').status_code == 403
    assert c.post('/api/operator/operations',json={'device_id':'other'}).status_code == 403
    assert c.post('/api/operator/operations',json={}).status_code == 403
    assert c.get('/ui/').status_code in (200, 503)
'''
    env = dict(os.environ, DEVICE_ID="test-api", DEVICE_TYPE="IPCSIM", DB_PATH=str(tmp_path/"api.db"), SERIAL_PORT="", MQTT_HOST="")
    subprocess.run([sys.executable,"-c",code],env=env,check=True)
