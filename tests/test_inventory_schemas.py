from datetime import datetime, timezone
from types import SimpleNamespace
from ipc_core.app.schemas.inventory import ItemOut, BinOut, TransactionOut


def test_pydantic_v2_serializes_database_attributes():
    item = ItemOut.model_validate(SimpleNamespace(id=1, item_code='SKU', item_name='Part', unit='pcs', min_qty=0, max_qty=10))
    assert item.item_code == 'SKU'
    assert BinOut.model_validate(SimpleNamespace(id=2, shelf_id=1, bin_code='B1', bin_name=None, capacity=10)).id == 2
    transaction = TransactionOut.model_validate(SimpleNamespace(id=3, item_id=1, transaction_type='PUT', quantity=2,
                                                               created_at=datetime(2026, 10, 14, tzinfo=timezone.utc)))
    assert isinstance(transaction.created_at, str)
