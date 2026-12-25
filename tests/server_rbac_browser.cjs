// RBAC UI contract; backend authorization is separately tested by test_rbac.py.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../.tools/ui/node_modules/playwright');
const common = ['dashboard.view', 'environment.view', 'alarm.view'];
const technical = ['ipc.view', 'ipc.manage', 'cabinet.view', 'cabinet.control', 'alarm.acknowledge', 'system.manage'];
const stock = ['inventory.view', 'inventory.create', 'inventory.update', 'inventory.delete', 'inventory.move'];
const roles = { Admin: [...common, ...technical, ...stock, 'user.view', 'user.manage', 'role.manage', 'audit.view'], Operator: [...common, ...technical], Storekeeper: [...common, ...stock] };

(async () => {
  const dist = path.resolve('Server/frontend/dist');
  const server = http.createServer((req, res) => {
    let file = path.resolve(dist, new URL(req.url, 'http://localhost').pathname.slice(1));
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
    res.setHeader('Content-Type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    for (const startingRole of Object.keys(roles)) {
      const page = await browser.newPage();
      page.setDefaultTimeout(12000);
      const errors = [], reads = [];
      let role = startingRole;
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => {
        localStorage.setItem('smartInventory.language', 'en');
        sessionStorage.setItem('server.navigation', JSON.stringify({ page: 'Users', filters: {} }));
      });
      const product = (name, quantity, rack_index) => ({ id: name, name, sku: name, barcode: '', category: 'Parts', unit: 'pcs', is_active: true, source_type: 'REAL', quantity, available_quantity: quantity,
        stock_status: quantity ? 'Normal' : 'Out of Stock', sync_status: 'Synced', locations: [{ id: rack_index, cabinet: 'Cabinet 1', cabinet_index: 1, rack: `Rack ${rack_index}`, rack_index, quantity, source_type: 'REAL', status: 'AVAILABLE' }] });
      const products = [product('Empty', 0, 1), product('Bolt', 5, 3), product('Washer', 5, 2)];
      await page.route('**/api/**', async route => {
        const url = new URL(route.request().url()), endpoint = url.pathname.slice(5);
        reads.push(endpoint);
        let json = [];
        if (endpoint === 'session') json = { authenticated: true, username: startingRole.toLowerCase(), role, grants: Object.fromEntries(roles[role].map(p => [p, ['ALL']])) };
        if (endpoint === 'dashboard') json = { ipcs: 1, online: 1, cabinet_groups: 1, racks: 6, active_alarms: 1, quantity_by_source: {}, environment: [] };
        if (endpoint === 'inventory-overview') json = { products, locations: [], transactions: [], devices: [], pending_sync: 0 };
        if (endpoint === 'environment') json = [{ id: 1, device_id: 'IPC01', rack_id: 1, source_type: 'REAL', values: { temperature: 55, humidity: 90 }, current_thresholds: { temperature: 50, humidity: 85 }, created_at: '2026-10-14T00:00:00Z' }];
        if (endpoint === 'alarms') json = [{ id: 1, code: 'temperature', source_type: 'REAL', active: true, severity: 'warning', device_id: 'IPC01', rack_id: 1, created_at: '2026-10-14T00:00:00Z' }];
        if (endpoint === 'permissions') json = { permissions: roles.Admin, business_roles: { Operator: roles.Operator, Storekeeper: roles.Storekeeper }, required: ['environment.view', 'alarm.view'] };
        if (endpoint === 'roles') json = Object.keys(roles).map((name, i) => ({ id: i + 1, name, business_role: name, editable: name !== 'Admin', permissions: roles[name].map(permission => ({ permission, scope: 'ALL' })) }));
        await route.fulfill({ json });
      });
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      const nav = page.locator('#server-navigation');
      await nav.waitFor();
      if (startingRole === 'Admin') await page.getByRole('heading', { name: 'Users', exact: true }).first().waitFor();
      else await page.locator('.operations-dashboard').waitFor();
      const group = name => nav.getByRole('button', { name, exact: true });
      const openGroup = async name => {
        if (await group(name).getAttribute('aria-expanded') !== 'true') await group(name).click();
      };
      assert.equal(await group('Access').count(), startingRole === 'Admin' ? 1 : 0);
      assert.equal(await group('Inventory').count(), startingRole === 'Operator' ? 0 : 1);
      assert.equal(await group('Devices').count(), startingRole === 'Storekeeper' ? 0 : 1);
      assert.equal(await group('System settings').count(), startingRole === 'Storekeeper' ? 0 : 1);
      if (startingRole === 'Admin') {
        await openGroup('Access');
        await nav.getByRole('button', { name: 'Roles & permissions', exact: true }).click();
        await page.getByRole('heading', { name: /Roles.*Permissions/i }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Create role', exact: true }).count(), 1);
      }
      if (startingRole === 'Admin') {
        await openGroup('Inventory');
        await nav.getByRole('button', { name: 'Products', exact: true }).click();
        const rows = page.locator('.inv-product-row');
        await rows.first().waitFor();
        assert.deepEqual(await rows.locator('.product-name-link').allInnerTexts(), ['Washer', 'Bolt', 'Empty'], 'cabinet, rack, then out of stock');
        assert.match(await rows.last().innerText(), /No locations yet/);
        assert(Number(await rows.last().locator('td').first().evaluate(cell => getComputedStyle(cell).opacity)) < 1, 'out-of-stock rows are dimmed');
        if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      }
      await openGroup('Environment');
      await nav.getByRole('button', { name: 'Environment overview', exact: true }).click();
      await page.locator('.environment-kpis').waitFor();
      await nav.getByRole('button', { name: 'Environmental alerts', exact: true }).click();
      await page.getByRole('cell', { name: 'Temperature', exact: true }).first().waitFor();
      if (startingRole === 'Storekeeper') {
        assert.equal(await page.getByRole('button', { name: /Acknowledge/i }).count(), 0);
        assert.equal(reads.includes('users'), false, 'Persisted forbidden page must not fetch account data');
      }
      if (startingRole === 'Operator') {
        await openGroup('Devices');
        await nav.getByRole('button', { name: 'System structure', exact: true }).click();
        await page.getByRole('heading', { name: /IPC|structure/i }).first().waitFor();
        role = 'Storekeeper';
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await group('Inventory').waitFor();
        await group('Devices').waitFor({ state: 'hidden' });
        assert.equal(await group('System settings').count(), 0);
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('PASS: all three roles, default product order, environment/alerts, forbidden persisted page, fixed roles UI, role change in active session');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
