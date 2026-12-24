"""Source-scoped server console API, reusing the existing inventory and MQTT services."""

from uuid import uuid4
from django.contrib.auth.models import User, Group
from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.db.models import Sum
from django.http import JsonResponse
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from .models import (
    Device,
    Cabinet,
    Rack,
    Bin,
    Stock,
    Item,
    Alarm,
    Operation,
    EnvironmentStatus,
    InventoryTransaction,
    AuditLog,
    SystemSetting,
)
from .location import location_fields
from .permissions import require, sources, source, SOURCE_DOMAIN, PERMISSIONS, allowed, ROLE_PERMISSIONS, account_role, business_role
from .roles import role_row, save_role
from .services import online, create_operation, simulation_ready, simulation_fault, request_recovery
from .stock import transact
from .views import api, body
from .monitoring import ENVIRONMENT_FIELDS, ENVIRONMENT_ALARM_PATTERN, ENVIRONMENT_LIMITS
from .simulation_slots import KEY as SIMULATION_COUNT_KEY, apply_count as apply_cabinet_count, visible


def values(qs, request):
    offset = int(request.GET.get("offset", 0))
    limit = int(request.GET.get("limit", 200))
    if offset < 0 or not 1 <= limit <= 1000:
        raise ValueError("offset must be nonnegative; limit must be 1..1000")
    return list(qs.values()[offset : offset + limit])


def display_records(records, kind):
    """Add human-readable labels to authorized read results; preserve raw fields."""
    actor_ids = {row.get('actor_id') for row in records if row.get('actor_id')}
    actors = dict(User.objects.filter(pk__in=actor_ids).values_list('pk', 'username'))
    for row in records:
        if row.get('actor_id'):
            row['actor'] = actors.get(row['actor_id'], '')
        elif kind == 'audit':
            row['actor'] = 'System'
        if kind == 'audit':
            row['object'] = (row.get('after') or {}).get('name') or (row.get('before') or {}).get('name') or f"{row.get('resource', '')} {row.get('object_id', '')}"
    if kind in ['environment', 'alarms']:
        thresholds = {key: limit for key, (limit, _) in ENVIRONMENT_LIMITS.items()} | {'smoke': 0}
        settings = dict(SystemSetting.objects.filter(key__in=['temperature_max', 'humidity_max']).values_list('key', 'value'))
        thresholds.update({key: settings[key + '_max'] for key in ['temperature', 'humidity'] if key + '_max' in settings})
        racks = {rack.pk: rack for rack in Rack.objects.filter(pk__in={row.get('rack_id') for row in records}).select_related('cabinet')}
        for row in records:
            # Current monitoring configuration; not a historical threshold.
            row['current_thresholds'] = thresholds
            rack = racks.get(row.get('rack_id'))
            if rack:
                row.update(location_fields(rack))
                row['cabinet_id'] = rack.cabinet_id
                row['location'] = f"{rack.cabinet.device_id or '—'} / {rack.cabinet.name} / {rack.name}"
    if kind == 'transactions':
        items = dict(Item.objects.filter(pk__in={row.get('item_id') for row in records}).values_list('pk', 'name'))
        ids = {row.get(key) for row in records for key in ['from_location_id', 'to_location_id'] if row.get(key)}
        locations = {b.pk: f"{b.shelf.rack.cabinet.device_id or '—'} / {b.shelf.rack.cabinet.name} / {b.shelf.rack.name} / {b.code}" for b in Bin.objects.filter(pk__in=ids).select_related('shelf__rack__cabinet')}
        for row in records:
            row['product'] = items.get(row.get('item_id'), '')
            row['location'] = ' → '.join(locations.get(row.get(key), '—') for key in ['from_location_id', 'to_location_id'] if row.get(key))
            # Persisted journal status, not an inference about device execution.
            row['result'] = 'Recorded'
    return records

def audit(user, action, resource, pk, scope="ALL", before=None, after=None):
    AuditLog.objects.create(
        actor=user,
        action=action,
        resource=resource,
        object_id=str(pk),
        source_type=scope,
        before=before or {},
        after=after or {},
    )


def location_row(b):
    c = b.shelf.rack.cabinet
    stocks = list(
        b.stock_set.filter(quantity__gt=0).values("item_id", "item__name", "quantity")
    )
    return dict(
        **location_fields(b.shelf.rack),
        id=b.pk,
        code=b.code,
        area=c.area,
        cabinet_id=c.pk,
        cabinet=c.name,
        rack_id=b.shelf.rack_id,
        rack=b.shelf.rack.name,
        shelf_id=b.shelf_id,
        shelf=b.shelf.code,
        ipc_id=c.device_id,
        source_type=source(c.domain),
        capacity=b.capacity,
        status="reserved" if b.reserved else "occupied" if stocks else "empty",
        goods=stocks,
    )


def rack_row(r):
    status = getattr(r, "rackstatus", None)
    return dict(
        **location_fields(r),
        id=r.pk,
        cabinet_id=r.cabinet_id,
        cabinet=r.cabinet.name,
        ipc_id=r.cabinet.device_id,
        name=r.name,
        address=r.address,
        source_type=source(r.cabinet.domain),
        online=bool(r.cabinet.device and online(r.cabinet.device)),
        serial_connected=bool(r.cabinet.device and r.cabinet.device.serial_connected),
        synchronized=bool(r.cabinet.device and r.cabinet.device.revision > 0 and r.cabinet.device.revision == r.cabinet.device.acknowledged_revision),
        configuration_status=r.cabinet.configuration_status,
        simulation_connected=bool(r.cabinet.device and simulation_ready(r.cabinet.device, r.address)),
        simulation_fault=r.cabinet.device and simulation_fault(r.cabinet.device, r.address),
        last_update=status.updated_at if status else None,
        **(status.values if status else {})
    )


@api()
def console(request, resource, pk=None):
    method = request.method
    data = body(request) if method in ["POST", "PATCH", "DELETE"] else {}
    if method not in ["GET", "POST", "PATCH", "DELETE"]:
        return JsonResponse({"error": "Method not allowed"}, status=405)
    permission = {
        "dashboard": "dashboard.view",
        "ipcs": "ipc.view",
        "cabinet-groups": "cabinet.view",
        "rack-status": "cabinet.view",
        "environment": "environment.view",
        "alarms": "alarm.view",
        "goods": "inventory.view",
        "storage-locations": "inventory.view",
        "inventory-transactions": "inventory.view",
        "audit-logs": "audit.view",
    }.get(resource)
    scopes = sources(request, permission) if permission and method == "GET" else []
    domains = [SOURCE_DOMAIN[s] for s in scopes]
    technical = any(allowed(request.user, 'ipc.view', s) for s in scopes)
    if resource == "dashboard" and method == "GET":
        devices = Device.objects.filter(device_type__in=domains)
        racks = visible(Rack.objects.filter(cabinet__domain__in=domains), "cabinet__").select_related(
            "cabinet__device", "rackstatus"
        )
        return JsonResponse(
            dict(
                ipcs=devices.count(),
                online=sum(bool(online(d)) for d in devices),
                cabinet_groups=visible(Cabinet.objects.filter(domain__in=domains)).count(),
                racks=racks.count(),
                active_alarms=Alarm.objects.filter(
                    source_type__in=scopes, active=True
                ).filter(**({} if technical else {'code__iregex': ENVIRONMENT_ALARM_PATTERN})).count(),
                quantity=(Stock.objects.filter(
                    bin__shelf__rack__cabinet__domain__in=domains
                ).aggregate(n=Sum("quantity"))["n"]
                or 0) if len(domains) == 1 and allowed(request.user, 'inventory.view', scopes[0]) else None,
                quantity_by_source={scope: Stock.objects.filter(bin__shelf__rack__cabinet__domain=SOURCE_DOMAIN[scope]).aggregate(n=Sum('quantity'))['n'] or 0 for scope in scopes if allowed(request.user, 'inventory.view', scope)},
                environment=[rack_row(r) if technical else {
                    'id': r.pk, 'cabinet_id': r.cabinet_id, 'ipc_id': r.cabinet.device_id,
                    'source_type': source(r.cabinet.domain),
                    **{k: v for k, v in (getattr(r, 'rackstatus', None).values if getattr(r, 'rackstatus', None) else {}).items() if k in ENVIRONMENT_FIELDS},
                } for r in racks[:200]],
            )
        )
    if resource == "ipcs":
        if method == "GET":
            from .overview import pending_sync_for_device
            rows = Device.objects.filter(device_type__in=domains).order_by(
                "device_type", "pk"
            )
            if pk:
                rows = rows.filter(pk=pk)
            return JsonResponse(
                [
                    dict(
                        id=d.pk,
                        name=d.name,
                        source_type=source(d.device_type),
                        enabled=d.enabled,
                        online=bool(online(d)),
                        mqtt_connected=bool(online(d)),
                        serial_connected=d.serial_connected and bool(online(d)),
                        last_seen=d.last_seen,
                        last_sync=d.last_sync,
                        synchronized=d.revision > 0
                        and d.revision == d.acknowledged_revision,
                        cabinet_group_count=visible(d.cabinet_set.all()).count(),
                        simulation_groups=d.simulation_groups if d.device_type == 'IPCSIM' and online(d) else None,
                        cabinet_groups=list(visible(d.cabinet_set.all()).values("id", "name", "code")),
                        racks=visible(Rack.objects.filter(cabinet__device=d), "cabinet__").count(),
                        active_errors=(Alarm.objects.filter(device=d, active=True).count()
                                       if allowed(request.user, 'alarm.view', source(d.device_type)) else None),
                        pending_sync=(pending_sync_for_device(d)
                                      if allowed(request.user, 'inventory.view', source(d.device_type)) else None),
                    )
                    for d in rows
                ],
                safe=False,
            )
        from .views import devices

        scope = (
            data.get("source_type")
            if method == "POST"
            else source(Device.objects.get(pk=data["device_id"]).device_type)
        )
        require(request.user, "ipc.manage", scope)
        if method == "POST":
            data["device_type"] = SOURCE_DOMAIN[scope]
        import json

        request._body = json.dumps(data).encode()
        return devices.__wrapped__(request)
    if resource in ["cabinet-groups", "rack-status"] and method == "GET":
        if resource == "cabinet-groups":
            rows = visible(Cabinet.objects.filter(domain__in=domains)).order_by("domain", "code")
            if request.GET.get("ipc_id"):
                rows = rows.filter(device_id=request.GET["ipc_id"])
            return JsonResponse(
                [
                    dict(
                        id=c.pk,
                        name=c.name,
                        code=c.code,
                        cabinet_index=c.cabinet_index, device_code=c.device_id, device_type=source(c.domain),
                        area=c.area,
                        ipc_id=c.device_id,
                        source_type=source(c.domain),
                        configuration_status=c.configuration_status,
                        racks=c.rack_set.count(),
                        simulation_fault=c.device and simulation_fault(c.device, (c.cabinet_index-1)*6+1),
                    )
                    for c in rows
                ],
                safe=False,
            )
        rows = (
            visible(Rack.objects.filter(cabinet__domain__in=domains), "cabinet__")
            .select_related("cabinet__device", "rackstatus")
            .order_by("cabinet__domain", "address")
        )
        if request.GET.get("cabinet_id"):
            rows = rows.filter(cabinet_id=request.GET["cabinet_id"])
        if request.GET.get("ipc_id"):
            rows = rows.filter(cabinet__device_id=request.GET["ipc_id"])
        # Fault diagnosis inputs: active alarms per rack and the unresolved command per IPC.
        alarms = {}
        for a in Alarm.objects.filter(rack__in=rows, active=True).order_by("-created_at"):
            if allowed(request.user, "alarm.view", a.source_type):
                alarms.setdefault(a.rack_id, []).append(dict(
                    id=a.pk, code=a.code, severity=a.severity, created_at=a.created_at,
                    acknowledged=bool(a.acknowledged_at)))
        pending = {}
        for op in Operation.objects.filter(device_id__in={r.cabinet.device_id for r in rows}).exclude(
                state__in=["confirmed", "failed", "cancelled"]).select_related("rack__cabinet").order_by("created_at"):
            pending.setdefault(op.device_id, dict(id=str(op.pk), kind=op.kind, state=op.state, rack_id=op.rack_id,
                                                  rack=op.rack.name, cabinet=op.rack.cabinet.name,
                                                  execution_state=op.execution_state, created_at=op.created_at))
        return JsonResponse([dict(rack_row(r), active_alarms=alarms.get(r.pk, []),
                                  pending_operation=pending.get(r.cabinet.device_id)) for r in rows], safe=False)
    if resource == "commands" and method == "POST":
        rack = Rack.objects.select_related("cabinet").get(pk=pk)
        scope = source(rack.cabinet.domain)
        require(request.user, "cabinet.control", scope)
        if data["command"] not in ["OPEN", "CLOSE", "VENTILATE"]:
            raise ValueError("Unsupported command")
        with transaction.atomic():
            op = create_operation(
                request.user,
                dict(
                    device_id=rack.cabinet.device_id,
                    rack_id=rack.pk,
                    kind=data["command"],
                    request_key=data.get("request_key", str(uuid4())),
                ),
            )
            audit(
                request.user,
                "cabinet.command",
                "rack",
                pk,
                scope,
                after={"operation_id": str(op.pk), "command": op.kind},
            )
        return JsonResponse({"id": str(op.pk), "state": op.state}, status=201)
    if resource == "recovery" and method == "POST":
        rack = Rack.objects.select_related("cabinet__device").get(pk=pk)
        request_id = request_recovery(request.user, rack, data)
        return JsonResponse({"request_id": request_id, "state": "queued"}, status=202)
    if resource == "environment" and method == "GET":
        rows = EnvironmentStatus.objects.filter(source_type__in=scopes).order_by(
            "-created_at"
        )
        for key, field in [
            ("ipc_id", "device_id"),
            ("cabinet_id", "rack__cabinet_id"),
            ("rack_id", "rack_id"),
        ]:
            if request.GET.get(key):
                rows = rows.filter(**{field: request.GET[key]})
        for key, lookup in [("from", "created_at__gte"), ("to", "created_at__lte")]:
            if request.GET.get(key):
                date = parse_datetime(request.GET[key])
                if not date or timezone.is_naive(date):
                    raise ValueError("Use ISO timestamp with timezone")
                rows = rows.filter(**{lookup: date})
        records = display_records(values(rows, request), "environment")
        for row in records:
            row['values'] = {k: v for k, v in row['values'].items() if k in ENVIRONMENT_FIELDS}
        return JsonResponse(records, safe=False)
    if resource == "alarms":
        if method == "GET":
            rows = Alarm.objects.filter(source_type__in=scopes).order_by(
                "source_type", "-active", "-created_at"
            )
            if not technical:
                rows = rows.filter(code__iregex=ENVIRONMENT_ALARM_PATTERN)
            if request.GET.get("active") in ["true", "false"]:
                rows = rows.filter(active=request.GET["active"] == "true")
            return JsonResponse(display_records(values(rows, request), "alarms"), safe=False)
        if method == "POST" and pk:
            with transaction.atomic():
                alarm = Alarm.objects.select_for_update().get(pk=pk)
                require(request.user, "alarm.acknowledge", alarm.source_type)
                if not alarm.acknowledged_at:
                    alarm.acknowledged_at, alarm.acknowledged_by = (
                        timezone.now(),
                        request.user,
                    )
                    alarm.save()
                    audit(
                        request.user,
                        "alarm.acknowledge",
                        "alarm",
                        pk,
                        alarm.source_type,
                    )
            return JsonResponse({"id": alarm.pk, "acknowledged": True})
    if resource == "goods":
        if method == "GET":
            result = []
            for item in Item.objects.select_related("category").order_by("code"):
                stocks = item.stock_set.filter(
                    bin__shelf__rack__cabinet__domain__in=domains
                )
                result.append(
                    dict(
                        id=item.pk,
                        code=item.code,
                        name=item.name,
                        unit=item.unit,
                        category_id=item.category_id,
                        category=item.category.name if item.category_id else "",
                        status="active" if item.is_active else "inactive",
                        quantity=sum(s.quantity for s in stocks) if len(domains) == 1 else None,
                        quantity_by_source={scope: sum(s.quantity for s in stocks if source(s.bin.shelf.rack.cabinet.domain) == scope) for scope in scopes},
                        locations=[
                            dict(
                                location_id=s.bin_id,
                                quantity=s.quantity,
                                source_type=source(s.bin.shelf.rack.cabinet.domain),
                            )
                            for s in stocks
                        ],
                    )
                )
            return JsonResponse(result, safe=False)
        # Catalog is shared, so changes require ALL scope.
        require(
            request.user,
            {
                "POST": "inventory.create",
                "PATCH": "inventory.update",
                "DELETE": "inventory.delete",
            }[method],
        )
        from .views import resources

        return resources.__wrapped__(request, "items")
    if resource == "storage-locations":
        if method == "GET":
            rows = (
                Bin.objects.filter(shelf__rack__cabinet__domain__in=domains)
                .select_related("shelf__rack__cabinet")
                .order_by(
                    "shelf__rack__cabinet__domain", "shelf__rack_id", "shelf_id", "code"
                )
            )
            return JsonResponse([location_row(b) for b in rows], safe=False)
        if method == "PATCH":
            with transaction.atomic():
                list(Device.objects.select_for_update().order_by("pk"))
                b = Bin.objects.select_for_update().get(pk=data["id"])
                scope = source(b.shelf.rack.cabinet.domain)
                require(request.user, "inventory.update", scope)
                if type(data.get("reserved")) is not bool:
                    raise ValueError("reserved must be boolean")
                before = {"reserved": b.reserved}
                b.reserved = data["reserved"]
                b.save(update_fields=["reserved"])
                audit(
                    request.user,
                    "location.reserve",
                    "bin",
                    b.pk,
                    scope,
                    before,
                    {"reserved": b.reserved},
                )
            return JsonResponse(location_row(b))
    if resource == "inventory-transactions":
        if method == "GET":
            return JsonResponse(
                display_records(values(
                    InventoryTransaction.objects.filter(
                        source_type__in=scopes
                    ).order_by("-pk"),
                    request,
                ), "transactions"),
                safe=False,
            )
        if method == "POST":
            entry = transact(request.user, data)
            return JsonResponse({"id": entry.pk}, status=201)
    if resource == "audit-logs" and method == "GET":
        rows = AuditLog.objects.filter(source_type__in=scopes + (["ALL"] if len(scopes) == 2 else []))
        if request.GET.get('resource'):
            rows = rows.filter(resource=request.GET['resource'])
        if request.GET.get('object_id'):
            rows = rows.filter(object_id=request.GET['object_id'])
        return JsonResponse(display_records(values(rows.order_by('-pk'), request), 'audit'), safe=False)
    if resource in ["users", "roles", "permissions", "settings"]:
        if not (
            resource == "roles"
            and method == "GET"
            and allowed(request.user, "user.manage", "ALL")
        ):
            require(
                request.user,
                {
                    "users": "user.view" if method == "GET" else "user.manage",
                    "roles": "role.manage",
                    "permissions": "role.manage",
                    "settings": "system.manage",
                }[resource],
            )
        if method == "GET":
            if resource == "permissions":
                if request.GET.get('editor') == '1':
                    from .roles import REQUIRED_PERMISSIONS
                    return JsonResponse({'permissions': PERMISSIONS,
                        'business_roles': {k: sorted(v) for k, v in ROLE_PERMISSIONS.items() if k != 'Admin'},
                        'required': sorted(REQUIRED_PERMISSIONS)})
                return JsonResponse(PERMISSIONS, safe=False)
            if resource == "users":
                return JsonResponse(
                    [
                        dict(
                            id=u.pk,
                            username=u.username,
                            email=u.email,
                            is_active=u.is_active,
                            last_login=u.last_login,
                            role=account_role(u),
                            role_names=[group.name for group in u.groups.all()] or ([account_role(u)] if account_role(u) else []),
                            roles=[group.pk for group in u.groups.all()],
                        )
                        for u in User.objects.prefetch_related("groups").order_by("pk")
                    ],
                    safe=False,
                )
            if resource == "roles":
                return JsonResponse(
                    [
                        role_row(g)
                        for g in Group.objects.all().order_by("pk") if business_role(g)
                    ],
                    safe=False,
                )
            return JsonResponse(
                {key + '_max': limit for key, (limit, _) in ENVIRONMENT_LIMITS.items()} | {SIMULATION_COUNT_KEY: None}
                | dict(SystemSetting.objects.values_list("key", "value"))
            )
        if resource == 'users' and method in {'POST', 'PATCH', 'DELETE'}:
            from .accounts import save_account
            return JsonResponse(save_account(request.user, data, method, validate_only=request.GET.get('validate') == '1'), status=201 if method == 'POST' else 200)
        if method not in ["POST", "PATCH"]:
            return JsonResponse({"error": "Method not allowed"}, status=405)
        if resource == 'roles':
            return JsonResponse(save_role(request.user, data, method), status=201 if method == 'POST' else 200)
        if resource == 'settings' and data.get('key') == SIMULATION_COUNT_KEY:
            result = apply_cabinet_count(request.user, data.get('value'), data.get('password'))
            audit(request.user, method.lower(), resource, SIMULATION_COUNT_KEY,
                  before={'value': result['before']}, after=result)
            return JsonResponse(result)
        with transaction.atomic():
            if resource == "settings":
                import math

                if (
                    data.get("key") not in ["temperature_max", "humidity_max"]
                    or type(data.get("value")) not in [int, float]
                    or not math.isfinite(data["value"])
                ):
                    raise ValueError("Invalid threshold")
                if (
                    not 0
                    <= data["value"]
                    <= (100 if data["key"] == "humidity_max" else 200)
                ):
                    raise ValueError("Threshold outside allowed range")
                old = SystemSetting.objects.filter(pk=data["key"]).first()
                before = {"value": old.value} if old else {}
                obj, _ = SystemSetting.objects.update_or_create(
                    key=data["key"], defaults={"value": data["value"]}
                )
                after = data
            else:
                return JsonResponse({"error": "Method not allowed"}, status=405)
            audit(
                request.user,
                method.lower(),
                resource,
                obj.pk,
                before=before,
                after=after,
            )
        return JsonResponse({"id": obj.pk}, status=201 if method == "POST" else 200)
    return JsonResponse({"error": "Method not allowed"}, status=405)
