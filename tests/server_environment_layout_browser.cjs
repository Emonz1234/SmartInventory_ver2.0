// UI contract/visual tests use isolated API fixtures; no live Server writes.
const {chromium}=require('../.tools/ui/node_modules/playwright');
const assert=require('node:assert/strict'), http=require('node:http'), fs=require('node:fs'), path=require('node:path');
(async()=>{
 const dist=path.resolve('Server/frontend/dist');
 const server=http.createServer((req,res)=>{let file=path.resolve(dist,new URL(req.url,'http://localhost').pathname.slice(1));if(!file.startsWith(dist+path.sep)||!fs.existsSync(file)||fs.statSync(file).isDirectory())file=path.join(dist,'index.html');res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(file));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 try{
  browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage({viewport:{width:1366,height:768}});page.setDefaultTimeout(15000);
  const failures=[],writes=[],reads=[];page.on('pageerror',e=>failures.push(String(e)));
  const permissions=['dashboard.view','ipc.view','ipc.manage','cabinet.view','cabinet.control','inventory.view','inventory.create','inventory.update','inventory.move','environment.view','alarm.view','alarm.acknowledge','audit.view','user.view','user.manage','role.manage','system.manage'];
  let categories=[{id:1,code:'PARTS',name:'Parts',is_active:true}], nextProductId=2;
  let grants=Object.fromEntries(permissions.map(p=>[p,['ALL']])), operations=[], apiFailure=false, envCase='normal';
  const devices=['REAL','SIMULATION'].map((source_type,i)=>({id:i?'IPCSIM':'IPC01',name:i?'Simulation IPC':'Warehouse IPC',source_type,online:true,serial_connected:true,synchronized:true,last_seen:'2026-10-06T08:00:00Z',last_sync:'2026-10-06T08:00:00Z',cabinet_group_count:1,racks:6,enabled:true}));
  const racks=devices.flatMap((d,index)=>Array.from({length:6},(_,i)=>({id:index*6+i+1,cabinet_id:index+1,cabinet:`Cabinet 0${index+1}`,name:`Rack 0${i+1}`,ipc_id:d.id,source_type:d.source_type,online:true,serial_connected:true,synchronized:true,state:'IDLE',configuration_status:'configured',rack_index:i+1,cabinet_index:index+1,last_update:'2026-10-06T08:00:00Z'})));
  const locations=devices.map((d,index)=>({id:index+1,ipc_id:d.id,cabinet_id:index+1,cabinet:`Cabinet 0${index+1}`,rack_id:index*6+1,rack:'Rack 01',rack_index:1,cabinet_index:index+1,location_code:'A01',shelf:'S1',path:`${d.id} / Cabinet 0${index+1} / Rack 01`,source_type:d.source_type,quantity:5,capacity:100,status:'AVAILABLE',sync_status:'Synced',goods:[{item_id:1,name:'Bearing',quantity:5,available_quantity:5}]}));
  const products=devices.map((d,index)=>({id:1,name:'Bearing',sku:'BR-01',barcode:'123',unit:'pcs',category:'Parts',category_id:1,is_active:true,source_type:d.source_type,quantity:5,available_quantity:5,min_stock:10,max_stock:100,stock_status:'Low Stock',sync_status:'Synced',locations:[{...locations[index],occupied_quantity:5,available_quantity:5}],last_updated:'2026-10-06T08:00:00Z'}));
  await page.addInitScript(()=>{if(!localStorage.getItem('smartInventory.language'))localStorage.setItem('smartInventory.language','en');});
  await page.route('**/api/**',async route=>{
   const req=route.request(),url=new URL(req.url()),name=url.pathname.slice(5),method=req.method();let json=[];
   const scope=url.searchParams.get('source_type')||'REAL', filter=rows=>rows.filter(r=>scope==='ALL'||r.source_type===scope);
   if(method==='GET')reads.push(name);else writes.push({name,method,body:req.postDataJSON()});
   if(name==='session')json={authenticated:method!=='DELETE',username:'Operator test',grants};
   else if(apiFailure)return route.fulfill({status:503,json:{error:'Connection unavailable'}});
   else if(name==='dashboard')json={ipcs:filter(devices).length,online:filter(devices).length,cabinet_groups:filter(devices).length,racks:filter(racks).length,active_alarms:1};
   else if(name==='inventory-overview')json={products:filter(products),locations:filter(locations),devices:filter(devices),pending_sync:1,transactions:[{id:'recent-1',item_id:1,product:'Bearing',kind:'PUT',quantity:2,ipc_id:'IPC01',cabinet:'Cabinet 01',rack:'Rack 01',source_type:'REAL',operation_status:'COMPLETED',created_at:'2026-10-06T08:00:00Z'}]};
   else if(name==='ipcs')json=filter(devices);
   else if(name==='rack-status')json=filter(racks);
   else if(name==='cabinet-groups')json=[{id:1,name:'Cabinet 01',source_type:scope,code:'C01',configuration_status:'configured',racks:6}];
   else if(name==='alarms')json=[{id:1,device_id:'IPC01',rack_id:1,source_type:'REAL',severity:'ERROR',code:'OBSTRUCTED',active:true,created_at:'2026-10-06T08:00:00Z'}];
   else if(name==='operations'&&method==='POST'){const body=req.postDataJSON();assert.equal(body.item_id,1);assert.equal(body.bin_id,1);assert.equal(body.rack_id,1);assert.equal(body.device_id,'IPC01');assert(['PUT','PICK'].includes(body.kind));assert.equal(body.quantity,body.kind==='PUT'?2:3);operations=[{id:body.kind==='PUT'?'workflow-1':'workflow-2',device_id:'IPC01',rack_id:1,kind:body.kind,quantity:body.quantity,state:'sent',execution_state:'moving',source_type:'REAL',created_at:'2026-10-06T08:00:00Z'}];json={id:operations[0].id,state:'queued'};}
   else if(/^operations\/workflow-[12]\/confirm$/.test(name)){assert.equal(req.postDataJSON().success,true);assert(req.postDataJSON().note);operations[0].state='confirmed';json={id:operations[0].id,state:'confirmed'};}
   else if(name==='operations')json=operations;
   else if(name==='environment')json=envCase==='empty'?[]:Array.from({length:30},(_,index)=>({id:index+1,device_id:'IPC01',rack_id:index%6+1,cabinet_id:1,cabinet_index:1,location:'IPC01 / Cabinet '+('Long cabinet name '.repeat(12))+' / Rack '+(index%6+1),rack_index:index%6+1,source_type:'REAL',values:envCase==='missing'?{}:{temperature:0,humidity:85,smoke:1},current_thresholds:{temperature:40,humidity:80,smoke:0},created_at:new Date(Date.now()-index*60000).toISOString()}));
   else if(name==='inventory-transactions')json=Array.from({length:12},(_,index)=>({id:index+1,kind:'INBOUND',product:'Bearing',item_id:1,quantity:2,location:'IPC01 / Cabinet 01 / Rack 01',source_type:'REAL',actor:'Operator',result:'Recorded',created_at:new Date(Date.now()-index*60000).toISOString()}));
   else if(name==='audit-logs')json=[{id:1,actor:'Operator',action:'inventory.update',resource:'item',object:'Bearing',object_id:1,source_type:'REAL',before:{name:'Old'},after:{name:'Bearing'},result:'success',created_at:new Date().toISOString()}];
   else if(name==='users'){if(method==='GET')json=[{id:1,username:'Operator',is_active:true,roles:[1],role_names:['Inventory Operator'],last_login:new Date().toISOString()}];else json={id:1};} 
   else if(name==='roles')json=method==='GET'?[{id:1,name:'Operator',permissions:[{permission:'inventory.view',scope:'REAL'}]}]:{id:1};
   else if(name==='permissions')json=permissions;
   else if(name==='settings')json=method==='GET'?{temperature_max:40,humidity_max:80}:{key:req.postDataJSON().key,value:req.postDataJSON().value};
   else if(name==='categories'){
    if(method==='GET')json=categories;
    else if(method==='POST'){const body=req.postDataJSON();const row={...body,id:categories.length+1};categories.push(row);json={id:row.id};}
    else if(method==='PATCH'){const body=req.postDataJSON();Object.assign(categories.find(c=>c.id===body.id),body);json={id:body.id};}
    else {const body=req.postDataJSON();categories=categories.filter(c=>c.id!==body.id);json={status:'deleted'};}
   }
   else if(name==='goods'){
    if(method==='GET')json=[...new Map(products.map(p=>[p.id,{...p,code:p.sku}])).values()];
    else if(method==='POST'){
      const body=req.postDataJSON();if(products.some(p=>p.sku===body.code))return route.fulfill({status:400,json:{error:'SKU already exists'}});
      const row={...body,id:nextProductId++,sku:body.code,category:categories.find(c=>c.id===body.category_id)?.name,source_type:'REAL',quantity:0,available_quantity:0,min_stock:body.min_qty,max_stock:body.max_qty,stock_status:'Out of Stock',sync_status:'Synced',locations:[]};products.push(row);json={id:row.id};
    }else if(method==='PATCH'){const body=req.postDataJSON();products.filter(p=>p.id===body.id).forEach(p=>Object.assign(p,body));json={id:body.id};}
    else {const body=req.postDataJSON();for(let i=products.length-1;i>=0;i--)if(products[i].id===body.id)products.splice(i,1);json={status:'deleted'};}
   }
   await route.fulfill({json});
  });
  const nav=async name=>{
   name=({IPC:'System structure','Receive / Issue':'Receive / Issue'})[name] || name;
   const navigation=page.locator('#server-navigation');
   const target=name==='Overview'?navigation.getByRole('button',{name,exact:true}):navigation.locator('.nav-submenu').getByRole('button',{name,exact:true});
   if(!await target.isVisible()){
    const group=['System structure','Maintenance'].includes(name)?'Devices':['Products','Categories','Receive / Issue','Transaction history'].includes(name)?'Inventory':['Users','Roles & permissions'].includes(name)?'Access':name==='System settings'?'Configuration':['Environment overview','Sensors','Environmental alerts','Measurement history'].includes(name)?'Environment':'Monitoring';
    await navigation.getByRole('button',{name:group,exact:true}).click();
   }
   await target.click();
  };


  const noOverflow=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'page overflow');
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('heading',{name:'Quick actions',exact:true}).waitFor();
  for(const name of ['Environment overview','Sensors','Measurement history','Environmental alerts']){
    await nav(name); await page.waitForTimeout(250);
    if(name==='Environment overview'){
      await page.locator('.environment-device summary').first().click();
      assert((await page.locator('.environment-sensor-value').first().innerText()).includes('0.0'));
      assert(await page.locator('.environment-sensor-grid .ui-status.error').count()>0);
    }
    for(const [width,height] of [[1920,1080],[1366,768],[1200,900],[1024,900],[800,1024],[768,1024],[600,844],[390,844]]){
      await page.setViewportSize({width,height});await noOverflow();
      if(name==='Environment overview'){
        const fieldset=page.locator('.environment-panel .server-form > fieldset');
        const controls=await fieldset.locator('label > input, label > select, :scope > button').evaluateAll(nodes=>nodes.map(n=>{
          const r=n.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};
        }));
        assert.equal(controls.length,6);
        const button=controls.at(-1), last=controls.at(-2);
        controls.forEach(c=>assert.equal(c.height,width<=600?42:40,'filter control height'));
        if(width>600)assert(Math.abs(button.bottom-last.bottom)<1,'button aligns with final input');
        const bounds=await fieldset.boundingBox();
        assert(Math.abs(button.right-(bounds.x+bounds.width))<1,'button right aligned');
        assert.equal(await fieldset.evaluate(n=>getComputedStyle(n).gap),'16px');
        if(width>1200){
          controls.forEach(c=>assert(Math.abs(c.y-button.y)<1,'all filters share one row'));
          for(let i=1;i<controls.length;i++)assert(Math.abs(controls[i].x-controls[i-1].right-16)<1,'16px column gap');
        }else if(width<=600){
          assert(Math.abs(button.width-bounds.width)<1,'mobile button fills row');
          assert(button.y>=last.bottom+16,'mobile button follows final field');
        }
        fs.mkdirSync('test-results/server-environment',{recursive:true});
        await page.screenshot({path:`test-results/server-environment/filters-${width}.png`,fullPage:true});
      }
      if(name==='Measurement history'){
        const b=await page.locator('.measurement-chart').boundingBox();
        assert(b.width>200 && b.x+b.width<=width);
      }
    }
    await page.setViewportSize({width:1366,height:768});
    if(name==='Sensors'){
      await page.getByRole('button',{name:'Temperature',exact:true}).first().click();
      const drawer=page.getByRole('dialog');await drawer.locator('svg.measurement-chart').waitFor();
      await page.setViewportSize({width:390,height:844}); await noOverflow();
      await drawer.getByRole('button',{name:/^Close/,exact:true}).click();
      await page.setViewportSize({width:1366,height:768});
    }
    if(name==='Measurement history'){
      await page.getByRole('combobox',{name:'Metric',exact:true}).selectOption('humidity');
      await page.waitForTimeout(150);assert.equal(await page.getByRole('combobox',{name:'Metric',exact:true}).inputValue(),'humidity');
      await page.locator('.technical-details summary').click();await noOverflow();
    }
  }
  await nav('Environment overview');
  for(const kind of ['missing','empty']){
    envCase=kind;await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.waitForTimeout(250);
    if(kind==='missing')assert.equal(await page.locator('.environment-kpis article').nth(2).locator('strong').innerText(),'\u2014');
    else await page.getByText('No matching readings.',{exact:true}).waitFor();
    await noOverflow();
  }
  apiFailure=true;await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.getByRole('alert').waitFor();
  assert((await page.getByRole('alert').innerText()).includes('Could not update this page'));
  assert.deepEqual(failures,[]);assert.equal(writes.length,0);
  console.log('PASS: environment overview, sensors/drawer, history and alerts; desktop/tablet/mobile; long names, zero, missing/empty data, API error; no writes. Isolated fixtures.');
 }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1});

