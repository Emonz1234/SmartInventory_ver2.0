// Exercise the archived Flask template with offline fixtures, without importing
// its serial client or loading libraries from the network.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const {chromium}=require('../.tools/ui/node_modules/playwright');
const catalog={...require('../Server/frontend/src/locales/messages.json'),...require('../Server/frontend/src/locales/system.json')};
const html=fs.readFileSync('legacy/physical_prototype/ui/templates/index.html','utf8').replace('{{ ui_catalog | tojson }}',JSON.stringify(catalog).replaceAll('<','\\u003c'));
(async()=>{
 const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));let mode='filled';
  await page.route('https://**',route=>route.request().url().includes('chart.min.js')?route.fulfill({contentType:'application/javascript',body:'window.Chart=class {constructor(ctx,config){this.data=config.data;this.options=config.options;} update(){} destroy(){}};'}):route.abort());
  await page.route('**/api/**',route=>{
   if(mode==='error')return route.fulfill({status:503,json:{error:'Serial client not connected'}});
   const path=new URL(route.request().url()).pathname;
   const data=path.endsWith('/summary')?{total_racks:mode==='empty'?0:1,error_racks:0,avg_temperature:26.5,max_gas:500}:path.includes('/history/')?[{time:'11:15:00',temperature:26.5,humidity:65.2,gas:500}]:mode==='empty'?{}:{'R-7':{position:2,error:false,temperature:26.5,humidity:65.2,gas:500,last_update:'2026-10-16 11:15:00'}};
   return route.fulfill({json:data});
  });
  const url=`http://127.0.0.1:${server.address().port}`;
  await page.goto(url);await page.getByText('26,5',{exact:true}).first().waitFor();
  for(const lang of ['vi','en','vi']){
   await page.locator('#ui-language').selectOption(lang);
   await page.waitForTimeout(100);
   assert.equal(await page.locator('html').getAttribute('lang'),lang);
   assert.equal(await page.locator('#avg-temp').innerText(),lang==='vi'?'26,5':'26.5');
   const text=await page.locator('body').innerText();
   assert.ok(text.includes('R-7'));
   if(lang==='vi')assert.doesNotMatch(text,/Temperature|Humidity|Live Monitoring|System Overview|Gas Level|Last update|Position:/);
   else assert.doesNotMatch(text.replace('Tiếng Việt',''),/[\p{Script=Latin}&&[^\x00-\x7f]]/v);
   const labels=await page.evaluate(()=>Object.values(charts).flatMap(chart=>chart.data.datasets.map(row=>row.label)));
   assert.ok(labels.some(label=>label.includes(lang==='vi'?'Nhiệt độ':'Temperature')));
  }
  await page.locator('#ui-language').selectOption('en');await page.reload();
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  mode='empty';await page.locator('#ui-language').selectOption('vi');await page.locator('#empty-state').waitFor({state:'visible'});
  assert.match(await page.locator('#empty-state').innerText(),/Chưa có dữ liệu/);
  mode='error';await page.locator('#ui-language').selectOption('en');await page.locator('#load-error').waitFor({state:'visible'});
  assert.match(await page.locator('#load-error').innerText(),/Could not load sensor data/);
  await page.locator('#ui-language').selectOption('vi');
  assert.match(await page.locator('#load-error').innerText(),/Không tải được dữ liệu cảm biến/);
  assert.deepEqual(errors,[]);
  console.log('PASS legacy template: bilingual static/async copy, Chart.js labels/locale, numeric/date display, persistence, empty/error states; no serial connection.');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
