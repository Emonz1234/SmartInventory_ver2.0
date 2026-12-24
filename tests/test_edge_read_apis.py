"""Read APIs polled by the operator UI, against real rows."""
from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from ipc_core.app.api import dashboard, telemetry
from ipc_core.app.database.database import Base
from ipc_core.app.database.models.environment import EnvironmentSnapshot
from ipc_core.app.serial.serial_manager import GroupSerialManager
from ipc_core.app.utils.timezone import get_current_time


@pytest.fixture
def api(monkeypatch):
    engine = create_engine('sqlite://')
    Base.metadata.create_all(engine)
    for module in (dashboard, telemetry):
        monkeypatch.setattr(module, 'Scope', lambda runtime: SimpleNamespace(racks={1, 2}))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(runtime=SimpleNamespace(synced=True))))
    with sessionmaker(engine)() as db:
        yield request, db


def test_history_returns_newest_per_rack_or_one_rack_trend(api):
    request, db = api
    start = get_current_time().replace(second=0, microsecond=0) - timedelta(minutes=10)
    for rack in (1, 2, 9):
        for second in range(0, 180, 10):
            db.add(EnvironmentSnapshot(rack_id=rack, temperature=second, smoke_detected=int(rack == 1 and second == 70),
                                       created_at=start + timedelta(seconds=second)))
    db.add(EnvironmentSnapshot(rack_id=1, temperature=99, created_at=start - timedelta(days=2)))
    db.commit()

    newest = telemetry.get_environment_history(request, hours=24, rack_id=None, db=db)['data']
    assert sorted((row['rack_id'], row['temperature']) for row in newest) == [(1, 170), (2, 170)]
    # One sample per minute, and the short smoke reading at 70 s is never thinned out.
    trend = telemetry.get_environment_history(request, hours=24, rack_id=1, db=db)['data']
    assert [row['temperature'] for row in trend] == [170, 110, 70, 50]
    assert telemetry.get_environment_history(request, hours=24, rack_id=9, db=db)['data'] == []


def test_dashboard_summary_works_with_simulation_groups(api, monkeypatch):
    request, db = api
    monkeypatch.setattr(dashboard, 'serial_manager', GroupSerialManager({1: 'socket://127.0.0.1:1'}))
    assert dashboard.get_dashboard_summary(request, db)['system_status']['serial_connected'] is False
