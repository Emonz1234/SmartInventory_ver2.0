// Isolated audit-log layout and clear-filter behavior; APIs are intercepted.
module.exports = async ({page, nav, assert, failures, writes, fs}) => {
  await nav('Activity log');
  const filters = page.locator('.audit-record-filters');
  await filters.waitFor();
  fs.mkdirSync('test-results/server-audit-filters', {recursive:true});
  for (const width of [1920,1366,1200,1024,800,768,600,390]) {
    await page.setViewportSize({width,height:900});
    const boxes = await filters.locator('select, input, button').evaluateAll(nodes => nodes.map(n => {
      const r=n.getBoundingClientRect(); return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height};
    }));
    assert.equal(boxes.length,7);
    const bounds=await filters.evaluate(n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return {right:r.right-parseFloat(s.paddingRight)-parseFloat(s.borderRightWidth),gap:s.gap};});
    const button=boxes.at(-1);
    assert.equal(bounds.gap,'16px');
    assert(Math.abs(button.right-bounds.right)<1,'clear button right aligned');
    boxes.forEach(b=>assert.equal(b.height,width<=600?42:40));
    if(width>1200) boxes.forEach(b=>assert(Math.abs(b.bottom-button.bottom)<1,'single row on desktop'));
    if(width<=600) assert(Math.abs(button.width-boxes[0].width)<1,'full width on phone');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:`test-results/server-audit-filters/${width}.png`,fullPage:true});
  }
  await filters.locator('select').first().selectOption('Operator');
  await filters.locator('input').first().fill('2099-01-01T00:00');
  assert.equal(await page.locator('.audit-history tbody tr').count(),0);
  await filters.getByRole('button',{name:'Clear filters',exact:true}).click();
  assert.deepEqual(await filters.locator('input, select').evaluateAll(nodes=>nodes.map(n=>n.value)),['','','','','','']);
  assert(await page.locator('.audit-history tbody tr').count()>0,'rows restored after clear');
  assert.deepEqual(failures,[]);
  assert.deepEqual(writes,[]);
  console.log('PASS: activity-log filter layout at eight widths, clear restores fields and rows; mock APIs only.');
};
