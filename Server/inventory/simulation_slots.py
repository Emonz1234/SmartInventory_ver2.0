"""Admin-configured number of Simulation cabinets.

Cabinet ``SIM-Cnn`` (n = 1..22) keeps its 6 racks at the unchanged Serial addresses
(n-1)*6+1..n*6, i.e. Simulation group n. ``SIMULATION_OWNERS`` is the single rule that
says which IPCSIM device serves which contiguous range of cabinets/groups.
Server only registers devices; an IPCSIM process connects to its range when it is started.
"""
from django.contrib.auth import get_user_model
from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.db.models import Q
from .models import Device, Cabinet, Rack, Operation, SystemSetting
from .permissions import account_role

KEY = 'simulation_cabinet_count'
MAX_CABINETS = 22
RACKS_PER_CABINET = 6
RESOLVED = ['confirmed', 'failed', 'cancelled']
# Cabinet index n == Simulation group n; addresses follow from it and never change.
SIMULATION_OWNERS = (
    ('IPCSIM01', range(1, 12)),   # SIM-C01..C11, groups 1-11, addresses 1-66
    ('IPCSIM02', range(12, 23)),  # SIM-C12..C22, groups 12-22, addresses 67-132
)


def slot_device(n):
    """IPCSIM device that owns cabinet/group n."""
    for identity, indices in SIMULATION_OWNERS:
        if n in indices:
            return identity
    raise ValueError(f'Simulation cabinet index {n} has no owning IPCSIM.')


def slot_code(n):
    return f'SIM-C{n:02d}'


def configured_count():
    row = SystemSetting.objects.filter(pk=KEY).first()
    return int(row.value) if row else None


def visible(rows, prefix=''):
    """Hide Simulation cabinets outside the configured count or whose IPCSIM is not connected.

    Before an Admin configures the count, everything stays visible as before."""
    count = configured_count()
    if count is None:
        return rows
    from .services import online
    live = [d.pk for d in Device.objects.filter(pk__in={slot_device(n) for n in range(1, count + 1)}, device_type='IPCSIM') if online(d)]
    ids = [c.pk for c in Cabinet.objects.filter(domain='IPCSIM', device_id__in=live, cabinet_index__lte=count)
           if c.device_id == slot_device(c.cabinet_index)]
    return rows.filter(~Q(**{prefix + 'domain': 'IPCSIM'}) | Q(**{prefix + 'pk__in': ids}))


def _busy(**lookup):
    return Operation.objects.filter(**lookup).exclude(state__in=RESOLVED).exists()


def apply_count(user, count, password):
    """Re-verify the Admin password, then map cabinets 1..count to their owning IPCSIM in one transaction."""
    if account_role(user) != 'Admin':
        raise PermissionDenied('Only Admin can configure the number of cabinets.')
    if type(count) is not int or not 1 <= count <= MAX_CABINETS:
        raise ValueError(f'Number of cabinets must be an integer from 1 to {MAX_CABINETS}.')
    from .services import refresh
    with transaction.atomic():
        actor = get_user_model().objects.select_for_update().get(pk=user.pk)
        if account_role(actor) != 'Admin':
            raise PermissionDenied('Only Admin can configure the number of cabinets.')
        if not isinstance(password, str) or not password or not actor.check_password(password):
            raise ValueError('Admin password is incorrect. No changes were saved.')
        # Same lock order as every master-data writer.
        devices = {d.pk: d for d in Device.objects.select_for_update().order_by('pk')}
        before = configured_count()
        changed, summary = set(), dict(created=[], enabled=[], disabled=[], moved=[])
        for identity, indices in SIMULATION_OWNERS:
            device = devices.get(identity)
            if device and device.device_type != 'IPCSIM':
                raise ValueError(f'{identity} is registered as another device type.')
            if indices.start <= count:
                if not device:
                    device = devices[identity] = Device.objects.create(device_id=identity, device_type='IPCSIM', name=identity)
                    summary['created'].append(identity)
                    changed.add(identity)
                elif not device.enabled:
                    device.enabled, device.last_seen = True, None
                    device.save(update_fields=['enabled', 'last_seen'])
                    summary['enabled'].append(identity)
                    changed.add(identity)
            elif device and device.enabled:
                # Reducing the count keeps the device and its data; it simply stops being served.
                if _busy(device=device):
                    raise ValueError(f'Resolve pending operations on {identity} before reducing the number of cabinets.')
                device.enabled, device.last_seen = False, None
                device.save(update_fields=['enabled', 'last_seen'])
                summary['disabled'].append(identity)
                changed.add(identity)
        for n in range(1, MAX_CABINETS + 1):
            identity, device = slot_device(n), devices.get(slot_device(n))
            cabinet = Cabinet.objects.select_for_update().filter(domain='IPCSIM', code=slot_code(n)).first()
            if cabinet is None and n <= count:
                cabinet = Cabinet.objects.create(code=slot_code(n), name=f'{identity} - Group {n}', domain='IPCSIM',
                    device=device, group=str(n), cabinet_index=n, topology_locked=True, configuration_status='serial_mapped',
                    description='Simulation: 6 racks; compartment layout not defined')
                for index in range(1, RACKS_PER_CABINET + 1):
                    Rack.objects.create(cabinet=cabinet, address=(n - 1) * RACKS_PER_CABINET + index,
                                        rack_index=index, name=f'Rack {index:02d}')
                changed.add(identity)
                continue
            if cabinet is None:
                continue
            if cabinet.cabinet_index != n:
                raise ValueError(f'Cabinet {cabinet.code} has index {cabinet.cabinet_index}; expected {n}.')
            # Outside the count a cabinet stays with its own IPCSIM only while that IPCSIM is disabled,
            # never with another one and never served by a running IPCSIM.
            owner = identity if n <= count or (cabinet.device_id == identity and not device.enabled) else None
            if cabinet.device_id != owner:
                if _busy(rack__cabinet=cabinet):
                    raise ValueError(f'Resolve pending operations on cabinet {cabinet.code} first.')
                changed.update(pk for pk in (cabinet.device_id, owner) if pk)
                summary['moved'].append(dict(cabinet=cabinet.code, from_device=cabinet.device_id, to_device=owner))
                cabinet.device_id = owner
                cabinet.save(update_fields=['device'])
        for identity, indices in SIMULATION_OWNERS:
            expected = [slot_code(n) for n in indices if n <= count]
            if not expected:
                continue
            owned = sorted(Cabinet.objects.filter(device_id=identity).values_list('code', flat=True))
            if owned != expected:
                raise ValueError(f'{identity} must own exactly cabinets {", ".join(expected)}; it owns {", ".join(owned)}. Reassign the other cabinets first.')
        SystemSetting.objects.update_or_create(key=KEY, defaults={'value': count})
        for identity in sorted(changed):
            refresh(Device.objects.get(pk=identity), full=True)
    return dict(before=before, after=count, **summary)
