// Shared browser harness intercepts all APIs, including any form requests.
module.exports = async ({page, nav, assert, failures, writes, fs}) => {
  const out='test-results/server-editor-forms';
  fs.mkdirSync(out,{recursive:true});
  const check = async name => {
    for(const width of [1440,1024,768,390,320]) {
      await page.setViewportSize({width,height:900});
      const form=page.locator('form.editor-form').last();
      await form.waitFor();
      const issues=await form.evaluate(form=>{
        const errors=[],r=form.getBoundingClientRect(),s=getComputedStyle(form);
        if(s.boxSizing!=='border-box')errors.push('box sizing');
        if(parseFloat(s.paddingLeft)<20||parseFloat(s.paddingLeft)>24)errors.push('padding');
        if(s.borderRadius!=='12px')errors.push('radius');
        if(form.scrollWidth>form.clientWidth)errors.push('form overflow');
        const fields=form.querySelector('fieldset'),g=getComputedStyle(fields);
        if(g.rowGap!=='20px'||g.columnGap!=='16px')errors.push('field spacing');
        for(const n of form.querySelectorAll('fieldset > label, fieldset > .actions, input, select, textarea')) {
          if(!n.getClientRects().length)continue;
          const b=n.getBoundingClientRect();
          if(b.left<r.left+19||b.right>r.right-19||b.bottom>r.bottom-19)errors.push('content outside padding: '+n.tagName);
          if(n.matches('input:not([type=checkbox]),select')&&b.height!==40)errors.push('control height');
        }
        const actions=fields.querySelector('.actions');
        if(getComputedStyle(actions).paddingTop!=='20px')errors.push('actions spacing');
        if(document.documentElement.scrollWidth>innerWidth)errors.push('page overflow');
        return errors;
      });
      assert.deepEqual(issues,[],`${name} at ${width}`);
      await page.screenshot({path:`${out}/${name}-${width}.png`,fullPage:true});
    }
  };
  await nav('Products');
  await page.getByRole('button',{name:/Add product/}).click();
  await check('product');
  await page.setViewportSize({width:1440,height:900});
  await nav('Categories');
  await page.locator('.category-manager tbody').getByRole('button',{name:'Edit',exact:true}).first().click();
  await check('category');
  const form=page.locator('form.editor-form');
  await form.locator('input[name=name]').fill('Layout preview');
  await form.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(await page.locator('form.editor-form').count(),0);
  assert.deepEqual(failures,[]);
  assert.deepEqual(writes,[]);
  console.log('PASS: product/category forms at five widths; border, padding, gaps, heights, actions, cancellation and no overflow. Mock APIs only.');
};
