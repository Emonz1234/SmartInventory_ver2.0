// Serve only local build assets; intercept every API request with fake identities.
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
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    const errors = [], writes = [];
    page.on('pageerror', error => errors.push(String(error)));
    let status = 200, sessionCalls = 0;
    let identity = { id: 7, username: 'fixture-a', authenticated: true, roles: ['Custom display name'], permissions: ['environment.view', 'inventory.view'] };
    let release;
    const firstVerification = new Promise(resolve => { release = resolve; });
    await page.addInitScript(() => {
      localStorage.setItem('smartInventory.language', 'en');
      localStorage.setItem('edgeOperatorSession', 'fixture-a');
      localStorage.setItem('edgeOperatorPermissions', JSON.stringify(['cabinet.control', 'ipc.view', 'inventory.view']));
      localStorage.setItem('edgeOperatorName', 'Untrusted cached name');
    });
    await page.route('**/api/**', async route => {
      const req = route.request(), name = new URL(req.url()).pathname.slice(5);
      if (req.method() !== 'GET') writes.push(name);
      if (name === 'operator/session') {
        sessionCalls++;
        if (sessionCalls === 1) await firstVerification;
        return route.fulfill({ status, json: status === 200 ? identity : { detail: 'fixture rejection' } });
      }
      // The login page reads only the device identity, without a session.
      if (name === 'system/health' && !req.headers()['x-operator-session']) return route.fulfill({ json: { device_id: 'fixture', device_type: 'IPC' } });
      assert.equal(req.headers()['x-operator-session'], 'fixture-' + (identity.id === 7 ? 'a' : 'b'));
      const health = { device_id: 'fixture', device_type: 'IPC', serial_connected: false, simulation_states: [], database_healthy: true };
      let json = {};
      if (name === 'system/health') json = health;
      else if (name === 'cabinets' || name === 'operator/operations' || name === 'operator/command-approvals') json = [];
      else if (name === 'device/snapshot') json = { records: [], health };
      else if (name.includes('environment')) json = { data: [] };
      await route.fulfill({ json });
    });
    const base = `http://127.0.0.1:${server.address().port}/ui/`;
    await page.goto(base + 'environment');
    await page.waitForFunction(() => document.body.textContent.includes('Verifying') || !!document.querySelector('[role="progressbar"]'));
    await page.waitForFunction(() => document.title === 'fixture · Smart Inventory');
    assert.equal(await page.locator('nav a').count(), 0, 'Cached grants must not render navigation during restore');
    release();
    await page.locator('nav a[href$="/inventory"]').waitFor();
    assert.equal(await page.locator('nav a[href$="/cabinets"]').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('edgeOperatorPermissions')), null);
    // Existing five-second verification removes grants on a transient failure.
    status = 503;
    await page.waitForFunction(() => document.querySelectorAll('nav a').length === 0);
    status = 200;
    await page.locator('nav a[href$="/inventory"]').waitFor();
    // Simulate the browser's cross-tab account replacement event.
    identity = { ...identity, id: 8, username: 'fixture-b', roles: ['Admin'], permissions: ['environment.view'] };
    await page.evaluate(() => {
      sessionStorage.setItem('inventory-workflow', '{"itemId":123}');
      localStorage.setItem('edgeOperatorSession', 'fixture-b');
      window.dispatchEvent(new StorageEvent('storage', { key: 'edgeOperatorSession', newValue: 'fixture-b' }));
    });
    await page.getByText('fixture-b', { exact: true }).waitFor();
    assert.equal(await page.locator('nav a[href$="/inventory"]').count(), 0, 'Admin display name cannot supply grants');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('inventory-workflow')), null);
    await page.locator('nav a[href$="/environment"]').waitFor();
    // A received locked/expired/revoked-session response removes all identity.
    status = 403;
    await page.locator('input[type="password"]').waitFor();
    // The tab keeps naming the same device after the session ends and in either language.
    await page.getByText('fixture · Device control', { exact: true }).waitFor();
    await page.locator('.language-trigger').click();
    await page.getByRole('menuitemradio', { name: 'Tiếng Việt' }).click();
    assert.equal(await page.title(), 'fixture · Smart Inventory');
    assert.equal(await page.evaluate(() => localStorage.getItem('edgeOperatorSession')), null);
    assert.equal(await page.locator('nav a').count(), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, [], 'No operational writes are needed to test session transitions');
    console.log('PASS: untrusted cached grants, verification failure/recovery, cross-tab switch, identity isolation, revoked session');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
