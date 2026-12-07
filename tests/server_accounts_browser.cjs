// Browser interaction contract; actual authorization/hash checks use Django tests.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../.tools/ui/node_modules/playwright');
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
    const page = await browser.newPage(); page.setDefaultTimeout(8000);
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    let rows = Array.from({ length: 21 }, (_, i) => ({ id: 100 + i * 3, username: `user${i}`, email: '', role: 'Storekeeper', role_names: ['Storekeeper'], is_active: true }));
    await page.addInitScript(() => { localStorage.setItem('smartInventory.language', 'vi'); sessionStorage.setItem('server.navigation', JSON.stringify({ page: 'Users', filters: {} })); });
    await page.route('**/api/**', async route => {
      const req = route.request(), url = new URL(req.url()), endpoint = url.pathname.slice(5);
      if (endpoint === 'session') return route.fulfill({ json: { authenticated: true, username: 'admin', role: 'Admin', grants: { 'user.view': ['ALL'], 'user.manage': ['ALL'] } } });
      if (endpoint === 'roles') return route.fulfill({ json: [{ id: 1, name: 'Storekeeper', business_role: 'Storekeeper' }, { id: 2, name: 'Admin', business_role: 'Admin' }] });
      if (endpoint === 'users' && req.method() === 'GET') return route.fulfill({ json: rows });
      if (endpoint === 'users') {
        const data = req.postDataJSON();
        if (url.searchParams.has('validate')) return route.fulfill({ json: { valid: true } });
        writes.push(data);
        await new Promise(resolve => setTimeout(resolve, 100));
        if (data.admin_password !== 'correct') return route.fulfill({ status: 400, json: { error: 'Admin password is incorrect. No changes were saved.' } });
        const id = data.id || 999;
        if (req.method() === 'DELETE') rows = rows.filter(r => r.id !== id);
        else { const saved = { ...data, id, role_names: [data.role] }; delete saved.password; delete saved.admin_password;
          rows = req.method() === 'POST' ? [...rows, saved] : rows.map(r => r.id === id ? saved : r); }
        return route.fulfill({ json: { id } });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const add = page.getByRole('button', { name: 'Thêm người dùng', exact: true }); await add.waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.account-table tbody tr').length === 10);
    const cells = () => page.locator('.account-table tbody tr td:first-child').allTextContents();
    assert.deepEqual(await cells(), Array.from({ length: 10 }, (_, i) => String(i + 1)));
    await add.click();
    await page.locator('dialog[open] input[name=username]').fill('user0');
    await page.locator('dialog[open] input[name=password]').fill('New-secret-834!');
    await page.locator('dialog[open]').getByRole('button', { name: 'Lưu', exact: true }).click();
    await page.locator('dialog[open]').getByRole('alert').waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 1);
    assert.equal(writes.length, 0);
    await page.locator('dialog[open]').getByRole('button', { name: 'Hủy', exact: true }).click();
    const next = page.getByRole('button', { name: 'Sau', exact: true });
    await next.click(); assert.equal((await cells())[0], '11'); await next.click(); assert.deepEqual(await cells(), ['21']);
    await page.getByRole('button', { name: 'Xóa', exact: true }).click();
    const top = () => page.locator('dialog[open]').last();
    assert.equal(await top().locator('input[type=password]').count(), 0);
    await top().getByRole('button', { name: 'Hủy', exact: true }).click(); assert.equal(writes.length, 0);
    await page.getByRole('button', { name: 'Xóa', exact: true }).click();
    await top().getByRole('button', { name: 'Xác nhận xóa', exact: true }).click();
    await top().getByRole('button', { name: 'Hủy', exact: true }).click(); assert.equal(writes.length, 0);
    await top().getByRole('button', { name: 'Xác nhận xóa', exact: true }).click();
    await top().locator('input[type=password]').fill('wrong'); await top().getByRole('button', { name: 'Xác nhận', exact: true }).click();
    await top().getByRole('alert').waitFor(); assert.equal(rows.length, 21);
    await top().locator('input[type=password]').fill('correct'); await top().getByRole('button', { name: 'Xác nhận', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.account-pagination').textContent.includes('2 / 2'));
    assert.equal((await cells())[0], '11');
    for (const editing of [false, true]) {
      if (editing) await page.getByRole('button', { name: 'Sửa', exact: true }).first().click(); else await add.click();
      assert.equal(await page.locator('dialog[open]').count(), 1);
      assert.equal(await top().getByText('Xác nhận bằng mật khẩu Admin', { exact: true }).count(), 0);
      await top().locator('input[name=username]').fill(editing ? 'edited' : 'created');
      if (!editing) await top().locator('input[name=password]').fill('New-secret-834!');
      await top().getByRole('button', { name: 'Lưu', exact: true }).click();
      await top().getByRole('heading', { name: 'Xác nhận bằng mật khẩu Admin' }).waitFor();
      const count = writes.length;
      await top().getByRole('button', { name: 'Hủy', exact: true }).click(); assert.equal(writes.length, count);
      assert.equal(await top().locator('input[name=username]').inputValue(), editing ? 'edited' : 'created');
      await top().getByRole('button', { name: 'Lưu', exact: true }).click();
      await top().locator('input[autocomplete=current-password]').fill('wrong'); await top().getByRole('button', { name: 'Xác nhận', exact: true }).click();
      await top().getByRole('alert').waitFor();
      await top().locator('input[autocomplete=current-password]').fill('correct'); await top().getByRole('button', { name: 'Xác nhận', exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0);
    }
    const addBox = await add.boundingBox(), tableBox = await page.locator('.account-table').boundingBox(), pagerBox = await page.locator('.account-pagination').boundingBox();
    assert(addBox.y < tableBox.y && pagerBox.y > tableBox.y);
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.locator('.language-trigger').click();
    await page.getByRole('menuitemradio', { name: 'English' }).click();
    await page.getByRole('button', { name: 'Add user', exact: true }).waitFor();
    assert.equal(await page.getByRole('columnheader', { name: 'Actions', exact: true }).count(), 1);
    assert.deepEqual(errors, []);
    console.log('PASS: STT, pagination, positions, create/edit/delete, cancel/wrong/correct password, mobile.');
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(e => { console.error(e); process.exitCode = 1; });
