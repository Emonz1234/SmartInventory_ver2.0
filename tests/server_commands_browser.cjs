const assert=require('node:assert/strict');
const http=require('node:http'), fs=require('node:fs'), path=require('node:path');
const {chromium}=require('../.tools/ui/node_modules/playwright');
(async()=>{
 const dist=path.resolve('Server/frontend/dist');
 const server=http.createServer((req,res)=>{let file=path.resolve(dist,new URL(req.url,'http://localhost').pathname.slice(1));if(!file.startsWith(dist+path.sep)||!fs.existsSync(file)||fs.statSync(file).isDirectory())file=path.join(dist,'index.html');res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(file));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({channel:'chrome',headless:true});try{
 const page=await browser.newPage();const failures=[];page.on('pageerror',e=>failures.push(e.message));
 let operations=[],commands=0,serial=true;
 await page.addInitScript(()=>{
  localStorage.setItem('smartInventory.language','en');
  sessionStorage.setItem('server.navigation',JSON.stringify({page:'Racks',filters:{}}));
 });
 const openRack=async()=>{
  await page.locator('.ipc-tree > summary').first().click();
  await page.locator('.cabinet-tree > summary').first().click();
  await page.getByRole('button',{name:/^Rack 3/}).click();
 };
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url());if(!url.pathname.startsWith('/api/'))return route.continue();
  const name=url.pathname.slice(5);let json=[];
  if(name==='session')json={authenticated:true,username:'UI test',grants:Object.fromEntries(['dashboard.view','cabinet.view','cabinet.control'].map(k=>[k,['ALL']]))};
  else if(name==='dashboard')json={online:1,ipcs:1,cabinet_groups:1,racks:6};
  else if(name==='rack-status')json=[{id:3,name:'Rack 3',cabinet:'Cabinet 1',ipc_id:'test-sim',source_type:'SIMULATION',online:true,serial_connected:serial,synchronized:true,configuration_status:'configured',address:3}];
  else if(name==='operations')json=operations;
  else if(name==='racks/3/commands'){
   commands++;assert.equal(req.postDataJSON().command,'OPEN');
   operations=[{id:'test-command',device_id:'test-sim',rack_id:3,kind:'OPEN',state:'queued',execution_state:'awaiting_device',source_type:'SIMULATION'}];json={id:'test-command',state:'queued'};
  }
  await route.fulfill({json});
 });
 await page.goto(`http://127.0.0.1:${server.address().port}`); await openRack();
 const open=page.getByRole('button',{name:'Open',exact:true});await open.click();
 fs.mkdirSync('test-results/server-commands',{recursive:true});
 for(const width of [1440,1024,768,375]){
  await page.setViewportSize({width,height:900});
  const bounds=await page.locator('.confirm-dialog').boundingBox();assert(bounds.x>=0&&bounds.x+bounds.width<=width&&bounds.height<=900);
  await page.screenshot({path:`test-results/server-commands/confirm-${width}.png`});
 }
 await page.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(commands,0);
 await open.click();await page.getByRole('button',{name:'Confirm',exact:true}).click();
 await page.getByText(/Waiting for actual device feedback/).waitFor();assert.equal(commands,1);assert(await open.isDisabled());
 assert.equal(await page.getByText(/Device confirmed completion/).count(),0);
 operations=[{...operations[0],state:'sent',execution_state:'completed'}];await page.getByText(/Device confirmed completion/).waitFor();assert(await open.isDisabled());
 operations=[{...operations[0],state:'uncertain',execution_state:'timeout'}];await page.getByText(/Response timeout/).first().waitFor();assert.equal(commands,1);
 serial=false;operations=[];await page.reload();await openRack();
 await page.getByText(/Serial is disconnected from Simulation/).waitFor();assert(await page.getByRole('button',{name:'Open',exact:true}).isDisabled());assert.equal(commands,1);
 assert.deepEqual(failures,[]);console.log('PASS: actual Server buttons/payload, waiting vs device completion, pending duplicate guard, timeout and disconnected Serial notice. UI uses mocked API only.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}})().catch(e=>{console.error(e);process.exitCode=1;});
