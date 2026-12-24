import io
from django.test import TestCase
from django.core.management import call_command, CommandError
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.test import override_settings
from .models import Device, Cabinet, Rack, Bin, Item, Category, Stock, Operation, Ledger, AuditLog, Outbox, InventoryTransaction


class BootstrapTests(TestCase):
    def bootstrap(self, **kwargs):
        call_command('bootstrap_inventory', demo_catalog=True, demo_locations=True, stdout=io.StringIO(), **kwargs)

    def test_scope_mapping_no_stock_and_repeat_preserves_admin_changes(self):
        self.bootstrap()
        ipc, sim, sim2 = (Device.objects.get(pk=pk) for pk in ('IPC01', 'IPCSIM01', 'IPCSIM02'))
        self.assertEqual(Cabinet.objects.filter(device=ipc).count(), 1)
        self.assertEqual(Rack.objects.filter(cabinet__device=ipc).count(), 6)
        for device, indices in ((sim, range(1, 12)), (sim2, range(12, 23))):
            self.assertEqual(sorted(Cabinet.objects.filter(device=device).values_list('cabinet_index', flat=True)), list(indices))
            self.assertEqual(Rack.objects.filter(cabinet__device=device).count(), 66)
        for rack in Rack.objects.filter(cabinet__domain='IPCSIM').select_related('cabinet'):
            self.assertEqual((rack.address - 1)//6 + 1, rack.cabinet.cabinet_index)
        self.assertEqual(Bin.objects.count(), 3)
        self.assertEqual(Item.objects.filter(is_demo=True).count(), 5)
        self.assertEqual(Category.objects.count(), 2)
        self.assertEqual(Stock.objects.count() + Operation.objects.count() + Ledger.objects.count(), 0)
        for device, count, rack_count in ((ipc, 1, 6), (sim, 11, 66), (sim2, 11, 66)):
            self.assertEqual(sum(r['kind'] == 'cabinet' for r in device.snapshot), count)
            self.assertEqual(sum(r['kind'] == 'rack' for r in device.snapshot), rack_count)
            self.assertTrue(all(r.get('domain', device.device_type) == device.device_type for r in device.snapshot))
        item = Item.objects.first()
        item.name, item.is_active = 'Admin retained name', False
        item.save()
        cabinet = Cabinet.objects.filter(device=ipc).first()
        cabinet.name = 'Admin cabinet'
        cabinet.save()
        self.bootstrap()
        revisions = dict(Device.objects.values_list('pk', 'revision'))
        self.bootstrap()
        self.assertEqual(revisions, dict(Device.objects.values_list('pk', 'revision')))
        item.refresh_from_db(); cabinet.refresh_from_db()
        self.assertEqual(item.name, 'Admin retained name')
        self.assertFalse(item.is_active)
        self.assertEqual(cabinet.name, 'Admin cabinet')
        self.assertEqual(Bin.objects.count(), 3)

    def test_demo_stock_is_usable_repeatable_and_never_mixed_with_real_items(self):
        def run():
            call_command('bootstrap_inventory', demo_stock=True, stdout=io.StringIO())
        run()
        self.assertEqual((Rack.objects.count(), Bin.objects.count(), Item.objects.filter(is_demo=True).count()), (138, 138, 20))
        self.assertEqual(Operation.objects.count(), 0)  # an unresolved command would block its device
        for cabinet in Cabinet.objects.all():
            self.assertTrue(Stock.objects.filter(bin__shelf__rack__cabinet=cabinet, quantity__gt=0).exists(), cabinet.code)
        for stock in Stock.objects.select_related('bin'):
            self.assertLessEqual(stock.quantity, stock.bin.capacity)
            self.assertEqual(InventoryTransaction.objects.get(to_location=stock.bin).quantity, stock.quantity)
        self.assertTrue(any(row['kind'] == 'item' for row in Device.objects.get(pk='IPCSIM01').snapshot))
        Stock.objects.filter(item__code='BR-A02').update(quantity=0)
        run()
        run()
        self.assertEqual(sum(Stock.objects.filter(item__code='BR-A02').values_list('quantity', flat=True)), 0)
        self.assertEqual(InventoryTransaction.objects.count(), Stock.objects.count())
        Item.objects.create(code='REAL', name='Real', unit='pcs')
        with self.assertRaisesMessage(CommandError, 'Real items exist'):
            run()

    def test_demo_seed_populates_every_sim_cabinet_one_rack_within_capacity(self):
        with override_settings(DEBUG=True):
            call_command('seed_demo_data', allow_demo=True, isolated_fixture=True, stdout=io.StringIO())
        cabinet = Cabinet.objects.get(device_id='IPCSIM01', code='SIM-C01')
        racks = Rack.objects.filter(cabinet=cabinet).order_by('address')
        self.assertEqual(racks.count(), 6)
        for rack in racks:
            bin_obj = Bin.objects.get(shelf__rack=rack)
            quantity = sum(Stock.objects.filter(bin=bin_obj).values_list('quantity', flat=True))
            self.assertGreater(quantity, 0, rack.name)
            self.assertLessEqual(quantity, bin_obj.capacity, rack.name)

    def test_sim_only_bootstrap_creates_twenty_two_groups_without_ipc(self):
        call_command('bootstrap_inventory', sim_only=True, stdout=io.StringIO())
        self.assertFalse(Device.objects.filter(pk='IPC01').exists())
        self.assertEqual(Rack.objects.filter(cabinet__domain='IPCSIM').count(), 132)
        for identity, first in (('IPCSIM01', 1), ('IPCSIM02', 67)):
            sim = Device.objects.get(pk=identity)
            self.assertEqual(Cabinet.objects.filter(device=sim).count(), 11)
            addresses = sorted(int(row['data']['rack_code']) for row in sim.snapshot if row['kind'] == 'rack')
            self.assertEqual(addresses, list(range(first, first + 66)))

    def test_bootstrap_never_reassigns_legacy_single_ipcsim_topology(self):
        call_command('bootstrap_inventory', sim_only=True, sim_device_id='IPCSIM01', stdout=io.StringIO())
        self.assertEqual(Cabinet.objects.filter(device_id='IPCSIM01').count(), 22)  # legacy explicit mode
        with self.assertRaisesMessage(CommandError, 'no reassignment performed'):
            call_command('bootstrap_inventory', sim_only=True, stdout=io.StringIO())
        self.assertEqual(Cabinet.objects.filter(device_id='IPCSIM01').count(), 22)
        self.assertFalse(Device.objects.filter(pk='IPCSIM02').exists())

    def test_dry_run_and_conflict_roll_back_all_changes(self):
        self.bootstrap(dry_run=True)
        self.assertFalse(Device.objects.exists())
        Cabinet.objects.create(code='2', domain='IPCSIM', name='Existing unassigned')
        with self.assertRaises(CommandError):
            self.bootstrap()
        self.assertFalse(Device.objects.exists())
        self.assertEqual(Cabinet.objects.count(), 1)

    def test_permissions_audit_deltas_and_topology_protection(self):
        self.bootstrap()
        viewer = get_user_model().objects.create_user('viewer')
        viewer.groups.add(Group.objects.get(name='Operator'))
        self.client.force_login(viewer)
        item, cabinet = Item.objects.first(), Cabinet.objects.filter(device_id='IPC01').first()
        self.assertEqual(self.client.patch('/api/items', {'id': item.pk, 'name': 'Bad'}, content_type='application/json').status_code, 403)
        admin = get_user_model().objects.create_user('admin')
        admin.groups.add(Group.objects.get(name='Admin'))
        self.client.force_login(admin)
        Outbox.objects.all().delete()
        response = self.client.patch('/api/items', {'id': item.pk, 'name': 'Updated', 'is_active': False}, content_type='application/json')
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(set(Outbox.objects.values_list('device_id', flat=True)), {'IPC01', 'IPCSIM01', 'IPCSIM02'})
        self.assertTrue(all(row.body['message_type'] == 'sync.delta' for row in Outbox.objects.all()))
        Outbox.objects.all().delete()
        response = self.client.patch('/api/cabinets', {'id': cabinet.pk, 'description': 'Named by admin'}, content_type='application/json')
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(set(Outbox.objects.values_list('device_id', flat=True)), {'IPC01'})
        self.assertEqual(self.client.patch('/api/cabinets', {'id': cabinet.pk, 'code': '7'}, content_type='application/json').status_code, 400)
        self.assertEqual(self.client.delete('/api/cabinets', {'id': cabinet.pk}, content_type='application/json').status_code, 400)
        self.assertEqual(self.client.post('/api/racks', {'cabinet_id': cabinet.pk, 'address': 1}, content_type='application/json').status_code, 400)
        self.assertEqual(AuditLog.objects.filter(actor=admin, result="success").count(), 2)
        self.assertEqual(self.client.get('/api/audit').status_code, 200)
