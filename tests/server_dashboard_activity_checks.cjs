// Run via SERVER_DASHBOARD_ACTIVITY_AUDIT=1 node tests/server_layout_browser.cjs.
module.exports = async ({page, assert, failures, writes, fs}) => {
  const out = 'test-results/server-dashboard-activity';
  fs.mkdirSync(out, {recursive:true});
  const statuses = ['COMPLETED', 'FAILED', 'CANCELLED', 'AWAITING_CONFIRMATION', 'UNCERTAIN', 'COMPLETED'];
  let mode = 'full';
  const records = statuses.map((operation_status, index) => ({
    id:`activity-${90+index}`, item_id:1, product:index === 0 ? 'Product-with-a-very-long-name-'.repeat(8) : `Product ${index}`,
    kind:index % 2 ? 'PICK' : 'PUT', quantity:index === 0 ? 0 : index === 1 ? null : 12345,
    ipc_id:'IPC01', cabinet:index === 0 ? 'Cabinet-with-a-long-name-'.repeat(6) : 'Cabinet 01',
    rack:'Rack 01', source_type:'REAL', operation_status,
    created_at:index === 1 ? null : '2026-10-06T08:00:00Z',
  }));
  await page.route('**/api/inventory-overview**', async route => {
    if(mode === 'error') return route.fulfill({status:503,json:{error:'Unavailable'}});
    if(mode === 'loading') await new Promise(resolve => setTimeout(resolve,1200));
    return route.fulfill({json:{products:[{id:1,source_type:'REAL',unit:'pcs',stock_status:'Normal',is_active:true}],locations:[],devices:[],pending_sync:0,transactions:mode === 'empty' ? [] : records}});
  });
  const load = async () => {
    await page.evaluate(() => sessionStorage.removeItem('server.navigation'));
    await page.reload();
  };
  await load();
  const table = page.locator('.recent-activity-table'), rows=table.locator('tbody tr');
  await table.waitFor();
  assert.equal(await table.locator('th').count(),7);
  assert.equal(await rows.count(),5);
  assert.deepEqual(await rows.locator('td:first-child').allTextContents(),['1','2','3','4','5']);
  assert.equal((await rows.nth(0).locator('td').nth(3).innerText()).trim(),'0 pcs');
  assert.equal((await rows.nth(1).locator('td').nth(3).innerText()).trim(),'—');
  assert.equal(await rows.nth(1).locator('time').count(),0);
  assert.equal(await rows.nth(0).locator('time span').count(),2);
  assert((await rows.nth(0).locator('time').innerText()).includes('15:00:00'));
  assert.equal(await table.locator('.inv-chip').count(),5);
  for(let i=0;i<5;i++) assert.equal(await rows.nth(i).locator('.inv-chip').getAttribute('class').then(s=>s.includes(statuses[i].toLowerCase())),true);
  assert((await rows.nth(0).locator('td').nth(4).innerText()).includes('Real'));
  for(const width of [1440,1280,1024,768,375]) {
    await page.setViewportSize({width,height:900});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert(await table.evaluate(t=>[...t.tBodies[0].rows].every(r=>[...r.cells].every((c,i)=>getComputedStyle(r).display !== "table-row" || Math.abs(c.getBoundingClientRect().left-t.tHead.rows[0].cells[i].getBoundingClientRect().left)<1))));
    const wrapper=page.locator('.recent-activity-scroll');
    assert(await wrapper.evaluate(n=>n.scrollWidth<=n.clientWidth+1), `No horizontal scroll at ${width}`);
    assert(await table.locator(".recent-location > span").evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).whiteSpace === "nowrap")));
    await wrapper.scrollIntoViewIfNeeded();
    await page.screenshot({path:`${out}/activity-${width}.png`,fullPage:true});
  }
  await page.setViewportSize({width:1440,height:900});
  await rows.first().locator('button').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('server.navigation'))?.page==='Transactions');
  let navigation=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('server.navigation')));
  assert.equal(navigation.filters.transaction_id,'activity-90');
  assert.equal(navigation.filters.source_type,'REAL');
  await load(); await table.waitFor();
  await page.getByRole('button',{name:'View history →',exact:true}).click();
  await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('server.navigation'))?.page==='Transactions');
  mode='empty'; await load(); await table.waitFor();
  assert.equal(await table.locator('tbody td[colspan="7"]').innerText(),'No recent activity.');
  mode='error'; await load();
  await page.locator('.operations-dashboard [role="alert"]').first().waitFor();
  assert.equal(await table.count(),0);
  mode='loading'; await load();
  assert.equal(await table.count(),0); await table.waitFor();
  assert.deepEqual(failures,[]); assert.equal(writes.length,0);
  console.log('PASS: seven columns, first five records/order, STT, zero/missing/unit, statuses, source text, timezone, native alignment/contained scroll at five widths, keyboard detail/history links, empty/loading/error. Mock APIs only.');
};
