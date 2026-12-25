import logging
import os
import time
import threading
from datetime import timedelta
from django.db import transaction, close_old_connections, DatabaseError
from django.utils import timezone
from ipc_core.protocol import decode, encode, validate, topic
from .models import Device, Receipt, RuntimeEvent, Operation, Outbox
from .services import queue, full_snapshot, expire_operations

log = logging.getLogger(__name__)


@transaction.atomic
def receive(route, raw):
    parts = route.split("/")
    if len(parts) != 5:
        raise ValueError("Invalid route")
    message = decode(raw)
    if message.get("message_type") == "events.operation_confirm":
        # confirm_operation locks every device in pk order; taking this one first could deadlock.
        list(Device.objects.select_for_update().order_by("pk"))
    device = Device.objects.select_for_update().get(pk=parts[2], enabled=True)
    validate(route, message, device.pk, device.device_type, "up")
    kind, payload = message["message_type"], message["payload"]
    if kind == 'status.hello':
        from .services import refresh
        refresh(device)
        queue(device, 'status', 'status.ready', {'nonce': payload['nonce'], 'revision': device.revision})
        return
    if kind == 'events.transaction':
        from .offline import replay
        result = replay(device, payload)
        Outbox.objects.filter(device=device, body__message_type='ack.transaction',
                              body__correlation_id=payload['transaction_id'], acknowledged=False).update(acknowledged=True)
        queue(device, 'ack', 'ack.transaction', result, correlation_id=payload['transaction_id'])
        return
    if kind == "ack.command":
        Outbox.objects.filter(pk=message["correlation_id"], device=device,
            body__message_type="command.finalize").update(acknowledged=True)
        return
    if kind == "ack.applied":
        out = Outbox.objects.filter(pk=message["correlation_id"], device=device).first()
        if out and out.channel == "sync":
            if message.get("dataset_id") != device.pk or message.get("revision") != out.body["revision"]:
                raise ValueError("Sync ACK does not match transfer")
            Outbox.objects.filter(device=device, channel="sync", body__revision__lte=message["revision"]).update(acknowledged=True)
            device.acknowledged_revision = max(device.acknowledged_revision, message["revision"])
            device.last_sync = timezone.now()
            device.save(update_fields=["acknowledged_revision", "last_sync"])
        return
    seen = Receipt.objects.filter(device=device, message_id=message["message_id"]).exists()
    if not seen:
        if kind == "status.heartbeat":
            # Stale queued heartbeats must not grant a new online lease.
            from datetime import datetime
            age = (timezone.now()-datetime.fromisoformat(message["timestamp"])).total_seconds()
            if -10 <= age <= 45:
                device.last_seen = timezone.now()
                device.serial_connected = payload.get('serial_connected') is True
                groups = payload.get('simulation_groups')
                device.simulation_groups = (sorted({g for g in groups if type(g) is int})
                                            if isinstance(groups, list) else None)
                faults = payload.get('simulation_faults')
                device.simulation_faults = ([f for f in faults if isinstance(f, dict) and type(f.get('cabinet_index')) is int][:64]
                                            if isinstance(faults, list) else None)
                device.save(update_fields=["last_seen", "serial_connected", "simulation_groups", "simulation_faults"])
                queue(device, "status", "status.lease", {"expires_at": (timezone.now()+timedelta(seconds=35)).isoformat(), "revision": device.revision})
        elif kind in {"sync.request", "sync.error"}:
            if message.get("dataset_id") != device.pk:
                raise ValueError("Unauthorized dataset")
            if payload.get('offline_protocol') == 1 and kind == 'sync.request':
                requested = message.get('revision', 0)
                if requested == device.revision:
                    queue(device, 'status', 'status.reconciled', {'revision': device.revision}, correlation_id=message['message_id'])
                else:
                    deltas = list(Outbox.objects.filter(device=device, channel='sync', body__message_type='sync.delta',
                                                       body__revision__gt=requested).order_by('body__revision'))
                    cursor, chain = requested, []
                    for delta in deltas:
                        if delta.body['payload']['base_revision'] == cursor:
                            chain.append(delta.pk)
                            cursor = delta.body['revision']
                    if cursor == device.revision and chain and requested >= payload.get('minimum_revision', 0):
                        Outbox.objects.filter(pk__in=chain).update(acknowledged=False, sent_at=None)
                    else:
                        Outbox.objects.filter(device=device, channel='sync', acknowledged=False).update(acknowledged=True)
                        full_snapshot(device)
            else:
                Outbox.objects.filter(device=device, channel="sync", acknowledged=False).update(acknowledged=True)
                full_snapshot(device)
        elif kind == "events.command_result":
            op = Operation.objects.select_for_update().get(pk=message["command_id"], device=device)
            state = payload["state"]
            execution = payload.get('execution_state')
            if execution is not None:
                from .services import command_payload
                expected = command_payload(op)
                if (execution not in {'moving', 'completed', 'fault'}
                    or payload.get('address') != expected['address'] or payload.get('action') != expected['action']
                    or payload.get('cabinet_index') != (expected['address']-1)//6+1 or state != 'sent'):
                    raise ValueError('Execution result does not match assigned command')
            if state not in {"sent", "uncertain", "expired", "confirmed", "failed", "awaiting_approval"}:
                raise ValueError("Invalid device operation state")
            if state in {"confirmed", "failed"} and op.state != state:
                raise ValueError("Device cannot confirm official inventory")
            if state == 'awaiting_approval':
                # The IPC holds the command until its operator confirms; nothing reached Serial yet.
                unanswered = op.execution_state == 'timeout' and Outbox.objects.filter(device=device, acknowledged=False,
                    body__message_type='command.execute', body__command_id=str(op.pk)).exists()
                if op.state == 'queued' and op.execution_state == 'awaiting_device' or op.state == 'uncertain' and unanswered:
                    op.state, op.execution_state, op.execution_updated_at = 'queued', 'awaiting_operator', timezone.now()
                    op.save(update_fields=['state', 'execution_state', 'execution_updated_at'])
            elif op.state == "queued" or (op.state == "uncertain" and state in {"sent", "expired"}):
                op.state = state
                if op.execution_state == 'awaiting_operator' or op.execution_state == 'timeout' and state == 'sent':
                    # The response window starts when the operator releases the command, or on late progress.
                    op.expires_at = timezone.now() + timedelta(seconds=30)
                    op.save(update_fields=['expires_at'])
                if op.execution_state in {'awaiting_device', 'awaiting_operator', 'timeout'}:
                    op.execution_state = 'sent_to_serial' if state == 'sent' else state
                    op.execution_updated_at = timezone.now()
                op.save(update_fields=["state", "execution_state", "execution_updated_at"])
            if execution and op.state not in {'confirmed', 'failed', 'cancelled'} and op.execution_state != 'completed':
                op.execution_state, op.execution_updated_at = execution, timezone.now()
                op.save(update_fields=['execution_state', 'execution_updated_at'])
            from .services import complete_command, refresh
            if complete_command(op):
                refresh(device)
            # The edge rejected the command before any Serial write: proof of no
            # execution, so release the IPC immediately instead of waiting for expiry.
            if state == 'expired' and payload.get('not_executed') is True and op.state == 'expired':
                from .services import fail_operation, refresh
                fail_operation(op, 'Tự động ghi nhận không thành công: IPC từ chối lệnh trước khi gửi Serial. '
                               + str(payload.get('error', '')), 'rejected')
                refresh(device)
            RuntimeEvent.objects.create(device=device, message_id=message['message_id'], payload={**payload, 'command_id': str(op.pk)})
            log.info('command.result device=%s command=%s state=%s execution=%s', device.pk, op.pk, state, op.execution_state)
            Outbox.objects.filter(device=device, channel="command", body__message_type="command.execute", body__command_id=str(op.pk)).update(acknowledged=True)
        elif kind == "events.operation_confirm":
            from .services import confirm_from_edge
            confirm_from_edge(device, message["command_id"], payload)
        elif kind in {"telemetry.sample", "events.serial"}:
            address = payload.get("rack_id")
            if address is not None and not device.cabinet_set.filter(rack__address=address).exists():
                raise ValueError("Telemetry rack outside assignment")
            RuntimeEvent.objects.create(device=device, message_id=message["message_id"], payload=payload)
            from .monitoring import ingest
            ingest(device, payload, message["timestamp"])
            # The ESP32 reports events.command_result: a rack position never proves its command succeeded.
            # Legacy Simulation Serial has no command_id. Correlate conservatively only after a
            # matching moving state, never from initial/idle endpoint snapshots.
            from datetime import datetime
            operation = None if device.device_type == 'IPC' else Operation.objects.filter(device=device, rack__address=address,
                state__in=['queued', 'sent', 'uncertain']).select_related('rack').first()
            if operation and datetime.fromisoformat(message['timestamp']) >= operation.created_at:
                expected = {'OPEN': 1, 'CLOSE': 2, 'VENTILATE': 3, 'LIGHT': 0}.get(operation.kind, 1)
                faults = any(payload.get(k) for k in ('is_obstructed', 'is_skewed', 'is_overload_motor'))
                execution = operation.execution_state
                if faults or payload.get('state') == -2:
                    # -2: the Simulation rejected the command or the movement failed.
                    execution = 'fault'
                elif payload.get('state') == expected and execution != 'completed':
                    execution = 'completed' if expected == 0 else 'moving'
                elif execution == 'moving' and payload.get('state') == -1 and payload.get('is_endpoint') == 1:
                    position = payload.get('displacement')
                    if (expected == 1 and isinstance(position, (float, int)) and position > 0) or (expected in (2, 3) and position == 0):
                        execution = 'completed'
                if execution != operation.execution_state:
                    operation.execution_state = execution
                    operation.execution_updated_at = timezone.now()
                    operation.save(update_fields=['execution_state', 'execution_updated_at'])
                    from .services import complete_command, refresh
                    if complete_command(operation):
                        refresh(device)
            if address is not None:
                from .services import settle_cabinet
                for cabinet in device.cabinet_set.filter(rack__address=address):
                    settle_cabinet(cabinet)
        else:
            raise ValueError("Unsupported message")
        Receipt.objects.create(device=device, message_id=message["message_id"])
    queue(device, "ack", "ack.received", {}, correlation_id=message["message_id"])


def run_worker(stop=None):
    import paho.mqtt.client as mqtt
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=os.environ.get("MQTT_SERVER_CLIENT_ID", "inventory-server"),
                         clean_session=False, manual_ack=True)
    client.username_pw_set(os.environ["MQTT_USERNAME"], os.environ["MQTT_PASSWORD"])
    if os.environ.get("MQTT_TLS", "1") == "1":
        client.tls_set(ca_certs=os.environ.get("MQTT_CA") or None)
    client.reconnect_delay_set(1, 30)
    client.max_inflight_messages_set(100)  # one outbox batch
    reconnect_needed = threading.Event()
    def connected(c, userdata, flags, reason, properties):
        if not reason.is_failure:
            c.subscribe("inventory/v1/+/up/+", qos=1)
    def incoming(c, userdata, msg):
        close_old_connections()
        try:
            receive(msg.topic, msg.payload)
        except (ValueError, KeyError, TypeError, Device.DoesNotExist, Operation.DoesNotExist) as exc:
            log.exception("Rejected MQTT packet")
            # Only valid envelopes with registered device identity receive a
            # rejection, keeping revoked-scope telemetry from blocking the outbox.
            try:
                device = Device.objects.get(pk=msg.topic.split("/")[2], enabled=True)
                rejected = decode(msg.payload)
                validate(msg.topic, rejected, device.pk, device.device_type, "up")
                with transaction.atomic():
                    queue(device, "ack", "ack.rejected", {"reason": str(exc)}, correlation_id=rejected["message_id"])
            except (ValueError, KeyError, TypeError, IndexError, Device.DoesNotExist):
                pass
        except Exception:
            log.exception("Database/processing failure; retry after reconnect")
            reconnect_needed.set()
            c.disconnect()
            return
        finally:
            close_old_connections()
        c.ack(msg.mid, msg.qos)
    client.on_connect, client.on_message = connected, incoming
    client.connect_async(os.environ["MQTT_HOST"], int(os.environ.get("MQTT_PORT", "8883")), keepalive=20)
    client.loop_start()
    try:
        while stop is None or not stop.is_set():
            close_old_connections()
            if reconnect_needed.is_set():
                try:
                    client.loop_stop()
                    client.reconnect()
                    client.loop_start()
                    reconnect_needed.clear()
                except OSError:
                    log.exception("Reconnect failed; retrying")
            if not client.is_connected():
                time.sleep(1)
                continue
            cutoff = timezone.now()-timedelta(seconds=5)
            from django.db.models import F, Q, Case, When, Value, IntegerField
            try:
                expire_operations()
                rows = list(Outbox.objects.filter(acknowledged=False, device__enabled=True)
                    .filter(Q(sent_at=None)|Q(sent_at__lt=cutoff))
                    .annotate(priority=Case(When(channel='status', then=Value(0)),
                        When(channel='command', then=Value(1)), When(channel='sync', then=Value(2)),
                        When(body__message_type='ack.transaction', then=Value(0)),
                        default=Value(3), output_field=IntegerField()))
                    .order_by('priority', 'sent_at', 'id').select_related("device")[:100])
            except DatabaseError:
                log.exception("Database unavailable; retaining outbox and retrying")
                time.sleep(2)
                continue
            # PUBACKs share the network thread with incoming telemetry: send the
            # whole batch first, then wait, instead of one round trip per message.
            batch = []
            for out in rows:
                try:
                    # A command may reach the edge without a PUBACK. Persist the
                    # attempt first so expiry never treats it as unsent.
                    Outbox.objects.filter(pk=out.pk).update(attempts=F('attempts')+1)
                    batch.append((out, client.publish(topic(out.device_id, "down", out.channel), encode(out.body), qos=1)))
                except Exception:
                    log.exception("Outbox publish failed; retrying")
                    break
            deadline = time.monotonic()+3
            for out, info in batch:
                try:
                    info.wait_for_publish(timeout=max(0, deadline-time.monotonic()))
                    if info.is_published():
                        if out.body['message_type'] == 'command.execute':
                            log.info('command.publish device=%s command=%s attempt=%s', out.device_id, out.body['command_id'], out.attempts+1)
                        update = {"sent_at": timezone.now()}
                        # Recovery requests are not retried: the edge has no
                        # command journal for them and re-validates the fault.
                        if out.channel in {"ack", "status"} or out.body['message_type'] == 'command.recovery':
                            update["acknowledged"] = True
                        # An application ACK may race ahead of this PUBACK update.
                        # Never reset an already acknowledged durable message.
                        Outbox.objects.filter(pk=out.pk).update(**update)
                except Exception:
                    log.exception("Outbox publish failed; retrying")
                    break
            time.sleep(1)
    finally:
        client.disconnect()
        client.loop_stop()
        from django.db import connections
        connections.close_all()
        import gc
        gc.collect()  # frees the connection of the stopped network thread
