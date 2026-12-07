// Browser interaction checks with controlled API responses. Actual RBAC/password
// enforcement and synchronization are covered by inventory.test_roles.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../.tools/ui/node_modules/playwright');
const common = ['dashboard.view', 'environment.view', 'alarm.view'];
const technical = [...common, 'ipc.view', 'ipc.manage', 'cabinet.view', 'cabinet.control', 'alarm.acknowledge', 'system.manage'];
const stock = [...common, 'inventory.view', 'inventory.create', 'inventory.update', 'inventory.delete', 'inventory.move'];
const all = [...new Set([...technical, ...stock, 'user.view', 'user.manage', 'role.manage', 'audit.view'])];
const policy = { permissions: all, required: ['environment.view', 'alarm.view'], business_roles: { Operator: technical, Storekeeper: stock } };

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
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    page.setDefaultTimeout(8000);
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    let roles = [
      { id: 91, name: 'Admin', business_role: 'Admin', editable: false, permissions: all.map(permission => ({ permission, scope: 'ALL' })) },
      { id: 127, name: 'Operator', business_role: 'Operator', editable: true, permissions: technical.map(permission => ({ permission, scope: 'ALL' })) },
      { id: 284, name: 'Storekeeper', business_role: 'Storekeeper', editable: true, permissions: stock.map(permission => ({ permission, scope: 'ALL' })) },
    ];
    await page.addInitScript(() => {
      localStorage.setItem('smartInventory.language', 'vi');
      sessionStorage.setItem('server.navigation', JSON.stringify({ page: 'Roles & Permissions', filters: {} }));
    });
    await page.route('**/api/**', async route => {
      const req = route.request(), endpoint = new URL(req.url()).pathname.slice(5);
      if (endpoint === 'session') return route.fulfill({ json: { authenticated: true, username: 'current-admin', role: 'Admin', grants: Object.fromEntries(all.map(p => [p, ['ALL']])) } });
      if (endpoint === 'permissions') return route.fulfill({ json: policy });
      if (endpoint === 'roles' && req.method() === 'GET') return route.fulfill({ json: roles });
      if (endpoint === 'roles') {
        const data = req.postDataJSON(); writes.push({ method: req.method(), data });
        await new Promise(resolve => setTimeout(resolve, 250));
        if (req.method() === 'PATCH' && data.password !== 'correct-password')
          return route.fulfill({ status: 400, json: { error: 'Mật khẩu Admin không đúng. Nội dung chỉnh sửa chưa được lưu.' } });
        const saved = { ...data, id: data.id || 300 + roles.length, editable: true };
        delete saved.password;
        roles = req.method() === 'POST' ? [...roles, saved] : roles.map(r => r.id === saved.id ? saved : r);
        return route.fulfill({ status: req.method() === 'POST' ? 201 : 200, json: saved });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const create = page.getByRole('button', { name: 'Tạo vai trò', exact: true });
    await create.waitFor();
    await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Tạo vai trò')?.disabled);
    const section = page.locator('.role-management');
    assert.deepEqual(await section.locator('tbody tr td:first-child').allTextContents(), ['1', '2', '3']);
    assert.equal(await section.locator('tbody tr').first().getByRole('button', { name: 'Sửa', exact: true }).count(), 0);
    const dialogs = page.locator('dialog[open]');
    const top = () => dialogs.last();
    const closeOutside = () => page.mouse.click(2, 2);
    const detailButton = section.getByRole('button', { name: 'Chi tiết phân quyền' }).first();
    for (const close of ['outside', 'escape', 'x', 'button']) {
      await detailButton.click();
      await top().getByRole('heading', { name: 'Admin', exact: true }).waitFor();
      assert.ok(await top().locator('.inv-chip').count() > 10);
      assert.ok(await top().getByRole('heading', { name: 'Hàng hóa và xuất nhập', exact: true }).count());
      if (close === 'outside') await closeOutside();
      else if (close === 'escape') await page.keyboard.press('Escape');
      else if (close === 'x') await top().getByRole('button', { name: 'Đóng popup', exact: true }).click();
      else await top().getByRole('button', { name: 'Đóng', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('dialog[open]'));
      assert.equal(await detailButton.evaluate(node => node === document.activeElement), true);
    }
    console.log('PASS details: Vietnamese chips, grouping, four close methods and focus restoration');

    await create.click();
    await top().getByLabel('Tên vai trò', { exact: true }).fill('Kho ca chiều');
    await top().getByLabel('Nhóm nghiệp vụ', { exact: true }).selectOption('Storekeeper');
    const inventory = top().getByRole('checkbox', { name: 'Xem hàng hóa và tồn kho', exact: true });
    await inventory.check();
    await top().getByRole('button', { name: /Bỏ quyền Xem hàng hóa và tồn kho/ }).click();
    assert.equal(await inventory.isChecked(), false);
    await inventory.check();
    assert.equal(await top().getByRole('checkbox', { name: /Xem số liệu môi trường/ }).isDisabled(), true);
    // Tab stays within the native modal.
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.querySelector('dialog[open]').contains(document.activeElement)), true);
    await top().getByRole('button', { name: 'Lưu', exact: true }).click();
    await top().getByRole('heading', { name: 'Xác nhận lưu vai trò' }).waitFor();
    assert.match(await top().textContent(), /Kho ca chiều.*3 quyền đã chọn/s);
    assert.equal(writes.length, 0);
    await top().getByRole('button', { name: 'Hủy', exact: true }).click();
    assert.equal(await top().getByLabel('Tên vai trò', { exact: true }).inputValue(), 'Kho ca chiều');
    assert.equal(await inventory.isChecked(), true);
    assert.equal(writes.length, 0);
    // Canceling discard retains every field.
    await page.keyboard.press('Escape');
    await top().getByRole('button', { name: 'Tiếp tục chỉnh sửa', exact: true }).click();
    assert.equal(await top().getByLabel('Tên vai trò', { exact: true }).inputValue(), 'Kho ca chiều');
    await top().getByRole('button', { name: 'Lưu', exact: true }).click();
    const confirm = top().getByRole('button', { name: 'Xác nhận', exact: true });
    await confirm.click();
    assert.equal(await top().getByRole('button', { name: 'Đang lưu…', exact: true }).isDisabled(), true);
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    assert.equal(writes.length, 1);
    await section.getByRole('cell', { name: 'Kho ca chiều', exact: true }).waitFor();
    console.log('PASS create: profile boundaries, chip removal, confirmation cancellation, dirty prompt, saving and table refresh');

    const operatorRow = section.locator('tr').filter({ has: page.getByRole('cell', { name: 'Operator', exact: true }) });
    await operatorRow.getByRole('button', { name: 'Sửa', exact: true }).click();
    assert.equal(await top().getByLabel('Tên vai trò', { exact: true }).inputValue(), 'Operator');
    await top().getByLabel('Tên vai trò', { exact: true }).fill('Kỹ thuật ca tối');
    await top().getByRole('button', { name: /Bỏ quyền Điều khiển thủ công qua IPC/ }).click();
    await top().getByRole('button', { name: 'Lưu', exact: true }).click();
    await top().getByLabel('Mật khẩu Admin đang đăng nhập', { exact: true }).fill('wrong-password');
    await top().getByRole('button', { name: 'Xác nhận', exact: true }).click();
    await top().getByRole('alert').filter({ hasText: /Mật khẩu .*không đúng/ }).waitFor();
    assert.equal(await top().getByLabel('Tên vai trò', { exact: true }).inputValue(), 'Kỹ thuật ca tối');
    assert.equal(await top().getByRole('checkbox', { name: 'Điều khiển thủ công qua IPC', exact: true }).isChecked(), false);
    assert.equal(roles.find(r => r.id === 127).name, 'Operator');
    await top().getByRole('button', { name: 'Lưu', exact: true }).click();
    await top().getByLabel('Mật khẩu Admin đang đăng nhập', { exact: true }).fill('correct-password');
    await top().getByRole('button', { name: 'Xác nhận', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await section.getByRole('cell', { name: 'Kỹ thuật ca tối', exact: true }).waitFor();
    assert.equal(writes.length, 3);
    assert.equal(roles.find(r => r.id === 127).permissions.some(g => g.permission === 'cabinet.control'), false);
    console.log('PASS edit: prefill, wrong password preserves draft, current Admin password confirmation and successful refresh');

    await create.click();
    await top().getByLabel('Tên vai trò', { exact: true }).fill('kHO CA CHIỀU');
    await top().getByRole('button', { name: 'Lưu', exact: true }).click();
    await top().getByRole('alert').filter({ hasText: 'Tên vai trò đã tồn tại' }).waitFor();
    assert.equal(writes.length, 3);
    await closeOutside();
    await top().getByRole('button', { name: 'Bỏ thay đổi', exact: true }).click();

    await page.setViewportSize({ width: 390, height: 650 });
    await create.click();
    const bounds = await top().boundingBox();
    assert.ok(bounds.width <= 390 && bounds.height <= 650);
    assert.equal(await top().evaluate(n => n.scrollHeight > n.clientHeight), true);
    await top().getByLabel('Tên vai trò', { exact: true }).fill('Bản nháp điện thoại');
    await closeOutside();
    await top().getByRole('button', { name: 'Tiếp tục chỉnh sửa', exact: true }).click();
    assert.equal(await top().getByLabel('Tên vai trò', { exact: true }).inputValue(), 'Bản nháp điện thoại');
    await page.screenshot({ path: '.tools/role-editor-mobile.png' });
    await page.keyboard.press('Escape');
    await top().getByRole('button', { name: 'Bỏ thay đổi', exact: true }).click();
    assert.deepEqual(errors, []);
    console.log('PASS validation and responsive modal: duplicate name, outside dirty prompt, scrolling and no runtime errors');
    await page.close();
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
