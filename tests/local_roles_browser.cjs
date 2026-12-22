const { chromium } = require('../.tools/ui/node_modules/playwright');
const assert = require('node:assert/strict');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const common = ['environment.view', 'alarm.view'];
const technical = ['ipc.view', 'cabinet.view', 'cabinet.control', 'system.manage'];
const stock = ['inventory.view', 'inventory.move', 'inventory.add_operation', 'inventory.change_operation'];
const roles = { Admin: [...common, ...technical, ...stock], Operator: [...common, ...technical], Storekeeper: [...common, ...stock] };
(async () => {
  const dist = path.resolve('IPCSIM/frontend/dist');
  const server = http.createServer((req, res) => {
    let file = path.resolve(dist, new URL(req.url, 'http://localhost').pathname.replace(/^\/ui\/?/, ''));
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
    res.setHeader('Content-Type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    for (const [role, permissions] of Object.entries(roles)) {
      const page = await browser.newPage();
      page.setDefaultTimeout(12000);
      const errors = [], writes = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.addInitScript(() => {
        localStorage.setItem('smartInventory.language', 'en');
        localStorage.setItem('token', 'test');
        localStorage.setItem('edgeOperatorSession', 'test');
      });
      await page.route('**/api/**', async route => {
        const request = route.request(), name = new URL(request.url()).pathname.slice(5);
        if (request.method() !== 'GET') writes.push(name);
        const health = { device_id: 'IPCSIM01', device_type: 'IPCSIM', serial_connected: false, hardware_status: 'OFFLINE', server_online: true, server_synced: true, database_healthy: true, simulation_states: [] };
        let json = {};
        if (name === 'operator/session') json = { id: 7, username: role, permissions, roles: [role], authenticated: true };
        else if (name === 'system/health') json = health;
        else if (name === 'cabinets' || name === 'operator/operations' || name === 'operator/command-approvals') json = [];
        else if (name === 'device/snapshot') json = { records: [], health, operation_history: [], runtime_events: [] };
        else if (name === 'faults/overview') json = { summary: {}, history: [], active_faults: [], maintenance_warnings: [] };
        else if (name.includes('telemetry/') || name === 'environment/history') json = { data: [] };
        else if (name === 'dashboard/summary') json = { system_status: health, inventory_summary: {}, environment_summary: {}, cabinet_summary: {} };
        await route.fulfill({ json });
      });
      const base = `http://127.0.0.1:${server.address().port}/ui/`;
      await page.goto(base);
      await page.locator('nav').first().waitFor();
      const navLink = suffix => page.locator(`nav a[href$="${suffix}"]`);
      assert.equal((await navLink('/inventory').count()) > 0, role !== 'Operator');
      assert.equal((await navLink('/cabinets').count()) > 0, role !== 'Storekeeper');
      assert.equal((await navLink('/breakdown').count()) > 0, role !== 'Storekeeper');
      assert((await navLink('/environment').count()) > 0);
      if (role !== 'Admin') {
        const forbidden = role === 'Operator' ? 'inventory' : 'cabinets';
        const destination = role === 'Operator' ? 'cabinets' : 'inventory';
        await page.goto(base + forbidden);
        await page.waitForURL('**/ui/' + destination);
      }
      await page.goto(base + 'environment');
      await page.waitForURL('**/ui/environment');
      await page.locator('nav').first().waitFor();
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      await page.close();
    }
    console.log('PASS: local role menus, direct route guards, common environment, read-only navigation');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
