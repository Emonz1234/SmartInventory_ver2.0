// Isolated Server theme audit; no requests reach the live API.
module.exports = async ({ page, nav, assert, failures, fs }) => {
  const out = 'test-results/server-theme';
  fs.mkdirSync(out, {recursive:true});
  const oldColors = ['rgb(230, 230, 250)', 'rgb(213, 213, 242)', 'rgb(196, 196, 234)', 'rgb(195, 177, 225)', 'rgb(179, 155, 215)', 'rgb(165, 138, 205)', 'rgb(37, 99, 235)', 'rgb(29, 78, 216)', 'rgb(239, 246, 255)', 'rgb(147, 197, 253)', 'rgb(8, 124, 120)', 'rgb(6, 117, 111)', 'rgb(11, 118, 110)', 'rgb(228, 243, 241)', 'rgb(238, 247, 246)'];
  const check = async name => {
    assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase()), '#6495ed');
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(248, 250, 252)');
    const stale = await page.locator('main *, aside *, dialog[open] *').evaluateAll((nodes, old) => nodes.filter(n=>{
      if(!n.getClientRects().length) return false;
      const s=getComputedStyle(n);return [s.color,s.backgroundColor,s.borderColor].some(c=>old.includes(c));
    }).map(n=>n.tagName+'.'+n.className),oldColors);
    assert.deepEqual(stale,[],name+' retains old branding');
    await page.screenshot({path:`${out}/${name}.png`,fullPage:true});
  };
  await page.getByRole('heading',{name:'Quick actions',exact:true}).waitFor();
  await check('dashboard');
  for (const name of ['Products','Categories','Receive / Issue','Transaction history','System structure','Maintenance','Environment overview','Sensors','Environmental alerts','Measurement history','Alerts & incidents','Data synchronization','Activity log','Users','Roles & permissions','System settings']) {
    await nav(name); await page.waitForTimeout(200); await check(name.replaceAll(/[^a-zA-Z]+/g,'-'));
  }
  await nav('Products');
  await page.locator('.product-details-button').first().click();
  await page.locator('dialog[open]').waitFor();
  assert.equal(await page.locator('dialog[open]').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(255, 255, 255)');
  await check('product-details');
  await page.locator('dialog[open] .product-modal-footer button').click();
  await page.locator('.inventory-product-table tbody tr').first().getByRole('button',{name:'Actions',exact:true}).click();
  const receive=page.locator('dialog[open]').getByRole('button',{name:'Receive stock',exact:true});
  assert.equal(await receive.evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(100, 149, 237)');
  assert.equal(await receive.evaluate(n=>getComputedStyle(n).color),'rgb(11, 25, 48)');
  await receive.hover();
  assert.equal(await receive.evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(88, 137, 227)');
  await page.evaluate(() => document.addEventListener('click', e => { e.preventDefault(); e.stopImmediatePropagation(); }, {capture:true, once:true}));
  await page.mouse.down();
  assert.equal(await receive.evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(80, 128, 216)');
  await page.mouse.up();
  await page.mouse.move(0,0);
  await receive.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await receive.evaluate(n=>getComputedStyle(n).outlineColor),'rgb(49, 93, 168)');
  await check('product-actions');
  for (const width of [1440,1024,768,375]) {
    await page.setViewportSize({width,height:900});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:`${out}/actions-${width}.png`,fullPage:true});
  }
  assert.deepEqual(failures,[]);
  console.log('PASS: theme tokens, 17 pages, product modals, no old branding, primary/hover/focus colors, four widths. Mock APIs only.');
};

