// Layout/data/navigation audit through isolated existing API fixtures.
module.exports = async ({page, nav, assert, failures, writes, reads, fs}) => {
  const out='test-results/server-overview';
  fs.mkdirSync(out,{recursive:true});
  const dashboard=page.locator('.operations-dashboard');
  await dashboard.locator('.operational-metrics article').first().waitFor();
  const primary=selector=>page.locator(selector).evaluate(n=>getComputedStyle(n).getPropertyValue('--color-primary').trim().toLowerCase());
  assert.equal(await primary('main'),'#6495ed');
  assert.equal(await primary('#server-navigation'),'#6495ed');
  assert.equal(await dashboard.locator('svg:not(.ui-icon)').count(),0,'no invented charts');
  const values=()=>dashboard.locator('.operational-metrics strong, .overview-health-metrics strong').allTextContents();
  // DOM health metrics precede the KPI row; both groups keep their original data calculations.
  assert.deepEqual(await dashboard.locator('.operational-metrics strong').allTextContents(),['1 / 1','1 / 1','6 / 6','1']);
  assert.deepEqual(await dashboard.locator('.overview-health-metrics strong').allTextContents(),['0','1','1']);
  const originals=(await values()).sort();
  const menu=()=>page.locator('#server-navigation button').evaluateAll(nodes=>nodes.map(n=>({label:n.textContent.trim(),icons:[...n.querySelectorAll('svg path')].map(p=>p.getAttribute('d'))})));
  const originalMenu=await menu();
  for(const width of [1920,1440,1366,1100,1024,800,768,390,320]) {
    await page.setViewportSize({width,height:900});
    assert.deepEqual((await values()).sort(),originals,'all seven metrics preserved');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no page overflow');
    if(width>1100) {
      const boxes=await dashboard.locator('.operational-metrics article').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().y));
      assert(boxes.every(y=>Math.abs(y-boxes[0])<1),'four cards in one row');
    }
    for(const heading of ['Quick actions','Needs attention','Device status','Recent activity'])
      assert(await dashboard.getByRole('heading',{name:heading,exact:true}).isVisible());
    await page.screenshot({path:`${out}/overview-${width}.png`,fullPage:true});
  }
  await page.setViewportSize({width:1440,height:900});
  assert.deepEqual(await menu(),originalMenu,'menu content and icons unchanged');
  await page.locator('.source-filter select').selectOption('ALL');
  await page.waitForFunction(()=>document.querySelector('.operational-metrics strong')?.textContent==='2 / 2');
  assert.deepEqual(await dashboard.locator('.operational-metrics strong').allTextContents(),['2 / 2','2 / 2','12 / 12','1']);
  await page.locator('.source-filter select').selectOption('REAL');
  await page.waitForFunction(()=>document.querySelector('.operational-metrics strong')?.textContent==='1 / 1');
  let refreshed=false;
  await page.route('**/api/dashboard?**',async route=>{refreshed=true;await route.fallback();});
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await dashboard.locator('.operational-metrics article').first().waitFor();
  assert(refreshed,'refresh still requests dashboard data');
  for(const [label,destination] of [['Receive stock','Stock Operations'],['Issue stock','Stock Operations'],['Find products / locations','Inventory'],['View devices','IPC Devices'],['View alerts','Alarms']]) {
    await dashboard.locator('.quick-actions').getByRole('button',{name:label,exact:true}).click();
    await page.waitForFunction(expected=>JSON.parse(sessionStorage.getItem('server.navigation'))?.page===expected,destination);
    assert.equal(await page.locator('main.server-overview').count(),0,'overview styles removed on navigation');
    assert.equal(await primary('main'),'#6495ed','other pages retain current theme');
    await nav('Overview');
    await dashboard.locator('.operational-metrics article').first().waitFor();
  }
  assert.deepEqual(failures,[]); assert.deepEqual(writes,[]);
  console.log('PASS: all seven metrics, nine widths, source updates, refresh, five actions, unchanged menu/icons, scoped palette and no writes.');
};
