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
    const errors = [], writes = []; let commandId; let commandHistory = []; let approvals = []; const outcomes = [], decisions = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.addInitScript(() => {
      localStorage.setItem('smartInventory.language', 'en');
      localStorage.setItem('edgeOperatorSession', 'test');
    });
    const cabinet = {id: 47, cabinet_index: 1, cabinet_code: 'IPC01-C01', cabinet_name: 'IPC cabinet', rack_count: 6, status: 'ACTIVE'};
    const racks = Array.from({length: 6}, (_, i) => ({id: 101 + i, cabinet_id: 47, cabinet_index: 1, rack_index: i + 1, rack_code: String(i + 1), status: 'Unknown'}));
    const health = {device_id: 'IPC01', device_type: 'IPC', serial_connected: true, hardware_status: 'ONLINE', hardware_commands_supported: true, hardware_enabled: true, hardware_pending: [], hardware_capability: {profile: "CABINET", rack_count: 3, recovery_required: false}, hardware_racks: {1: {hardware_state: "UNKNOWN"}, 2: {hardware_state: "CLOSED"}, 3: {hardware_state: "CLOSED"}}, simulation_online: false, server_online: true, server_synced: true, database_healthy: true, simulation_states: []};
    let permissions = ['cabinet.view', 'cabinet.control', 'ipc.view', 'inventory.view', 'environment.view'];
    await page.route('**/api/**', async route => {
      const req = route.request(), url = new URL(req.url()).pathname;
      if (req.method() !== 'GET') {
        writes.push(url);
        if (url.endsWith('/operator/device-commands')) {
          const command = req.postDataJSON();
          assert.equal(command.rack_id, 101);
          assert.equal(req.headers()['x-operator-session'], 'test');
          if (command.kind === 'OPEN') { commandId = command.request_key; commandHistory = [{id: commandId, execution_state: 'moving'}]; health.hardware_pending = [1]; health.hardware_racks[3] = {hardware_state: 'OPENING'}; }
          if (command.kind === 'RESET') { health.hardware_pending = []; }
          await route.fulfill({json: {state: 'local_sent'}}); return;
        }
        if (url.endsWith('/operator/command-approvals/srv-4/confirm')) {
          outcomes.push(req.postDataJSON());
          approvals = [{...approvals[0], confirmation: {state: 'sending', success: outcomes.at(-1).success, error: null}}];
          await route.fulfill({json: {state: 'sending'}}); return;
        }
        if (url.endsWith('/operator/command-approvals/srv-4/finish')) {
          decisions.push(req.postDataJSON().action);
          approvals = [];
          await route.fulfill({json: {state: decisions.at(-1)}}); return;
        }
        if (url.includes('/operator/command-approvals/')) {
          const {approve} = req.postDataJSON();
          approvals = approve ? [{...approvals[0], state: 'approved', execution: 'moving', finished: false,
            device: {online: true, system_state: 'OPENING', is_moving: true}}] : [];
          await route.fulfill({json: {state: approve ? 'sent' : 'cancelled'}}); return;
        }
      }
      let json = {};
      if (url.endsWith('/operator/session')) json = {id: 7, username: 'Fixture user', authenticated: true, roles: ['Admin'], permissions};
      else if (url.endsWith('/system/health')) json = health;
      else if (url.endsWith('/device/snapshot')) json = {operation_history: commandHistory};
      else if (url.endsWith('/cabinets')) json = [cabinet];
      else if (url.endsWith('/cabinets/47/racks')) json = racks;
      else if (url.includes('/telemetry/') || url.endsWith('/environment/history')) json = {data: []};
      else if (url.endsWith('/operator/command-approvals')) json = approvals;
      else if (url.endsWith('/operator/operations')) json = [];
      else if (url.endsWith('/faults/overview')) json = {summary: {}, active_faults: [], maintenance_warnings: [], history: []};
      await route.fulfill({json});
    });
    const base = `http://127.0.0.1:${server.address().port}/ui/`;
    await page.goto(base + 'cabinets');
    await page.locator('.rack-operation-panel').waitFor();
    await page.getByLabel(/Current access gap: HOME · right of R3/).waitFor();
    for (let i = 4; i <= 6; i++) assert(await page.getByRole('button', {name: `Open R${i}`, exact:true}).isDisabled());
    const open = page.getByRole('button', {name: 'Open R1', exact:true});
    await open.click();
    await page.getByText(/ESP32 Master will operate racks in order: R3 → R2\./).waitFor();
    await page.getByRole('button', {name: /Confirm.*Open Rack/}).click();
    await page.waitForFunction(() => /Waiting for the next ESP32 rack confirmation|Moving Rack/.test(document.body.innerText));
    // The panel shows this text while the command is still queued, before the request leaves.
    for (let i = 0; !commandId && i < 50; i++) await page.waitForTimeout(100);
    assert(commandId, 'Original Open R1 control sends OPEN to the existing API');
    assert.equal(writes.filter(url => url.endsWith('/operator/device-commands')).length, 1);
    assert.equal(await page.getByRole('button', {name: 'RESET', exact:true}).count(), 0, 'No replacement hardware button layout');
    health.hardware_pending = []; health.hardware_racks[2] = {hardware_state: 'OPENED'}; health.hardware_racks[3] = {hardware_state: 'OPENED'};
    commandHistory = [{id: commandId, execution_state: 'completed'}];
    await page.getByText('Rack 1 opened successfully', {exact:true}).waitFor();
    const home = page.getByRole('button', {name: /Return Home · GAP right of R3/});
    await page.getByRole('button', {name: 'Done', exact:true}).click();
    assert(await home.isEnabled(), 'HOME is available while mobile racks are open');
    health.hardware_racks[2] = {hardware_state: 'UNKNOWN'};
    await page.getByText(/Waiting for ESP32 status from R2\./).waitFor();
    assert(await home.isDisabled(), 'HOME is locked while a mobile rack has no confirmed position');
    assert(await page.getByRole('button', {name: 'Open R3', exact:true}).isDisabled());
    health.hardware_racks[2] = {hardware_state: 'CLOSED'}; health.hardware_racks[3] = {hardware_state: 'CLOSED'};
    await page.getByLabel(/Current access gap: HOME · right of R3/).waitFor();
    assert(await home.isDisabled(), 'closed mobile racks count as HOME although Rack 1 reports UNKNOWN');
    for (const width of [1366, 390]) {
      await page.setViewportSize({width, height: 844});
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
    }
    await page.goto(base);
    await page.locator('[data-testid="ipc-rack-overview"]').waitFor();
    assert.equal(await page.locator('[data-testid="ipc-rack-overview"] a').count(), 6);
    assert.equal(await page.locator('[data-testid="connectivity-Simulation"]').count(), 0);
    assert.equal(await page.locator('[data-testid="connectivity-Hardware"]').count(), 1);
    // Server commands wait for the operator, who must first confirm the movement area is clear.
    const dialog = page.getByRole('dialog'), confirm = dialog.getByRole('button', {name: 'Confirm', exact: true});
    const area = dialog.getByRole('checkbox', {name: /checked the movement area/});
    // cabinet.control approves manual commands but never goods movements.
    approvals = [{id: 'srv-0', state: 'pending', kind: 'PUT', action: 'OPEN', address: 2, quantity: 1}];
    await page.goto(base);
    await dialog.getByText('The current account cannot approve commands.', {exact: true}).waitFor();
    assert(await confirm.isDisabled());
    approvals = [{id: 'srv-1', state: 'pending', kind: null, action: 'CLOSE', address: 2}];
    await page.goto(base);
    await dialog.getByText('Close rack', {exact: true}).waitFor();
    assert(await confirm.isDisabled(), 'approval needs the movement area check');
    await area.check();
    assert(await confirm.isEnabled());
    approvals = [{id: 'srv-2', state: 'pending', kind: null, action: 'OPEN', address: 3}];
    await dialog.getByText('Open rack', {exact: true}).waitFor();
    assert(!await area.isChecked() && await confirm.isDisabled(), 'the check does not carry over to the next command');
    await area.check();
    await confirm.click();
    await dialog.getByText('Rack moving…', {exact: true}).waitFor();
    assert.equal(await dialog.getByText(/Simulation|connection lost/).count(), 0);
    approvals = [{...approvals[0], execution: 'completed', finished: true, device: {online: true, system_state: 'OPENED', is_moving: false}}];
    await dialog.getByText('The device finished.', {exact: true}).waitFor();
    approvals = [{id: 'srv-3', state: 'pending', kind: null, action: 'OPEN', address: 3}];
    await dialog.getByText('Open rack', {exact: true}).waitFor();
    await dialog.getByRole('button', {name: 'Cancel', exact: true}).click();
    await dialog.waitFor({state: 'hidden'});
    // Goods outcome: stays open until the Server records it, and can be reported again after a rejection.
    permissions = [...permissions, 'inventory.move'];
    const goods = {id: 'srv-4', state: 'approved', kind: 'PICK', action: 'OPEN', address: 2, quantity: 1, execution: 'completed', finished: true,
      awaiting_confirmation: true, confirmation: null, device: {online: true, system_state: 'OPENED', is_moving: false}};
    approvals = [goods];
    await page.goto(base);
    const success = dialog.getByRole('button', {name: 'Counted, successful', exact: true});
    const failure = dialog.getByRole('button', {name: 'Unsuccessful', exact: true});
    await success.waitFor();
    assert(await failure.isDisabled(), 'a failure needs a note');
    await success.click();
    await dialog.getByText(/waits for the Server/).waitFor();
    assert.equal(await success.count(), 0);
    approvals = [{...goods, confirmation: {state: 'rejected', success: true, error: 'Bin capacity exceeded'}}];
    await dialog.getByText(/The Server rejected the outcome/).waitFor();
    await dialog.getByRole('textbox').fill('Damaged');
    await failure.click();
    await dialog.getByText(/waits for the Server/).waitFor();
    assert.deepEqual(outcomes, [{success: true, note: 'Counted at the IPC.'}, {success: false, note: 'Damaged'}]);
    // Closing the dialog while the outcome is sent does not lose the later keep-open decision.
    await dialog.getByRole('button', {name: 'Close', exact: true}).click();
    await dialog.waitFor({state: 'hidden'});
    for (const [button, action] of [['Keep open', 'KEEP_OPEN'], ['Close cabinet', 'CLOSE']]) {
      approvals = [{...goods, id: 'srv-4', awaiting_confirmation: false, awaiting_decision: true, confirmation: {state: 'sending', success: true, error: null}}];
      await dialog.getByText('Keep the cabinet open or close it?', {exact: true}).waitFor();
      await page.waitForTimeout(3000);
      await dialog.getByRole('button', {name: button, exact: true}).click();
      await dialog.waitFor({state: 'hidden'});
      assert.equal(decisions.at(-1), action);
    }
    permissions = permissions.filter(permission => permission !== 'inventory.move');
    cabinet.rack_count = 5;
    await page.goto(base + 'cabinets');
    await page.getByText('IPC requires exactly one cabinet and six racks. Check the Server catalog.', {exact: true}).waitFor();
    assert.equal(await page.locator('.rack-operation-panel').count(), 0);
    cabinet.rack_count = 6;
    permissions = permissions.filter(permission => permission !== 'cabinet.control');
    await page.goto(base + 'cabinets');
    await page.locator('.rack-operation-panel').waitFor();
    assert.equal(await page.getByRole('button', {name: 'Open R1', exact:true}).count(), 0);
    assert.equal(await page.getByRole('button', {name: 'Ventilate cabinet', exact:true}).count(), 0);
    assert.deepEqual(errors, []);
    assert.equal(writes.filter(url => url.endsWith('/operator/device-commands')).length, 1);
    console.log('PASS: IPC six-rack layout, R3-default GAP, Open R1 sequential ESP32 plan and endpoint completion');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
