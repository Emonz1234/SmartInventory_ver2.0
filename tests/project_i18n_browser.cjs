// Controlled API fixtures: no deployed accounts, broker or hardware are changed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('../.tools/ui/node_modules/playwright');
const catalog = { ...require('../Server/frontend/src/locales/messages.json'), ...require('../Server/frontend/src/locales/system.json') };
const translate = (key, lang) => Object.entries(catalog).find(([k,v]) => [k,...v].includes(key))?.[1][lang === 'en' ? 1 : 0] || key;
const common = ['dashboard.view','environment.view','alarm.view'];
const technical = [...common,'ipc.view','ipc.manage','cabinet.view','cabinet.control','alarm.acknowledge','system.manage'];
const stock = [...common,'inventory.view','inventory.create','inventory.update','inventory.delete','inventory.move'];
const roles = { Admin:[...new Set([...technical,...stock,'user.view','user.manage','role.manage','audit.view'])], Operator:technical, Storekeeper:stock };
const when = '2026-10-16T04:15:00Z';
const cabinet = { id:1, cabinet_id:1, device_id:'IPCSIM01', ipc_id:'IPCSIM01', device_type:'IPCSIM', domain:'IPCSIM', source_type:'SIMULATION', name:'Original Cabinet', cabinet_name:'Original Cabinet', cabinet_code:'SIM-C01', code:'SIM-C01', cabinet_index:1, status:'ACTIVE', online:true, enabled:true, rack_count:6 };
const racks = Array.from({length:6}, (_,i) => ({ ...cabinet, id:i+1, rack_id:i+1, rack_index:i+1, address:i+1, rack_code:String(i+1), rack_name:'R'+(i+1), name:'R'+(i+1), status:'READY', last_update:when }));
const location = { ...racks[0], id:1, bin_code:'B1', code:'B1', location_code:'B1', location:'B1', rack:'R1', cabinet:'Original Cabinet', shelf:'S1', shelf_id:1, path:'IPCSIM01/C1/R1/B1', capacity:2000, quantity:1234, available_quantity:1234, occupied_quantity:1234, status:'AVAILABLE', sync_status:'Synced', goods:[] };
const product = { id:1, item_id:1, name:'Dashboard', item_name:'Dashboard', code:'P1', item_code:'P1', sku:'P1', category:'Active', category_id:1, unit:'pcs', source_type:'SIMULATION', quantity:1234, available_quantity:1234, min_stock:1, max_stock:2000, stock_status:'Normal', sync_status:'Synced', locations:[location] };
const health = { device_id:'IPCSIM01', device_type:'IPCSIM', revision:1, serial_connected:true, simulation_online:true, server_online:true, server_synced:true, database_healthy:true, local_operation_available:true, hardware_status:'READY', pending_transactions:0, last_successful_sync:when, simulation_cabinets:[] };
const environment = { id:1, device_id:'IPCSIM01', rack_id:1, rack_index:1, cabinet_index:1, source_type:'SIMULATION', created_at:when, temperature:26.5, humidity:65.2, weight:12.5, smoke:0, gas:10, values:{temperature:26.5,humidity:65.2,weight:12.5,smoke:0,gas:10}, current_thresholds:{temperature:50,humidity:85,smoke:0} };
const alarm = { ...environment, code:'temperature', active:true, severity:'warning' };
const overview = {products:[product],locations:[location],devices:[cabinet],categories:[{id:1,name:'Active',code:'CAT'}],transactions:[],summary:{}, pending_sync:0};

(async () => {
  const server = http.createServer((req,res) => {
    const pathname = new URL(req.url,'http://localhost').pathname;
    const edge = pathname.startsWith('/ui/');
    const root = path.resolve(edge ? 'IPCSIM/frontend/dist' : 'Server/frontend/dist');
    let file = path.resolve(root, (edge ? pathname.slice(4) : pathname).replace(/^\//,''));
    if (!file.startsWith(root+path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file=path.join(root,'index.html');
    res.setHeader('Content-Type', file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html');
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const errors=[], checked=[], languageIssues=[];
  try {
    browser=await chromium.launch({channel:'chrome',headless:true});
    for (const role of Object.keys(roles)) {
      const page=await browser.newPage({viewport:{width:1440,height:1000}});
      page.setDefaultTimeout(9000);
      page.on('pageerror',error=>errors.push(`${role}: ${error.message}`));
      let mode='filled', edge=false, authenticated=false;
      await page.addInitScript(() => { if(!localStorage.getItem('smartInventory.language')) localStorage.setItem('smartInventory.language','vi'); });
      await page.route('**/api/**', async route => {
        const endpoint=new URL(route.request().url()).pathname.slice(5);
        let json=[];
        if (endpoint==='session') {
          if(route.request().method()==='POST') {
            if(route.request().postDataJSON().password==='wrong') return route.fulfill({status:401,json:{error:'Invalid credentials'}});
            authenticated=true;
          }
          json={authenticated,username:authenticated?'Dashboard':'',role,grants:Object.fromEntries(roles[role].map(p=>[p,['ALL']]))};
        }
        else if(endpoint==='operator/login') {
          if(route.request().postDataJSON().password==='wrong') return route.fulfill({status:401,json:{detail:'Invalid credentials'}});
          json={session:'test-session',username:'Dashboard',permissions:roles[role]};
        }
        else if (endpoint==='operator/session') json={username:'Dashboard',permissions:roles[role]};
        else if (endpoint==='permissions') json={permissions:roles.Admin,business_roles:{Operator:technical,Storekeeper:stock},required:['environment.view','alarm.view']};
        else if (endpoint==='roles') json=Object.entries(roles).map(([name,permissions],i)=>({id:i+11,name,business_role:name,editable:name!=='Admin',permissions:permissions.map(permission=>({permission,scope:'ALL'}))}));
        else if (endpoint==='users') json=[{id:1,username:'Dashboard',role:'Operator',role_names:['Operator'],roles:[12],is_active:true,last_login:when}];
        else if (endpoint==='settings') json={temperature_max:50,humidity_max:85};
        else if (endpoint==='inventory-overview') json=mode==='empty'?{...overview,products:[],locations:[]}:overview;
        else if (endpoint==='dashboard') json={ipcs:1,online:1,cabinet_groups:1,racks:6,active_alarms:1,quantity:1234,quantity_by_source:{SIMULATION:1234},environment:[environment]};
        else if (endpoint==='dashboard/summary') json={inventory_summary:{total_stock:1234,total_items:1,low_stock_count:0},cabinet_status:{total_racks:6},recent_operations:[]};
        else if (['ipcs','devices'].includes(endpoint)) json=[{...cabinet,id:'IPCSIM01',revision:1,acknowledged_revision:1,serial_connected:true,last_seen:when}];
        else if (endpoint==='cabinet-groups' || endpoint==='cabinets') json=mode==='empty'?[]:[cabinet];
        else if (endpoint==='rack-status' || endpoint==='cabinets/1/racks') json=mode==='empty'?[]:racks;
        else if (endpoint==='environment') json=mode==='empty'?[]:[environment];
        else if (endpoint.startsWith('environment/') || endpoint.startsWith('telemetry/')) json={data:mode==='empty'?[]:[environment]};
        else if (endpoint==='alarms') json=mode==='empty'?[]:[alarm];
        else if (endpoint==='categories') json=[{id:1,name:'Active',code:'CAT',is_active:true}];
        else if (endpoint==='storage-locations') json=mode==='empty'?[]:[location];
        else if (endpoint==='goods' || endpoint==='items') json=mode==='empty'?[]:[product];
        else if (endpoint==='audit-logs') json=mode==='empty'?[]:[{id:1,actor:'Dashboard',action:'create',resource:'items',object:'Dashboard',before:{},after:{name:'Dashboard'},created_at:when,result:'success',source_type:'ALL'}];
        else if (endpoint==='inventory-transactions') json=mode==='empty'?[]:[{id:1,kind:'INBOUND',product:'Dashboard',quantity:1234,location:'B1',actor:'Dashboard',result:'Recorded',source_type:'SIMULATION',created_at:when}];
        else if (endpoint==='system/health') json=health;
        else if (endpoint==='faults/overview') json={summary:{safety_status:'SAFE',active_faults:0},racks:[],active_faults:[],history:[],maintenance_warnings:[]};
        else if (endpoint==='device/snapshot') json={health,records:[{kind:'cabinet',data:cabinet},...racks.map(data=>({kind:'rack',data})),{kind:'item',data:product},{kind:'shelf',data:{id:1,rack_id:1,shelf_code:'S1'}},{kind:'bin',data:location},{kind:'stock',data:{item_id:1,bin_id:1,quantity:1234}}],operation_history:[]};
        if (mode==='error' && !['session','operator/session','permissions'].includes(endpoint)) return route.fulfill({status:400,json:{error:'Permission or source scope denied'}});
        return route.fulfill({json});
      });
      async function setLanguage(lang, popup=false) {
        if (popup || await page.locator('[role="dialog"]:visible, dialog[open]').count()) await page.evaluate(value=>{localStorage.setItem('smartInventory.language',value);window.dispatchEvent(new StorageEvent('storage',{key:'smartInventory.language',newValue:value}));},lang);
        else {
          await page.locator('.language-trigger').first().click();
          await page.getByRole('menuitemradio',{name:lang==='vi'?'Tiếng Việt':'English'}).click();
        }
        await page.waitForFunction(value=>document.documentElement.lang===value,lang);
      }
      async function check(label, lang) {
        await page.waitForTimeout(120);
        const body=await page.locator('body').innerText();
        try {
        assert.doesNotMatch(body,/\bundefined\b|\b(?:field|enum)\.[a-z_]+/i,`${label}: raw key`);
        const copy=body.replaceAll('Dashboard','').replaceAll('Original Cabinet','').replaceAll('Active','').replaceAll('Tiếng Việt','').replace(/Smart Inventory/gi,'');
        if (lang==='en') assert.doesNotMatch(copy,/[\p{Script=Latin}&&[^\x00-\x7f]]/v,`${label}: Vietnamese copy in English:\n${copy}`);
        else assert.doesNotMatch(copy,/\b(?:Temperature|Humidity|Connected|Disconnected|Loading|Permission details|Create role|Rows per page|No data available|System settings|Sign in|Cabinet)\b/i,`${label}: English copy in Vietnamese:\n${copy}`);
        } catch (failure) {languageIssues.push({role,label,lang,body,reason:failure.message});fs.writeFileSync('.tools/i18n-browser-findings.json',JSON.stringify(languageIssues,null,2));}
        checked.push(`${role}/${label}/${lang}`);
      }
      const serverPages=role==='Admin'?['Dashboard','IPC Devices','Cabinets','Racks','Sync','Stock Operations','Environment','Alarms','Inventory','Warehouse Overview','Categories','Storage Map','Transactions','Users','Roles & Permissions','Audit Logs','Settings']:role==='Operator'?['Dashboard','IPC Devices','Cabinets','Environment','Alarms','Settings']:['Dashboard','Inventory','Stock Operations','Environment','Alarms','Transactions'];
      await page.goto(base);
      await page.locator('input[name=username]').waitFor();
      await page.locator('input[name=username]').evaluate(input=>input.reportValidity());
      for(const lang of ['vi','en','vi']) {
        await setLanguage(lang);await check('Server login validation',lang);
        assert.equal(await page.locator('input[name=username]').evaluate(input=>input.validationMessage),translate('Required field',lang));
      }
      await page.locator('input[name=username]').fill('Dashboard');
      await page.locator('input[name=password]').fill('wrong');
      await page.locator('button[type=submit]').click();
      await page.getByRole('alert').first().waitFor();
      for(const lang of ['vi','en','vi']) {await setLanguage(lang);await check('Server authentication failure',lang);assert.equal(await page.locator('input[name=username]').inputValue(),'Dashboard');}
      await page.locator('input[name=password]').fill('correct-password');
      await page.locator('button[type=submit]').click();
      await page.locator('#server-navigation').waitFor();
      for (const name of serverPages) {
        await page.evaluate(page=>sessionStorage.setItem('server.navigation',JSON.stringify({page,filters:{}})),name);
        await page.goto(base); await page.locator('#server-navigation').waitFor();
        for (const lang of ['vi','en','vi']) {await setLanguage(lang);await check(`Server ${name}`,lang);}
        if (name==='Roles & Permissions') {
          await page.getByRole('button',{name:'Chi tiết phân quyền'}).first().click();
          await setLanguage('en',true); await check('role popup','en');
          await setLanguage('vi',true); await check('role popup','vi');
          await page.keyboard.press('Escape');
        }
      }
      await setLanguage('en');await page.reload();await page.locator('#server-navigation').waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'),'en');
      for (const state of ['empty','error']) {
        mode=state;
        await page.evaluate(()=>sessionStorage.setItem('server.navigation',JSON.stringify({page:'Environment',filters:{}})));
        await page.goto(base);await page.locator('#server-navigation').waitFor();
        await setLanguage('vi');await check(`Server ${state}`,'vi');
        await setLanguage('en');await check(`Server ${state}`,'en');
      }
      mode='filled';edge=true;
      await page.goto(base+'/ui/');
      await page.locator('input[autocomplete=username]').waitFor();
      await page.locator('input[autocomplete=off]').fill('test-token');
      await page.locator('input[autocomplete=username]').fill('Dashboard');
      await page.locator('input[autocomplete=current-password]').fill('wrong');
      await page.locator('button[type=submit]').click();
      await page.getByRole('alert').first().waitFor();
      for(const lang of ['vi','en','vi']) {await setLanguage(lang);await check('IPC authentication failure',lang);assert.equal(await page.locator('input[autocomplete=username]').inputValue(),'Dashboard');}
      await page.locator('input[autocomplete=current-password]').fill('correct-password');
      await page.locator('button[type=submit]').click();
      await page.getByText('Dashboard',{exact:true}).first().waitFor();
      const edgeRoutes=role==='Storekeeper'?['','inventory','transactions','environment']:role==='Operator'?['','cabinets','cabinets/1','breakdown','environment','operation','system']:['','inventory','cabinets','cabinets/1','transactions','breakdown','environment','operation','system'];
      for (const name of edgeRoutes) {
        await page.goto(base+'/ui/'+name);
        await page.locator('.language-trigger').first().waitFor();
        for (const lang of ['vi','en','vi']) {await setLanguage(lang);await check(`IPC ${name||'dashboard'}`,lang);}
      }
      await setLanguage('en');await page.reload();await page.locator('.language-trigger').first().waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'),'en');
      await page.close();
      console.log(`PASS bilingual route matrix: ${role}`);
    }
    assert.deepEqual(errors,[]);
    fs.writeFileSync('.tools/i18n-browser-findings.json',JSON.stringify(languageIssues,null,2));
    if(languageIssues.length) console.error(languageIssues.map(row=>`${row.role}/${row.label}/${row.lang}`).join('\n'));
    assert.equal(languageIssues.length,0,'Unexpected language: see .tools/i18n-browser-findings.json');
    console.log(`PASS ${checked.length} screen/language checks; role navigation, async data, empty/error states, popup reactivity and reload persistence.`);
  } finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
