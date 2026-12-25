// Đề xuất vị trí nhập hàng phải trừ mọi vật phẩm trong ô. API giả lập toàn bộ, không nối thiết bị.
const { chromium } = require('../.tools/ui/node_modules/playwright');
const assert = require('node:assert/strict');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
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
    browser = await chromium.launch({channel: 'chrome', headless: true});
    const page = await browser.newPage({viewport: {width: 1366, height: 768}});
    const errors = []; page.on('pageerror', error => errors.push(String(error)));
    await page.addInitScript(() => {
      localStorage.setItem('smartInventory.language', 'en');
      localStorage.setItem('edgeOperatorSession', 'test');
    });
    const mechanical = {cabinet_index: 1, online: true, system_state: 'IDLE', current_gap: 6, racks: {}};
    const cabinet = {id: 1, cabinet_index: 1, cabinet_code: 'C1', cabinet_name: 'Cabinet 1', rack_count: 6, status: 'ACTIVE', mechanical};
    const rack = {id: 1, cabinet_id: 1, rack_index: 1, rack_code: '1'};
    const rack2 = {id: 2, cabinet_id: 1, rack_index: 2, rack_code: '2'};
    const health = {device_type: 'IPCSIM', serial_connected: true, simulation_online: true, server_online: true, server_synced: true, hardware_status: 'ONLINE', simulation_states: [mechanical]};
    const record = (kind, data) => ({key: `${kind}:${data.id}`, kind, data});
    const stock = [[1, 2, 1, 10], [2, 1, 2, 3], [3, 2, 2, 4], [4, 2, 3, 50], [5, 3, 4, 5]];
    const records = [
      // Sản phẩm hết hàng và sản phẩm ở Rack 02 đứng trước trong dữ liệu để kiểm tra thứ tự mặc định.
      record('item', {id: 4, item_code: '0', item_name: 'Part 0', unit: 'pcs', is_active: true}),
      record('item', {id: 3, item_code: '1', item_name: 'Part 1', unit: 'pcs', is_active: true}),
      record('item', {id: 1, item_code: 'A', item_name: 'Part A', unit: 'pcs', is_active: true}),
      record('item', {id: 2, item_code: 'B', item_name: 'Part B', unit: 'pcs', is_active: true}),
      record('cabinet', cabinet), record('rack', rack), record('shelf', {id: 1, rack_id: 1}),
      record('rack', rack2), record('shelf', {id: 2, rack_id: 2}), record('bin', {id: 4, shelf_id: 2, bin_code: 'B4', capacity: 5}),
      // B1 đầy vì Part B; B2 còn 3 chỗ; B3 không giới hạn sức chứa.
      ...[[1, 10], [2, 10], [3, 0]].map(([id, capacity]) => record('bin', {id, shelf_id: 1, bin_code: `B${id}`, capacity})),
      ...stock.map(([id, item_id, bin_id, quantity]) => record('stock', {id, item_id, bin_id, quantity}))];
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url()).pathname; let json = {};
      if (url.endsWith('/operator/session')) json = {id: 1, username: 'Fixture', authenticated: true, roles: ['Admin'], permissions: ['inventory.view', 'inventory.move', 'cabinet.view', 'ipc.view']};
      else if (url.endsWith('/system/health')) json = health;
      else if (url.endsWith('/device/snapshot')) json = {records, health};
      else if (url.endsWith('/cabinets')) json = [cabinet];
      else if (/\/cabinets\/1\/racks$/.test(url)) json = [rack2, rack];
      else if (url.endsWith('/operator/operations') || url.endsWith('/operator/command-approvals')) json = [];
      else if (url.includes('/telemetry/') || url.endsWith('/environment/history')) json = {data: []};
      else if (url.endsWith('/faults/overview')) json = {summary: {}, active_faults: [], maintenance_warnings: [], history: []};
      await route.fulfill({json});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/ui/inventory`);
    const modal = page.locator('.inventory-operation-dialog [role="dialog"]');
    const products = page.locator('.inventory-table-wrap tbody tr');
    await products.first().waitFor();
    assert.deepEqual((await products.allInnerTexts()).map(text => text.match(/Part \w/)[0]), ['Part B', 'Part A', 'Part 1', 'Part 0'], 'cabinet, rack, then out of stock');
    const empty = page.locator('tr[data-out-of-stock]');
    assert.match(await empty.innerText(), /Part 0[\s\S]*No locations/);
    assert(Number(await empty.evaluate(row => getComputedStyle(row).opacity)) < 1, 'out-of-stock rows are dimmed');
    if (process.env.SHOT) await page.screenshot({path: process.env.SHOT});
    await page.getByRole('row').filter({hasText: 'Part A'}).getByRole('button').click();
    await page.getByRole('button', {name: 'Put stock · PUT', exact: true}).click();
    await modal.locator('input[type="number"]').fill('5');
    await modal.getByRole('button', {name: 'View plan', exact: true}).click();
    const rows = modal.locator('.inventory-operation-plan-row');
    await rows.first().waitFor();
    const plan = (await rows.allInnerTexts()).map(text => text.match(/B\d/)[0] + ':' + text.match(/(\d+)\s*·/g).at(-1).match(/\d+/)[0]);
    assert.deepEqual(plan, ['B2:3', 'B3:2'], 'a bin filled by another product is not suggested');
    assert.deepEqual(errors, []);
    console.log('PASS: default order puts out-of-stock last; PUT suggestion counts every product in a bin and keeps unlimited bins');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
