// Isolated browser fixtures: no real API writes.
module.exports = async ({page, assert, failures, fs}) => {
  const out='test-results/server-frames';fs.mkdirSync(out,{recursive:true});
  let mode='many', revision=0, loads=0;
  await page.route('**/api/alarms?**',route=>route.fulfill({json:Array.from({length:mode==='many'?4:mode==='few'?1:0},(_,i)=>({id:i+1,device_id:'IPC01',code:'OBSTRUCTED',location:'Cabinet-long-location-'.repeat(12),created_at:'2026-10-06T08:00:00Z',source_type:'REAL'}))}));
  await page.route('**/api/inventory-overview**',route=>{
    loads++;
    return route.fulfill({json:{products:mode==='many'?Array.from({length:3},(_,i)=>({id:i+1,name:'Long-product-name-'.repeat(12),source_type:'REAL',quantity:revision,unit:'pcs',stock_status:'Low Stock'})):[],locations:[],devices:[],transactions:[],pending_sync:0}});
  });
  const load=async()=>{
    await page.evaluate(()=>sessionStorage.removeItem('server.navigation'));
    await page.reload();await page.locator('.attention-list').waitFor();
  };
  await load();
  assert.equal(await page.locator('.quick-actions button').count(),5);
  for(const label of await page.locator('.quick-actions button').allTextContents()) assert(!label.includes('→'));
  const list=page.locator('.attention-list');
  assert.equal(await list.evaluate(n=>n.scrollTop),0);
  const report=await list.evaluate(n=>{
    const s=getComputedStyle(n),first=n.firstElementChild.getBoundingClientRect(),box=n.getBoundingClientRect();
    return {boxSizing:s.boxSizing,overflow:s.overflowY,overflowAnchor:s.overflowAnchor,padding:s.padding,firstInset:first.top-box.top,scrollTop:n.scrollTop};
  });
  fs.writeFileSync(`${out}/computed.json`,JSON.stringify(report,null,2));
  assert(report.firstInset>=4);assert.equal(report.overflowAnchor,'none');
  for(const width of [1440,1024,768,375]) {
    await page.setViewportSize({width,height:900});
    await list.evaluate(n=>n.scrollTop=0);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert(await list.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    assert(await list.locator('.attention-item').evaluateAll(nodes=>nodes.every(n=>{
      const box=n.getBoundingClientRect();return [...n.children].every(c=>{
        const b=c.getBoundingClientRect();return b.left>=box.left&&b.right<=box.right+1&&b.top>=box.top&&b.bottom<=box.bottom+1;
      });
    })));
    await list.scrollIntoViewIfNeeded();
    await page.screenshot({path:`${out}/many-top-${width}.png`,fullPage:true});
    assert(await list.evaluate(n=>n.firstElementChild.getBoundingClientRect().top>=n.getBoundingClientRect().top+3));
    await list.evaluate(n=>n.scrollTop=n.scrollHeight);
    assert(await list.evaluate(n=>n.lastElementChild.getBoundingClientRect().bottom<=n.getBoundingClientRect().bottom-3));
    await page.screenshot({path:`${out}/many-bottom-${width}.png`,fullPage:true});
  }
  await list.evaluate(n=>n.scrollTop=150);
  const before=await list.evaluate(n=>n.scrollTop), count=loads;revision++;
  await page.waitForTimeout(10500);
  assert(loads>count,'Existing polling refreshed the data');
  assert.equal(await list.evaluate(n=>n.scrollTop),before,'Polling preserves inner scroll');
  for(const state of ['few','empty']) {
    mode=state;await load();
    assert.equal(await list.evaluate(n=>n.scrollTop),0);
    await page.screenshot({path:`${out}/${state}-375.png`,fullPage:true});
  }
  assert.deepEqual(failures,[]);
  console.log('PASS: five text-only quick actions, measured padded borders at both scroll ends, contained long text/buttons, initial scroll, polling retention, few/many/empty at desktop/tablet/phone. Mock APIs only.');
};
