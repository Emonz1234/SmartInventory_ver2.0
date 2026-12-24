"""Explicit, non-destructive Server bootstrap. Sample goods only with --demo-stock."""
import json
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from Server.inventory.models import Device, Cabinet, Rack, Shelf, Bin, Category, Item, AuditLog
from Server.inventory.services import refresh


class Command(BaseCommand):
    help = 'Bootstrap IPC01 (1 group x 6 racks) and IPCSIM01/IPCSIM02 (groups 1-11 / 12-22 x 6 racks)'

    def add_arguments(self, parser):
        parser.add_argument('--ipc-device-id', default='IPC01')
        parser.add_argument('--sim-device-id', default=None,
                            help='Legacy single IPCSIM owning all 22 groups instead of the SIMULATION_OWNERS split')
        parser.add_argument('--sim-only', action='store_true', help='Bootstrap only the IPCSIM devices and their 22 groups')
        parser.add_argument('--demo-catalog', action='store_true')
        parser.add_argument('--demo-locations', action='store_true')
        parser.add_argument('--demo-stock', action='store_true',
                            help='Sample goods for testing: items, one bin per rack and initial stock; refused once real items exist')
        parser.add_argument('--dry-run', action='store_true')

    def handle(self, *args, **options):
        from ipc_core.protocol import valid_id
        from Simulation.topology import GROUP_COUNT, RACKS_PER_GROUP as MAX_RACK_NUMBER
        from Server.inventory.simulation_slots import SIMULATION_OWNERS
        sims = [(options['sim_device_id'], range(1, 23))] if options['sim_device_id'] else list(SIMULATION_OWNERS)
        ids = [options['ipc_device_id'], *(identity for identity, _ in sims)]
        if len(set(ids)) != len(ids) or not all(valid_id(v) and v != 'inventory-server' for v in ids):
            raise CommandError('Device IDs must be unique and valid')
        topologies = [(identity, 'IPCSIM', indices) for identity, indices in sims]
        if not options['sim_only']:
            topologies.insert(0, (ids[0], 'IPC', range(1, 2)))
        counts, stock_created = {}, 0
        with transaction.atomic():
            # Same ordering as master-data services; lock current registry before changing scopes.
            list(Device.objects.select_for_update().order_by('pk'))
            for identity, kind, indices in topologies:
                device, created = Device.objects.get_or_create(device_id=identity, defaults={
                    'device_type': kind, 'name': identity})
                if device.device_type != kind:
                    raise CommandError(f'{identity} already belongs to another domain')
                counts.setdefault(kind, {'cabinets_added': 0, 'racks_added': 0})
                if kind == 'IPC' and Cabinet.objects.filter(device=device).exclude(cabinet_index=1).exists():
                    raise CommandError('Existing IPC topology has multiple groups; reconcile existing locations before bootstrapping the one-group topology')
                for number in indices:
                    code = f'REAL-C{number:02d}' if kind == 'IPC' else f'SIM-C{number:02d}'
                    existing = Cabinet.objects.filter(device=device, cabinet_index=number).first()
                    existing = existing or Cabinet.objects.filter(domain=kind, code__in=[code, str(number)]).first()
                    cabinet, created = (existing, False) if existing else Cabinet.objects.get_or_create(domain=kind, code=code, defaults={
                        'name': f'{identity} - Group {number}',
                        'device': device, 'group': str(number), 'cabinet_index': number, 'topology_locked': True,
                        'configuration_status': ('serial_mapped' if number <= GROUP_COUNT else 'pending_simulator') if kind == 'IPCSIM' else 'pending_hardware',
                        'description': 'Simulation: 6 racks; compartment layout not defined' if kind == 'IPCSIM' else
                                       'Hardware chưa đặc tả; chưa có rack/address/ô chứa'})
                    if cabinet.device_id != device.pk:
                        raise CommandError(f'{kind} cabinet code {number} already exists outside {identity}; no reassignment performed')
                    counts[kind]['cabinets_added'] += int(created)
                    if kind in ('IPC', 'IPCSIM'):
                        expected = set(range((number-1)*MAX_RACK_NUMBER+1, number*MAX_RACK_NUMBER+1))
                        if set(cabinet.rack_set.values_list('address', flat=True)) - expected:
                            raise CommandError(f'Simulation mapping conflict in group {number}')
                        for address in sorted(expected):
                            if Rack.objects.filter(cabinet__device=device, address=address).exclude(cabinet=cabinet).exists():
                                raise CommandError(f'Serial address {address} is already assigned elsewhere')
                            _, added = Rack.objects.get_or_create(cabinet=cabinet, address=address,
                                defaults={'name': f'Rack {(address - 1) % MAX_RACK_NUMBER + 1:02d}', 'rack_index': (address - 1) % MAX_RACK_NUMBER + 1})
                            counts[kind]['racks_added'] += int(added)
            if options['demo_catalog']:
                samples = [('A1001', 'Motor Bearing', 'pcs', 'MECHANICAL'),
                           ('B2002', 'Coupling Assembly', 'pcs', 'MECHANICAL'),
                           ('C3003', 'Hydraulic Seal', 'pcs', 'MECHANICAL'),
                           ('D4004', 'Sensor Cable', 'm', 'ELECTRICAL'),
                           ('E5005', 'Control Board', 'pcs', 'ELECTRICAL')]
                for code, name, unit, category_code in samples:
                    category, _ = Category.objects.get_or_create(code=category_code, defaults={'name': category_code})
                    Item.objects.get_or_create(code=code, defaults={'name': name, 'unit': unit, 'category': category,
                        'description': 'Danh mục mẫu phát triển; không phải tồn kho đã xác nhận', 'is_demo': True})
            if options['demo_locations']:
                # The retained legacy seed/database defines ONLY rack 1, shelf 1 and these three bins.
                rack = Rack.objects.get(cabinet__device_id=ids[1], cabinet__cabinet_index=1, rack_index=1)
                shelf, _ = Shelf.objects.get_or_create(rack=rack, code='A-R01-S01', defaults={'level': 1})
                for number in range(1, 4):
                    Bin.objects.get_or_create(shelf=shelf, code=f'A-R01-S01-B{number:02d}', defaults={'capacity': 100})
            if options['demo_stock']:
                stock_created = self.add_demo_stock(ids)
            from Server.inventory.permissions import initialize_roles
            initialize_roles()
            for device in Device.objects.select_for_update().order_by('pk'):
                refresh(device)
            if any(any(row.values()) for row in counts.values()):
                AuditLog.objects.create(action='bootstrap', resource='topology', object_id=','.join(identity for identity, _, _ in topologies), after=counts)
            if options['dry_run']:
                transaction.set_rollback(True)
        self.stdout.write(json.dumps({'dry_run': options['dry_run'], 'added': counts,
            'stock_created': stock_created, 'transactions_created': stock_created}, ensure_ascii=False))

    def add_demo_stock(self, device_ids):
        """Same sample goods as seed_demo_data, without its fabricated faults, commands and conflicts."""
        from django.contrib.auth.models import User
        from Server.inventory.models import InventoryTransaction, Stock
        from Server.inventory.permissions import source
        from .seed_demo_data import CAPACITIES, CATEGORIES, PLACEMENTS, PRODUCTS
        if Item.objects.filter(is_demo=False).exists():
            raise CommandError('Real items exist; refusing to mix sample stock into official inventory')
        for index, (sku, name, category, unit, minimum, maximum, description) in enumerate(PRODUCTS, 1):
            category, _ = Category.objects.get_or_create(code=category, defaults={'name': CATEGORIES[category]})
            Item.objects.get_or_create(code=sku, defaults={
                'name': name, 'barcode': str(893000000000 + index), 'category': category, 'unit': unit,
                'min_qty': minimum, 'max_qty': maximum, 'description': description, 'is_demo': True})
        # Only racks without a shelf: a new bin has no earlier goods movement, here or on an offline IPC,
        # and running the command again never refills stock.
        bins = {}
        for rack in Rack.objects.filter(cabinet__device__in=device_ids, shelf__isnull=True).select_related('cabinet'):
            shelf = Shelf.objects.create(rack=rack, code=f'{rack.code}-S01')
            bins[rack.code] = Bin.objects.create(shelf=shelf, code=f'{rack.code}-L01', capacity=CAPACITIES.get(rack.code, 50))
        placements = [row for row in PLACEMENTS if row[1] in bins]
        if not placements:
            return 0
        actor, created = User.objects.get_or_create(username='demo-data', defaults={'is_active': False})
        if created:
            actor.set_unusable_password()
            actor.save()
        for sku, rack_code, quantity in placements:
            item, location = Item.objects.get(code=sku), bins[rack_code]
            Stock.objects.create(item=item, bin=location, quantity=quantity)
            InventoryTransaction.objects.create(
                item=item, source_type=source(location.shelf.rack.cabinet.domain), kind='INBOUND', quantity=quantity,
                to_location=location, actor=actor, note='Dữ liệu mẫu để thử nghiệm', request_key=f'demo-stock-{location.pk}')
        AuditLog.objects.create(actor=actor, action='demo.stock', resource='inventory', object_id='bootstrap',
                                after={'bins': len(bins), 'stock': len(placements)})
        return len(placements)
