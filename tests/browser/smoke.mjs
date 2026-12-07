// Run against a dedicated local DSH Web profile, without real model calls.
import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {prepareHost,hostContext} from '../fixtures/browser-session.mjs';
const url=process.env.DSH_SMOKE_URL;
if(!url)throw new Error('Set DSH_SMOKE_URL to the authenticated local Web URL. Use a dedicated test profile.');
const storageFailure=process.env.DSH_SMOKE_STORAGE;
if(storageFailure&&!['denied','full'].includes(storageFailure))throw new Error('DSH_SMOKE_STORAGE must be denied or full.');
await mkdir('test-results',{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH??'/usr/bin/chromium',args:['--no-sandbox']});
try {
 const context=await browser.newContext({viewport:{width:1600,height:1000},acceptDownloads:true});
 if(storageFailure)await context.addInitScript(mode=>{
  // Restrict the fault to the plugin iframe; the native host retains its own storage.
  if(mode==='denied'){const storage=window.localStorage;Object.defineProperty(window,'localStorage',{get(){if(location.pathname.startsWith('/sketch-reference-assets/'))throw new DOMException('Storage blocked by test','SecurityError');return storage;}});}
  else{
   const storage=window.localStorage;
   const limited=new Proxy(storage,{get(target,name){if(name==='setItem')return (key,value)=>{if(location.pathname.startsWith('/sketch-reference-assets/'))throw new DOMException('Storage full in test','QuotaExceededError');return target.setItem(key,value);};const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;}});
   Object.defineProperty(window,'localStorage',{get:()=>limited});
  }
 },storageFailure);
 const page=await context.newPage();page.setDefaultTimeout(15000);const errors=[],remoteFonts=[];let latestDrawing;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(/https:\/\/esm.sh\//.test(r.url()))remoteFonts.push(r.url());});
 page.on('response',async r=>{if(r.url().includes('/drawing/save')&&r.status()===200)latestDrawing=(await r.json()).value;});
 await prepareHost(page,url);
 const input=page.locator('[contenteditable=true]');await input.fill('保留已有文字');
 console.log('opening board');await page.getByRole('button',{name:'打开手绘参考板'}).click();let frame=page.frameLocator('iframe[title="手绘参考板"]');
 await frame.getByLabel('这张图准备用来做什么？').fill('根据草图制作中文首页');
 await frame.locator('.excalidraw').click();await page.keyboard.press('r');const box=await frame.locator('.excalidraw').boundingBox();assert(box);
 await page.mouse.move(box.x+260,box.y+170);await page.mouse.down();await page.mouse.move(box.x+500,box.y+380,{steps:10});await page.mouse.up();
 await page.keyboard.press('t');await page.mouse.click(box.x+300,box.y+220);await page.keyboard.insertText('首页 · 搜索');await page.keyboard.press('Escape');
 await page.waitForTimeout(100);await frame.getByRole('status').filter({hasText:'已保存'}).waitFor({timeout:15000});assert(latestDrawing?.scene.elements.length>=2);
 if(storageFailure)await frame.getByRole('status').filter({hasText:'浏览器恢复存储不可用'}).waitFor();
 console.log('exporting PNG');const downloading=page.waitForEvent('download');await frame.getByRole('button',{name:'更多操作',exact:true}).click();await frame.getByRole('button',{name:'导出 PNG',exact:true}).click();const png=await downloading;await png.saveAs('test-results/reference.png');
 const bytes=await readFile('test-results/reference.png');assert(bytes.length>100);assert(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
 const dimensions=await page.evaluate(async bytes=>{const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:'image/png'}));const size={width:bitmap.width,height:bitmap.height};bitmap.close();return size;},Array.from(bytes));assert(dimensions.width>0&&dimensions.height>0);
 const backingUp=page.waitForEvent('download');await frame.getByRole('button',{name:'更多操作',exact:true}).click();await frame.getByRole('button',{name:'草稿备份',exact:true}).click();
 const backup=await backingUp;assert.equal(backup.suggestedFilename(),'sketch-reference.excalidraw');await backup.saveAs('test-results/reference.excalidraw');
 const editable=JSON.parse(await readFile('test-results/reference.excalidraw','utf8'));assert.equal(editable.type,'excalidraw');assert.equal(editable.version,2);assert.deepEqual(editable.files,{});
 assert.deepEqual(editable.elements.map(e=>e.id),latestDrawing.scene.elements.map(e=>e.id));
 for(const expected of latestDrawing.scene.elements){const actual=editable.elements.find(e=>e.id===expected.id);for(const key of ['type','x','y','width','height','text'])assert.deepEqual(actual[key],expected[key]);}
 if(process.env.DSH_TEST_SCRIPTED==='1'){
  const fixture=await page.evaluate(async()=>{const response=await fetch('/sketch-reference-test-agent-stats');if(!response.ok)throw Error('Scripted profile required');return response.json();});assert.equal(fixture.scripted,true);
  await hostContext(page,'selectModel',{sessionId:latestDrawing.owner.sessionId,provider:'deepseek-official',model:'deepseek-flash'});
 }
 await page.locator('input[type=file]').setInputFiles({name:'existing.png',mimeType:'image/png',buffer:bytes});
 console.log('staging image');await frame.getByRole('button',{name:'添加参考图',exact:true}).click();await frame.getByRole('status').filter({hasText:'参考图已加入聊天草稿'}).waitFor();
 assert((await input.innerText()).includes('保留已有文字'));await page.getByRole('img',{name:'existing.png',exact:true}).waitFor();await page.getByRole('img',{name:'sketch-reference.png',exact:true}).first().waitFor();
 await frame.getByRole('button',{name:'添加参考图',exact:true}).click();await frame.getByRole('status').filter({hasText:'这张参考图已经在输入框中'}).waitFor();
 if(storageFailure)await frame.getByRole('status').filter({hasText:'浏览器恢复存储不可用'}).waitFor();
 await frame.getByRole('button',{name:'返回聊天 ×'}).click();await page.locator('iframe[title="手绘参考板"]').waitFor({state:'detached'});
 await page.getByRole('button',{name:'打开手绘参考板'}).click();frame=page.frameLocator('iframe[title="手绘参考板"]');assert.equal(await frame.getByLabel('这张图准备用来做什么？').inputValue(),'根据草图制作中文首页');
 const child=await page.locator('iframe[title="手绘参考板"]').elementHandle();assert(child);
 const loaded=await (await child.contentFrame()).evaluate(async()=>{const params=new URLSearchParams(location.search);return (await (await fetch('/sketch-reference-rpc/v1/drawing/get',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({protocolVersion:1,requestId:crypto.randomUUID(),owner:null,payload:{sessionId:params.get('sessionId')}})})).json()).value;});
 assert(loaded.drawing.scene.elements.some(e=>e.type==='text'&&e.text==='首页 · 搜索'));
 await page.screenshot({path:'test-results/board.png'});
 await page.setViewportSize({width:900,height:900});await frame.getByRole('button',{name:'返回聊天 ×'}).click();await page.locator('iframe[title="手绘参考板"]').waitFor({state:'detached'});assert((await input.innerText()).includes('保留已有文字'));
 if(!storageFailure){
  // Keep a real failed autosave in this tab. Deferring recovery must not consume it.
  const goal='等待下次恢复的草稿';
  const open=()=>page.getByRole('button',{name:'打开手绘参考板'}).click();
  const board=page.locator('iframe[title="手绘参考板"]');
  // Intercept at fetch time so teardown keepalive retries see the same outage.
  await context.addInitScript(()=>{
   const fetch=window.fetch.bind(window);
   window.fetch=(input,init)=>{
    if(String(input).endsWith('/drawing/save')&&sessionStorage.getItem('test-block-sketch-save')){
     const {requestId}=JSON.parse(init.body);
     return Promise.resolve(Response.json({ok:false,requestId,error:{code:'TEST_OFFLINE',message:'测试：保存不可用'}},{status:503}));
    }
    return fetch(input,init);
   };
  });
  await page.evaluate(()=>sessionStorage.setItem('test-block-sketch-save','1'));
  await open();
  await frame.getByLabel('这张图准备用来做什么？').fill(goal);
  await frame.getByRole('button',{name:'重试保存'}).waitFor();
  const backup=await page.evaluate(goal=>Object.entries(localStorage).find(([key,value])=>
   key.startsWith('dsh-sketch:v1:')&&JSON.parse(value).goal===goal),goal);
  assert(backup,'Failed autosave must have a local recovery copy');
  await (await (await board.elementHandle()).contentFrame()).evaluate(()=>location.reload());
  await frame.getByRole('button',{name:'稍后恢复并返回聊天'}).click();
  await expect(board).toHaveCount(0);await expect(input).toContainText('保留已有文字');
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),backup[0]),backup[1]);
  await open();await frame.getByRole('button',{name:'恢复本地草稿'}).waitFor();
  await frame.getByRole('button',{name:'使用已保存版本'}).click();
  const recoveryDialog=frame.getByRole('dialog',{name:'使用已保存版本？'});
  await expect(recoveryDialog.getByRole('button',{name:'取消'})).toBeFocused();
  await page.keyboard.press('Escape');await expect(recoveryDialog).toHaveCount(0);
  await expect(frame.getByRole('button',{name:'恢复本地草稿'})).toBeVisible();
  await page.evaluate(()=>sessionStorage.removeItem('test-block-sketch-save'));
  await frame.getByRole('button',{name:'恢复本地草稿'}).click();
  await expect.poll(()=>latestDrawing.goal).toBe(goal);
  await expect.poll(()=>page.evaluate(key=>localStorage.getItem(key),backup[0])).toBeNull();
  console.log('PASS: 503 autosave, defer and reopen the same tab, preserve chat and recovery snapshot, remove it after confirmed save.');
 }
 const anonymous=await browser.newContext();const response=await anonymous.request.post(new URL('/sketch-reference-rpc/v1/drawing/get',url).href,{data:{}});assert.equal(response.status(),401);await anonymous.close();
 assert.deepEqual(errors,[]);assert.deepEqual(remoteFonts,[]);
 console.log('PASS: draw, decoded PNG and editable Excalidraw backup downloads, Chinese text/geometry retained, persisted scene, close/reopen, native attachments, existing input, duplicate prevention, narrow screen close, anonymous rejection, no CDN requests. No real DS calls.');
 if(storageFailure)console.log(`PASS: local storage ${storageFailure}; persistent backup warning, server autosave and export remain usable.`);
}finally{await browser.close();}
