from datetime import timedelta
from uuid import uuid4, uuid5, NAMESPACE_URL
from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone
from ipc_core.protocol import envelope, checksum, valid_id
from .models import Device, Cabinet, Rack, Shelf, Bin, Item, Stock, Operation, Ledger, Outbox


def queue(device, channel, kind, payload, **metadata):
    if channel == 'ack' and metadata.get('correlation_id'):
        # Reuse the same durable ACK even after a replay following a lost delivery.
        ack_id = uuid5(NAMESPACE_URL, f'inventory/ack/{device.pk}/{kind}/{metadata["correlation_id"]}')
        message = envelope(device.pk, device.device_type, kind, payload, **metadata)
        message['message_id'] = str(ack_id)
        pending, created = Outbox.objects.get_or_create(id=ack_id,
            defaults={'device': device, 'channel': channel, 'body': message})
        if not created and pending.acknowledged:
            Outbox.objects.filter(pk=ack_id).update(acknowledged=False, sent_at=None, body=message)
            pending.body = message
        return pending.body
    if kind == 'status.lease':
        Outbox.objects.filter(device=device, channel=channel, acknowledged=False,
            body__message_type=kind).update(acknowledged=True)
    message = envelope(device.pk, device.device_type, kind, payload, **metadata)
    Outbox.objects.create(id=message["message_id"], device=device, channel=channel, body=message)
    return message


def records_for(device):
    records = []
    from .offline import auth_records
    records.extend(auth_records(device))
    records.append({'key': 'device:config', 'kind': 'device_config', 'domain': device.device_type,
                    'data': {'device_id': device.pk, 'device_type': device.device_type, 'enabled': device.enabled,
                             'offline_protocol': 1}})
    def add(kind, key, data, domain=None):
        records.append(dict(key=f"{kind}:{key}", kind=kind, data=data, **({"domain": domain} if domain else {})))
    for item in Item.objects.order_by("pk"):
        add("item", item.pk, dict(id=item.pk, item_code=item.code, item_name=item.name, unit=item.unit,
                                  min_qty=item.min_qty, max_qty=item.max_qty, description=item.description,
                                  category=item.category.name if item.category_id else '',
                                  is_active=item.is_active, is_demo=item.is_demo))
    cabinets = Cabinet.objects.filter(device=device, domain=device.device_type)
    for c in cabinets:
        add("cabinet", c.pk, dict(id=c.pk, cabinet_code=c.code, cabinet_name=c.name,
            status=c.configuration_status, description=c.description, cabinet_index=c.cabinet_index,
            device_code=c.device_id, device_type="REAL" if c.domain == "IPC" else "SIMULATION"), c.domain)
    for r in Rack.objects.filter(cabinet__in=cabinets):
        add("rack", r.pk, dict(id=r.pk, cabinet_id=r.cabinet_id, rack_code=str(r.address), rack_name=r.name, rack_index=r.rack_index,
            rack_identity_code=r.code), device.device_type)
    for s in Shelf.objects.filter(rack__cabinet__in=cabinets):
        add("shelf", s.pk, dict(id=s.pk, rack_id=s.rack_id, shelf_code=s.code, level_no=s.level), device.device_type)
    for b in Bin.objects.filter(shelf__rack__cabinet__in=cabinets):
        add("bin", b.pk, dict(id=b.pk, shelf_id=b.shelf_id, bin_code=b.code, capacity=b.capacity), device.device_type)
    for s in Stock.objects.filter(bin__shelf__rack__cabinet__in=cabinets):
        add("stock", s.pk, dict(id=s.pk, item_id=s.item_id, bin_id=s.bin_id, quantity=s.quantity), device.device_type)
    # Read-only history for the IPC Transactions page; bounded so snapshots stay small.
    from .models import InventoryTransaction
    kinds = {'INBOUND': 'PUT', 'OUTBOUND': 'PICK', 'RETURN': 'PUT', 'BORROW': 'PICK'}
    history = (InventoryTransaction.objects.filter(Q(to_location__shelf__rack__cabinet__in=cabinets)
                                                   | Q(from_location__shelf__rack__cabinet__in=cabinets))
               .select_related('actor', 'to_location__shelf__rack__cabinet', 'from_location__shelf__rack__cabinet')
               .order_by('-created_at', '-pk')[:TRANSACTION_HISTORY_LIMIT])
    for t in history:
        location = t.to_location or t.from_location
        rack = location.shelf.rack
        add("transaction", t.pk, dict(id=t.pk, item_id=t.item_id, transaction_type=kinds.get(t.kind, t.kind),
            quantity=t.quantity, bin_id=location.pk, cabinet_index=rack.cabinet.cabinet_index, rack_index=rack.rack_index,
            reference_no=str(t.operation_id) if t.operation_id else t.request_key, user=t.actor.username,
            created_at=t.created_at.isoformat()), device.device_type)
    return sorted(records, key=lambda r: r["key"])


def full_snapshot(device, records=None):
    records = device.snapshot if records is None else records
    batches = [records[i:i+200] for i in range(0, len(records), 200)] or [[]]
    sync_id, digest = str(uuid4()), checksum(records)
    for index, batch in enumerate(batches):
        queue(device, "sync", "sync.full", {"index": index, "count": len(batches), "digest": digest, "records": batch},
              sync_id=sync_id, dataset_id=device.pk, revision=device.revision)


def refresh(device, full=False):
    """Caller holds the device lock; every master-data writer locks devices first."""
    records = records_for(device)
    if records == device.snapshot and device.revision and not full:
        return
    before = {r["key"]: r for r in device.snapshot}
    base = device.revision
    device.revision += 1
    device.snapshot = records
    device.save(update_fields=["revision", "snapshot"])
    if full or base == 0:
        full_snapshot(device)
    else:
        after = {r["key"]: r for r in records}
        changes = {"records": [r for r in records if before.get(r["key"]) != r], "deleted": sorted(set(before)-set(after))}
        queue(device, "sync", "sync.delta", dict(**changes, base_revision=base, digest=checksum(changes)),
              dataset_id=device.pk, revision=device.revision)


@transaction.atomic
def assign(cabinet_id, device_id):
    devices = list(Device.objects.select_for_update().order_by("pk"))
    cabinet = Cabinet.objects.select_for_update().get(pk=cabinet_id)
    target = next((d for d in devices if d.pk == device_id), None) if device_id else None
    if device_id and (target is None or not target.enabled or target.device_type != cabinet.domain):
        raise ValueError("Assignment crosses domain or invalid device")
    if Operation.objects.filter(rack__cabinet=cabinet).exclude(state__in=["confirmed", "failed", "cancelled"]).exists():
        raise ValueError("Resolve pending operations before reassignment")
    if target:
        if Cabinet.objects.filter(device=target, cabinet_index=cabinet.cabinet_index).exclude(pk=cabinet.pk).exists():
            raise ValueError("Cabinet index already used by target device")
        if not 1 <= cabinet.cabinet_index <= (1 if target.device_type == "IPC" else 22):
            raise ValueError("Cabinet index outside target device topology")
        addresses = Rack.objects.filter(cabinet=cabinet).values_list("address", flat=True)
        if Rack.objects.filter(cabinet__device=target, address__in=addresses).exclude(cabinet=cabinet).exists():
            raise ValueError("Serial rack addresses must be unique per device")
    old = cabinet.device_id
    cabinet.device = target
    cabinet.save()
    for device in devices:
        if device.pk in {old, device_id}:
            refresh(device, full=True)


def online(device):
    return device.enabled and device.last_seen and device.last_seen > timezone.now() - timedelta(seconds=45)


def simulation_ready(device, address):
    """IPCSIM only accepts commands for a cabinet group whose Simulation answers
    on its Serial link; each group of six racks is one Simulation controller."""
    groups = device.simulation_groups
    return groups is None or (int(address)-1)//6+1 in groups


UNRESOLVED = ["confirmed", "failed", "cancelled"]
RACK_FAULTS = ("is_obstructed", "is_skewed", "is_overload_motor")


def settle_cabinet(cabinet):
    """Clear a latched command rejection (OPRSTT state -2) once the cabinet is verified at HOME.

    The Simulation keeps -2 until a later command completes. When every rack of
    the cabinet reports home, at rest and fault-free and no command is unresolved,
    the rejection no longer applies and the racks are ready again."""
    from .models import AuditLog, RackStatus
    from .permissions import source
    device = cabinet.device
    if not device or device.device_type != 'IPCSIM' or not simulation_ready(device, (cabinet.cabinet_index-1)*6+1):
        return 0
    if Operation.objects.filter(device=device).exclude(state__in=UNRESOLVED).exists():
        return 0
    rows = list(RackStatus.objects.select_for_update().filter(rack__cabinet=cabinet))
    if not rows or len(rows) != cabinet.rack_set.count():
        return 0
    home = lambda v: (v.get("displacement") == 0 and v.get("is_endpoint") == 1 and not v.get("movement_speed")
                      and not any(v.get(k) for k in RACK_FAULTS))
    if not all(home(row.values) for row in rows):
        return 0
    settled = [row for row in rows if row.values.get("state") == -2]
    for row in settled:
        row.values = {**row.values, "state": -1}
        row.save(update_fields=["values"])
    if settled:
        AuditLog.objects.create(actor=None, action="cabinet.settled", resource="cabinet", object_id=str(cabinet.pk),
                                source_type=source(cabinet.domain), after={"racks": [row.rack_id for row in settled]})
    return len(settled)


def settle_device(device):
    for cabinet in device.cabinet_set.all():
        settle_cabinet(cabinet)


def simulation_fault(device, address):
    """Fault context the IPCSIM reported for the cabinet group holding this rack."""
    group = (int(address)-1)//6+1
    return next((f for f in (device.simulation_faults or []) if f.get('cabinet_index') == group), None)


RECOVERY_ACTIONS = {'RESUME', 'ABORT', 'HOME', 'REQUEST_STATE'}


@transaction.atomic
def request_recovery(user, rack, data):
    """Queue a Simulation recovery for the rack's cabinet group; the edge re-validates it."""
    from .models import AuditLog
    from .permissions import require, source
    device = rack.cabinet.device
    require(user, 'cabinet.control', source(rack.cabinet.domain))
    action = data.get('action')
    if action not in RECOVERY_ACTIONS:
        raise ValueError('Unsupported recovery action')
    if not device or device.device_type != 'IPCSIM':
        raise ValueError('Recovery is only available for Simulation cabinets')
    if not online(device):
        raise ValueError('Device must be online to recover')
    group = (rack.address-1)//6+1
    payload = dict(cabinet_index=group, action=action,
                   expires_at=(timezone.now()+timedelta(seconds=30)).isoformat())
    if action != 'REQUEST_STATE':
        fault = simulation_fault(device, rack.address) or {}
        if action not in (fault.get('allowed_actions') or []):
            raise ValueError('Recovery action is not allowed in the current Simulation state')
        if data.get('fault_id') != fault.get('fault_id'):
            raise ValueError('Fault context changed; refresh before recovery')
        if action in {'RESUME', 'HOME'} and data.get('confirmed') is not True:
            raise ValueError('Confirm inspected sensors and reference before recovery')
        payload.update(fault_id=fault['fault_id'], confirmed=data.get('confirmed') is True)
    message = queue(device, 'command', 'command.recovery', payload)
    AuditLog.objects.create(actor=user, action='cabinet.recovery', resource='rack', object_id=str(rack.pk),
                            source_type=source(device.device_type), after={**payload, 'request_id': message['message_id']})
    return message['message_id']


def fail_operation(op, note, execution_state=None):
    """Resolve an unexecuted command as failed. Never changes inventory."""
    from .models import AuditLog
    from .permissions import source
    before = op.state
    if execution_state:
        op.execution_state = execution_state
    op.state, op.confirmation_note = 'failed', note
    op.execution_updated_at = timezone.now()
    op.save(update_fields=['state', 'execution_state', 'execution_updated_at', 'confirmation_note'])
    AuditLog.objects.create(actor=None, action='operation.auto_fail', resource='operation', object_id=str(op.pk),
                            source_type=source(op.device.device_type), before={'state': before},
                            after={'state': 'failed', 'execution_state': op.execution_state, 'note': note})
    queue(op.device, 'command', 'command.finalize', {'state': 'failed', 'command': command_payload(op)}, command_id=str(op.pk))
    settle_device(op.device)


RACK_COMMANDS = {'OPEN', 'CLOSE', 'VENTILATE', 'LIGHT'}
AUTO_CONFIRM_NOTE = 'Tự động ghi nhận hoàn tất: thiết bị báo lệnh đã chạy xong.'


def complete_command(op):
    """Resolve a rack command once the device reports it completed.

    OPEN/CLOSE/VENTILATE/LIGHT carry no inventory outcome, so waiting for an
    operator would only block the next command (e.g. the CLOSE sent after a
    confirmed receive/issue). Goods operations still wait for confirmation."""
    if op.kind not in RACK_COMMANDS or op.state != 'sent' or op.execution_state != 'completed':
        return False
    from .models import AuditLog
    from .permissions import source
    op.state, op.confirmation_note = 'confirmed', AUTO_CONFIRM_NOTE
    op.save(update_fields=['state', 'confirmation_note'])
    AuditLog.objects.create(actor=None, action='operation.auto_confirm', resource='operation', object_id=str(op.pk),
                            source_type=source(op.device.device_type), before={'state': 'sent'},
                            after={'state': 'confirmed', 'note': AUTO_CONFIRM_NOTE})
    queue(op.device, 'command', 'command.finalize', {'state': 'confirmed', 'command': command_payload(op)}, command_id=str(op.pk))
    settle_device(op.device)
    return True


TRANSACTION_HISTORY_LIMIT = 200
# Simulation goods movements wait, without a deadline, for the IPC operator to confirm.
APPROVAL_KINDS = {'PUT', 'PICK', 'ADJUST'}
AUTO_FAIL_NOTE = 'Tự động ghi nhận không thành công: quá thời gian chờ phản hồi từ IPC.'


def expire_operations():
    """Fail timed-out commands that surely never ran; mark the others uncertain.

    An uncertain command holds the IPC until a late result arrives or a person
    checks the rack and resolves it. Neither case changes inventory. A rack that
    reported completion or a fault keeps waiting for the operator.
    not_sent means the execute message was never handed to MQTT (the worker
    counts an attempt before every publish)."""
    from .models import AuditLog
    from .permissions import source
    cutoff = timezone.now() - timedelta(seconds=30)
    with transaction.atomic():
        for device in Device.objects.select_for_update().order_by('pk'):
            if any([complete_command(op) for op in Operation.objects.select_for_update().filter(
                    device=device, state='sent', execution_state='completed', kind__in=RACK_COMMANDS)]):
                refresh(device)
            ops = list(Operation.objects.select_for_update().select_related('rack').filter(
                device=device, state__in=['queued', 'sent', 'expired'], expires_at__lt=cutoff,
            ).exclude(execution_state__in=['completed', 'fault', 'awaiting_operator']))
            if not ops:
                continue
            ids = [str(op.pk) for op in ops]
            attempted = {str(pk) for pk in Outbox.objects.filter(device=device, body__message_type='command.execute',
                         body__command_id__in=ids, attempts__gt=0).values_list('body__command_id', flat=True)}
            for op in ops:
                if op.state == 'expired':
                    fail_operation(op, AUTO_FAIL_NOTE)
                elif op.state == 'queued' and str(op.pk) not in attempted:
                    Outbox.objects.filter(device=device, body__message_type='command.execute',
                                          body__command_id=str(op.pk)).update(acknowledged=True)
                    fail_operation(op, AUTO_FAIL_NOTE, 'not_sent')
                else:
                    # An unanswered execute message stays in the outbox: past its deadline the edge
                    # only reports what happened and never runs it.
                    before = {'state': op.state, 'execution_state': op.execution_state}
                    op.state, op.execution_state, op.execution_updated_at = 'uncertain', 'timeout', timezone.now()
                    op.save(update_fields=['state', 'execution_state', 'execution_updated_at'])
                    AuditLog.objects.create(actor=None, action='operation.uncertain', resource='operation', object_id=str(op.pk),
                                            source_type=source(device.device_type), before=before,
                                            after={'state': 'uncertain', 'execution_state': 'timeout'})
            refresh(device)


def command_payload(operation):
    action = operation.kind if operation.kind in {"OPEN", "CLOSE", "VENTILATE", "LIGHT"} else "OPEN"
    payload = {"operation_id": str(operation.pk), "rack_id": operation.rack_id,
               "address": operation.rack.address, "action": action, "expires_at": operation.expires_at.isoformat()}
    if operation.kind in APPROVAL_KINDS and operation.item_id:
        # Shown to the IPC operator, who confirms before anything reaches the Simulation.
        rack, item = operation.rack, operation.item
        payload.update(kind=operation.kind, details=dict(
            item_id=item.pk, item_code=item.code, item_name=item.name, unit=item.unit, quantity=operation.quantity,
            cabinet_index=rack.cabinet.cabinet_index, cabinet_name=rack.cabinet.name, rack_index=rack.rack_index,
            bin_code=operation.bin.code if operation.bin_id else None,
            requested_by=operation.requested_by.username if operation.requested_by_id else None))
    return payload


@transaction.atomic
def create_operation(user, data, permission=None):
    if not valid_id(data.get("request_key")):
        raise ValueError("request_key must be a unique identifier up to 64 characters")
    device = Device.objects.select_for_update().get(pk=data["device_id"])
    from .permissions import require, source
    # Only close_after_operation overrides the permission, for its own CLOSE.
    require(user, permission or ("cabinet.control" if data["kind"] in {"OPEN", "CLOSE", "VENTILATE", "LIGHT"} else "inventory.move"), source(device.device_type))
    # IPC commands are derived exclusively from validated business fields.
    # Reject nested/raw commands instead of accepting client-supplied routing.
    if set(data) - {'device_id', 'rack_id', 'kind', 'quantity', 'item_id', 'bin_id', 'request_key'}:
        raise ValueError('Unsupported operation fields')
    if data['kind'] in {'OPEN', 'CLOSE', 'VENTILATE', 'LIGHT'} and (
        data.get('item_id') is not None or data.get('bin_id') is not None or data.get('quantity', 0) != 0
    ):
        raise ValueError('Manual commands cannot carry inventory fields')
    if device.device_type == 'IPC' and data['kind'] in {'VENTILATE', 'LIGHT'}:
        raise ValueError(f"ESP32 does not support {data['kind']}; use a supported Simulation command")
    old = Operation.objects.filter(request_key=data["request_key"]).first()
    if old:
        if old.device_id != device.pk or old.kind != data["kind"] or old.rack_id != int(data["rack_id"]) or old.quantity != int(data.get("quantity", 0)) or old.item_id != data.get("item_id") or old.bin_id != data.get("bin_id"):
            raise ValueError("Idempotency key reused with different request")
        return old
    if not online(device) or device.acknowledged_revision != device.revision or device.revision == 0:
        raise ValueError("Device must be online and synchronized")
    if not device.serial_connected:
        raise ValueError('Device Serial connection is unavailable')
    from django.conf import settings
    if device.device_type == 'IPC' and not settings.HARDWARE_ENABLED:
        raise ValueError('Hardware integration is not implemented; IPC control is disabled')
    rack = Rack.objects.get(pk=data["rack_id"], cabinet__device=device, cabinet__domain=device.device_type)
    if rack.cabinet.configuration_status == "pending_simulator":
        raise ValueError("Simulator does not support this cabinet group yet")
    if not simulation_ready(device, rack.address):
        raise ValueError("Simulation for this cabinet group is not connected to the IPC")
    kind = data["kind"]
    if kind not in {"PUT", "PICK", "ADJUST", "OPEN", "CLOSE", "VENTILATE", "LIGHT"}:
        raise ValueError("Unsupported operation")
    if Operation.objects.filter(device=device).exclude(state__in=["confirmed", "failed", "cancelled"]).exists():
        raise ValueError("Resolve pending operation before sending another command")
    qty = data.get("quantity", 0)
    if type(qty) is not int:
        raise ValueError("Quantity must be an integer")
    if qty < 0 or (kind in {"PUT", "PICK"} and qty == 0):
        raise ValueError("Invalid quantity")
    item = bin_obj = None
    if kind in {"PUT", "PICK", "ADJUST"}:
        item = Item.objects.get(pk=data["item_id"], is_active=True)
        bin_obj = Bin.objects.get(pk=data["bin_id"], shelf__rack=rack)
        stock, _ = Stock.objects.get_or_create(item=item, bin=bin_obj)
        if kind == "PICK" and stock.quantity < qty:
            raise ValueError("Insufficient stock")
        total = Stock.objects.filter(bin=bin_obj).aggregate(n=Sum("quantity"))["n"] or 0
        increment = qty if kind == "PUT" else qty-stock.quantity if kind == "ADJUST" else -qty
        if bin_obj.capacity and total+increment > bin_obj.capacity:
            raise ValueError("Bin capacity exceeded")
    operation = Operation.objects.create(device=device, rack=rack, item=item, bin=bin_obj, kind=kind,
        quantity=qty, requested_by=user, request_key=data["request_key"], expires_at=timezone.now()+timedelta(seconds=30))
    queue(device, "command", "command.execute", command_payload(operation),
          command_id=str(operation.pk), revision=device.revision)
    import logging
    logging.getLogger(__name__).info('command.create device=%s command=%s rack=%s address=%s action=%s',
                                    device.pk, operation.pk, rack.pk, rack.address, kind)
    from .models import AuditLog
    AuditLog.objects.create(actor=user, action="command.create", resource="operation", object_id=str(operation.pk), source_type=source(device.device_type), after={"kind": kind})
    return operation


@transaction.atomic
def confirm_operation(user, operation_id, note, success=True):
    # Lock ordering is always devices -> operation -> stock, including reassignment.
    devices = list(Device.objects.select_for_update().order_by("pk"))
    op = Operation.objects.select_for_update().get(pk=operation_id)
    from .permissions import require, source
    require(user, "inventory.move" if op.item_id else "cabinet.control", source(op.device.device_type))
    if op.state in {"confirmed", "failed", "cancelled"}:
        if (op.state == "confirmed") != success:
            raise ValueError("Operation already resolved with another outcome")
        return op
    if not note.strip():
        raise ValueError("Record operator evidence of actual business outcome")
    if op.state not in {"sent", "uncertain", "expired"}:
        raise ValueError("Wait for device result or status reconciliation")
    if success and op.state == "expired":
        raise ValueError("Expired command did not execute")
    if success and op.item_id:
        stock = Stock.objects.select_for_update().get(item_id=op.item_id, bin_id=op.bin_id)
        delta = op.quantity if op.kind == "PUT" else -op.quantity if op.kind == "PICK" else op.quantity-stock.quantity
        if stock.quantity + delta < 0:
            raise ValueError("Insufficient stock")
        capacity = op.bin.capacity
        total = Stock.objects.filter(bin_id=op.bin_id).aggregate(n=Sum("quantity"))["n"] or 0
        if capacity and total + delta > capacity:
            raise ValueError("Bin capacity exceeded")
        stock.quantity += delta
        stock.save()
        Ledger.objects.create(operation=op, delta=delta, quantity_after=stock.quantity)
        from .models import InventoryTransaction
        InventoryTransaction.objects.create(operation=op, item=op.item, source_type=source(op.device.device_type),
            kind={'PUT':'INBOUND','PICK':'OUTBOUND','ADJUST':'ADJUST'}[op.kind], quantity=op.quantity,
            from_location=op.bin if op.kind=='PICK' else None, to_location=op.bin if op.kind!='PICK' else None,
            actor=user, note=note, request_key='operation-'+str(op.pk))
    op.state = "confirmed" if success else "failed"
    op.confirmed_by, op.confirmation_note = user, note
    op.save()
    from .models import AuditLog
    AuditLog.objects.create(actor=user, action="operation.confirm", resource="operation", object_id=str(op.pk), source_type=source(op.device.device_type), after={"state":op.state, "note":note})
    queue(op.device, "command", "command.finalize", {"state": op.state, "command": command_payload(op)}, command_id=str(op.pk))
    settle_device(op.device)
    for device in devices:
        refresh(device)
    return op


def confirm_from_edge(device, command_id, payload):
    """Goods outcome recorded by the IPC operator. Every refusal is a ValueError, so the edge gets ack.rejected."""
    from django.contrib.auth import get_user_model
    from django.core import signing
    from django.core.exceptions import PermissionDenied
    if payload["operation_id"] != command_id or type(payload["success"]) is not bool or not isinstance(payload["note"], str):
        raise ValueError("Invalid goods confirmation")
    try:
        grant = signing.Signer(salt="edge-offline-v1").unsign_object(payload["grant"])
    except signing.BadSignature:
        raise ValueError("Invalid operator grant") from None
    if (grant["device_id"] != device.pk or grant["user_id"] != payload["user_id"]
            or "inventory.move" not in grant["permissions"]):
        raise ValueError("Operator grant does not match the confirmation")
    op = Operation.objects.get(pk=command_id, device=device)
    if not op.item_id or op.execution_state != "completed":
        raise ValueError("Command has not completed on the device")
    user = get_user_model().objects.filter(pk=payload["user_id"], is_active=True).first()
    if not user:
        raise ValueError("Account is no longer active")
    try:
        return confirm_operation(user, op.pk, payload["note"], payload["success"])
    except Stock.DoesNotExist:
        raise ValueError("Stock record no longer exists") from None
    except PermissionDenied:
        raise ValueError("Account no longer has permission to confirm inventory") from None


@transaction.atomic
def close_after_operation(user, operation_id):
    """CLOSE the rack of a confirmed stock operation the user requested or confirmed.

    Storekeepers hold inventory.move but not cabinet.control, so this is their
    only way to close a rack: it is bound to their own PUT/PICK and
    rejected once any other command has reached the device since.
    """
    op = Operation.objects.select_related("device").get(pk=operation_id)
    from .permissions import require, source
    require(user, "inventory.move", source(op.device.device_type))
    if op.kind not in {"PUT", "PICK"} or op.state != "confirmed" or user.pk not in {op.requested_by_id, op.confirmed_by_id}:
        raise ValueError("Close the cabinet only after your own receive/issue operation is confirmed")
    data = dict(device_id=op.device_id, rack_id=op.rack_id, kind="CLOSE", request_key=f"close-{op.pk}")
    existing = Operation.objects.filter(request_key=data["request_key"]).first()
    if existing:
        return existing
    if Operation.objects.filter(device_id=op.device_id, created_at__gt=op.created_at).exists():
        raise ValueError("Another command was sent after this operation; close the cabinet from the devices page")
    close = create_operation(user, data, permission="inventory.move")
    from .models import AuditLog
    AuditLog.objects.create(actor=user, action="cabinet.command", resource="rack", object_id=str(op.rack_id),
                            source_type=source(op.device.device_type),
                            after={"operation_id": str(close.pk), "command": "CLOSE", "after_operation": str(op.pk)})
    return close
