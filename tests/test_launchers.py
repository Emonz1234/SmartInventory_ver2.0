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
    assert c.get('/api/inventory').status_code == 401
    h={'Authorization':'Bearer test-token'}
    # The device token alone only identifies the device; data needs an operator session.
    assert c.get('/api/system/health',headers=h).json() == {'device_id':'test-api','device_type':'IPCSIM'}
    for path in ('/api/inventory','/api/items/search?q=part','/api/dashboard/summary','/api/device/snapshot'):
        assert c.get(path,headers=h).status_code == 403
    assert c.post('/api/transactions/pick',headers=h,json={}).status_code == 409
    assert c.get('/api/racks/1/open',headers=h).status_code == 409
    assert c.post('/api/operator/login',json={}).status_code == 401
    assert c.get('/api/operator/session',headers=h).status_code == 403
    assert c.get('/api/operator/operations',headers=h).status_code == 403
    assert c.post('/api/operator/operations',headers=h,json={'device_id':'other'}).status_code == 403
    assert c.post('/api/operator/operations',headers=h,json={}).status_code == 403
    assert c.get('/ui/').status_code in (200, 503)
'''
    env = dict(os.environ, DEVICE_ID="test-api", DEVICE_TYPE="IPCSIM", DB_PATH=str(tmp_path/"api.db"), EDGE_API_TOKEN="test-token", SERIAL_PORT="", MQTT_HOST="")
    subprocess.run([sys.executable,"-c",code],env=env,check=True)
