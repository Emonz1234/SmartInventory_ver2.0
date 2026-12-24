"""An edge backup taken while the IPC is writing opens as a working database."""
import pytest
from ipc_core.store import Store
from tools.backup_legacy import backup


def test_edge_backup_restores_into_a_new_database(tmp_path):
    live = Store(tmp_path / 'live.sqlite3', 'ipc-a', 'IPC')
    message = live.emit('events', 'events.transaction', {'n': 1})
    writer = live.connect()
    try:
        # Committed but only in the WAL, plus an uncommitted write that must not be copied.
        live.emit('events', 'events.transaction', {'n': 2})
        writer.execute("INSERT INTO edge_runtime(body) VALUES('{}')")
        report = backup(live.path, tmp_path / 'copy' / 'backup.sqlite3')
    finally:
        writer.close()
    assert (report['counts']['edge_outbox'], report['counts']['edge_runtime']) == (2, 0)
    restored = Store(report['backup'], 'ipc-a', 'IPC')
    assert [row['id'] for row in restored.pending()] == [row['id'] for row in live.pending()]
    assert message['message_id'] in {row['id'] for row in restored.pending()}
    with pytest.raises(ValueError, match='new file'):
        backup(live.path, report['backup'])
