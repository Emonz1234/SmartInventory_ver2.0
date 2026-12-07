const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../.tools/ui/node_modules/playwright');
const root = path.resolve('Server/frontend/dist');
function serve(req, res) {
  let file = path.resolve(root, new URL(req.url, 'http://localhost').pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.setHeader('Content-Type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
  res.end(fs.readFileSync(file));
}
(async () => {
  const servers = [http.createServer(serve), http.createServer(serve)];
  let browser;
  try {
    for (const server of servers) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const context = await browser.newContext();
    await context.route('**/api/**', route => route.fulfill({ json: { authenticated: false } }));
    const first = await context.newPage(), second = await context.newPage();
    const urls = servers.map(server => `http://127.0.0.1:${server.address().port}`);
    await first.goto(urls[0]);
    await first.locator('.language-trigger').waitFor();
    await first.locator('.language-trigger').click();
    await first.getByRole('menuitemradio', { name: 'English' }).click();
    await second.addInitScript(() => localStorage.setItem('smartInventory.language', 'vi'));
    await second.goto(urls[1]);
    await second.locator('.language-trigger').waitFor();
    assert.equal(await second.locator('html').getAttribute('lang'), 'en', 'Cookie overrides stale per-port preference');
    await second.locator('.language-trigger').click();
    await second.getByRole('menuitemradio', { name: 'Tiếng Việt' }).click();
    await first.evaluate(() => window.dispatchEvent(new Event('focus')));
    await first.waitForFunction(() => document.documentElement.lang === 'vi');
    await first.reload();
    await first.locator('.language-trigger').waitFor();
    assert.equal(await first.locator('html').getAttribute('lang'), 'vi');
    console.log('PASS same-host cross-port preference, focus synchronization and reload persistence.');
  } finally {
    await browser?.close();
    for (const server of servers) await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
