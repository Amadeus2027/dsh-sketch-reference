// Matched captures from two independently installed builds in real isolated DSH.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,join,relative} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {demoScenes} from '../fixtures/graph-demo.mjs';
import {editorFrame,hostContext,installEditorInspection,prepareHost} from '../fixtures/browser-session.mjs';

const {DSH_SMOKE_URL:url,DSH_TEST_OUTPUT:output='test-results/liquid-glass',DSH_GLASS_VARIANT:variant='after'}=process.env;
assert(url,'Isolated authenticated DSH profile required');
assert(['before','after'].includes(variant),'Expected before or after');
const workspace=process.env.DSH_TEST_WORKSPACE??process.cwd();
const fixture=join(workspace,'test-results/liquid-glass-login.html');
await mkdir(dirname(fixture),{recursive:true});
await mkdir(output,{recursive:true});
await writeFile(fixture,`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>登录 · 青禾商城</title>
<style>*{box-sizing:border-box}body{margin:0;font:16px system-ui;color:#263c52;background:#eff4f3;display:grid;place-items:center;min-height:100vh}
main{width:min(350px,90%);padding:28px;background:white;border-radius:18px;border:1px solid #d0dfda}
h1{margin:0;font-size:23px;color:#244936}p{color:#496256}label{display:block;margin:15px 0 4px;font-size:14px}
input,button{width:100%;height:40px;border:1px solid #a7bdb2;border-radius:8px;background:#f9fdfb}
button{margin-top:18px;background:#38694d;color:white;font-weight:650;border:0} small{display:block;margin-top:12px;color:#496256}</style>
<main><h1>欢迎回来</h1><p>青禾商城 · 登录</p><label for="phone">手机号</label><input id="phone" value="138 0000 0000">
<label for="password">密码</label><input id="password" type="password" value="example">
<button type="button">登录</button><small>静态页面 · 本示例不会提交数据</small></main></html>`);

// A saturated scene tests the composited UI over real canvas content, including
// Excalidraw's dark-theme filter. The six pigments repeat on every other row.
const palette=['#000000','#ffffff','#ff0000','#0000ff','#ffff00','#00ff00'];
const checkerboard=Array.from({length:160},(_,index)=>{
 const column=index%16,row=Math.floor(index/16);
 const color=palette[(column+row*3)%palette.length];
 return {...demoScenes.root.scene.elements[0],id:`contrast-cell-${index}`,seed:index+1,
  x:(column-3)*80,y:(row-2)*100,width:80,height:100,
  roughness:0,strokeColor:color,backgroundColor:color};
});
// Minimum WCAG contrast at the sampled points on 9c3598d, DSH 0.2.3-alpha.2,
// Chromium/SwiftShader at 1500×960. Floors allow roughly one sRGB level of
// compositing variance while preserving the measured text contrast.
const contrastFloor={
 light:{toolbar:15.05,panel:5.74}, // Measured 15.213 and 5.799.
 dark:{toolbar:14.63,panel:10.65}, // Measured 14.798 and 10.798.
};

function renderedToolbarTone(toolbar,theme){
 return toolbar.locator('canvas').evaluate((layer,theme)=>{
  const rgba=layer.getContext('2d').getImageData(layer.width>>1,layer.height>>1,1,1).data;
  return rgba[3]>100&&(theme==='dark'?rgba[0]<126:rgba[0]>155);
 },theme);
}

async function sampleContrast(editor,locator,foreground,hideInk,path){
 const ink=await foreground.evaluate(element=>getComputedStyle(element).color);
 await locator.screenshot({path,animations:'disabled'});
 // Keep the surface and its dimensions in the real compositor while avoiding
 // antialiased glyph pixels. Sample at 25%, 50%, and 75% of its horizontal midline.
 const clean=await locator.screenshot({style:hideInk,animations:'disabled'});
 return editor.evaluate(async({png,ink})=>{
  const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],{type:'image/png'}));
  const canvas=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=canvas.getContext('2d');
  ctx.drawImage(bitmap,0,0);
  const samples=[.25,.5,.75].map(x=>Array.from(ctx.getImageData(Math.floor(x*bitmap.width),Math.floor(bitmap.height*.5),1,1).data).slice(0,3));
  bitmap.close();
  ctx.fillStyle=ink;
  ctx.fillRect(0,0,1,1);
  const foreground=Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);
  const luminance=rgb=>rgb.map(channel=>channel/255).map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4)
   .reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);
  const contrast=samples.map(sample=>{
   const a=luminance(sample),b=luminance(foreground);
   return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  });
  return {foreground,samples,contrast,minimum:Math.min(...contrast)};
 },{png:clean.toString('base64'),ink});
}

const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH??'/usr/bin/chromium',
 args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
try{
 const context=await browser.newContext({viewport:{width:1500,height:960}});
 await context.addInitScript(installEditorInspection);
 const page=await context.newPage();
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await prepareHost(page,url,{softwareRendering:true});
 const nativeInput=page.locator('[contenteditable=true]');
 const entry=page.getByRole('button',{name:'打开手绘参考板',exact:true});
 const open=async()=>{await entry.click();return editorFrame(page);};
 const call=(method,owner,payload)=>page.evaluate(async({method,owner,payload})=>{
  const response=await fetch('/sketch-reference-rpc/v1/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({protocolVersion:1,requestId:crypto.randomUUID(),owner,payload})});
  const result=await response.json();
  if(!result.ok)throw Error(result.error.message);
  return result.value;
 },{method,owner,payload});
 if(variant==='after'){
  const contrastSession=await hostContext(page,'create',workspace);
  const {owner}=await call('drawing/get',null,{sessionId:contrastSession});
  await call('drawing/save',owner,{expectedRevision:null,mutationId:crypto.randomUUID(),goal:'玻璃对比度回归',
   scene:{elements:checkerboard,appState:{viewBackgroundColor:'#ffffff'},files:{}}});
  const editor=await open();
  await editor.waitForFunction(count=>{
   try{return window.__sketchEditor().getSceneElements().length===count;}catch{return false;}
  },checkerboard.length);
  const toolbar=editor.locator('.canvas .excalidraw .App-toolbar').first();
  const menuButton=editor.getByRole('button',{name:'更多操作'});
  const panel=editor.locator('.moreMenu');
  const metrics={};
  for(const theme of ['light','dark']){
   await hostContext(page,'theme',theme);
   await editor.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
   await expect(toolbar).toHaveAttribute('data-glass-ready','');
   await expect.poll(()=>renderedToolbarTone(toolbar,theme)).toBe(true);
   await page.mouse.move(1,1);
   metrics[theme]={toolbar:await sampleContrast(editor,toolbar,toolbar.locator('.ToolIcon__icon').first(),
    '.App-toolbar .ToolIcon__icon, .App-toolbar .ToolIcon__keybinding { visibility: hidden !important }',
    join(output,`contrast-toolbar-${theme}.png`))};
   await menuButton.click();
   await expect(panel).toHaveAttribute('data-glass-ready','');
   await expect(panel).toHaveAttribute('data-glass-tone',theme);
   await page.mouse.move(1,1);
   metrics[theme].panel=await sampleContrast(editor,panel,panel.locator('legend').first(),
    '.moreMenu :is(legend, button, label, small, svg) { color: transparent !important }',
    join(output,`contrast-panel-${theme}.png`));
   await page.keyboard.press('Escape');
  }
  await writeFile(join(output,'contrast.json'),JSON.stringify(metrics,null,2)+'\n');
  for(const [theme,surfaces] of Object.entries(metrics))for(const [surface,{minimum}] of Object.entries(surfaces)){
   assert(minimum>=contrastFloor[theme][surface],`${theme} ${surface} contrast ${minimum.toFixed(3)} < ${contrastFloor[theme][surface]}`);
  }
  await editor.getByRole('button',{name:'返回聊天 ×'}).click();
 }
 const sessionId=await hostContext(page,'create',workspace);
 await nativeInput.fill('保留原生聊天草稿');
 const {owner}=await call('drawing/get',null,{sessionId});
 const kinds=['root','login','product'];
 const ids={root:'root',login:crypto.randomUUID(),product:crypto.randomUUID()};
 const positions=[{x:0,y:145},{x:420,y:10},{x:420,y:315}];
 const nodes=kinds.map((kind,i)=>({id:ids[kind],name:['首页','登录页','商品详情'][i],kind:'page',position:positions[i]}));
 const edges=kinds.slice(1).map((kind,i)=>({id:crypto.randomUUID(),sourceNodeId:'root',targetNodeId:ids[kind],type:'navigation',anchor:{kind:'node'},label:['登录','查看商品'][i]}));
 await call('graph/save',owner,{expectedRevision:null,mutationId:crypto.randomUUID(),content:{nodes,edges,viewport:{x:40,y:35,zoom:.67}}});
 for(const kind of kinds)await call('drawing/save',kind==='root'?owner:{...owner,nodeId:ids[kind]},{
  expectedRevision:null,mutationId:crypto.randomUUID(),...demoScenes[kind],
 });
 const editor=await open();
 await editor.waitForFunction(()=>{try{return !!window.__sketchEditor();}catch{return false;}});
 const frame=page.locator('iframe[title="手绘参考板"]');
 const capture=async(name,locator=frame)=>{
  await page.mouse.move(1,1);
  for(const theme of ['light','dark']){
   await hostContext(page,'theme',theme);
   await editor.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
   if(name==='board'){
    await expect(editor.locator('.save')).toHaveText('已保存');
    if(variant==='after'){
     const toolbar=editor.locator('.canvas .excalidraw .App-toolbar').first();
     await expect(toolbar).toHaveAttribute('data-glass-ready','');
     await expect(toolbar.locator('canvas')).toHaveCSS('filter','none');
     await expect.poll(()=>renderedToolbarTone(toolbar,theme)).toBe(true);
    }
   }
   if(name==='web'&&variant==='after')await expect(locator.getByRole('button',{name:'圈选区域'})).toHaveAttribute('data-glass-tone',theme);
   await locator.screenshot({path:join(output,`${name}-${theme}.png`),animations:'disabled'});
  }
 };
 await expect(editor.locator('.save')).toHaveText('已保存');
 if(variant==='after')await expect(editor.getByRole('button',{name:'网页批注',exact:true})).toHaveAttribute('data-glass-ready','',{timeout:20000});
 await capture('board');
 if(variant==='after'){
  const control=editor.getByRole('button',{name:'网页批注',exact:true});
  await expect(control).toHaveAttribute('data-glass-ready','',{timeout:20000});
  assert.equal(await control.evaluate(el=>getComputedStyle(el).backdropFilter),'none');
  assert.equal(await editor.locator('canvas.interactive').evaluate(el=>getComputedStyle(el).backdropFilter),'none');
  const lensCanvas=control.locator('canvas');
  await expect(lensCanvas).toHaveCount(1);
  await control.hover();
  const bounds=await control.boundingBox();
  const atRest=await lensCanvas.evaluate(el=>el.toDataURL());
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await page.mouse.down();
  await expect.poll(async()=>await lensCanvas.evaluate(el=>el.toDataURL())!==atRest).toBe(true);
  await page.mouse.move(1,1);
  await page.mouse.up();
  // A fixed optical target makes the backdrop deformation measurable even
  // when the surrounding production chrome uses low-contrast gradients.
  await hostContext(page,'theme','light');
  await editor.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await control.evaluate(source=>{
   const target=document.createElement('div');
   target.id='test-glass-optics';
   target.dataset.sketchGlassBackdrop='';
   target.style.cssText='position:absolute;inset:35% auto auto 20%;width:280px;height:120px;z-index:9;display:grid;place-items:center;background:repeating-linear-gradient(90deg,#526f9e 0 1px,transparent 1px 12px),repeating-linear-gradient(#526f9e 0 1px,#e8effc 1px 12px)';
   const lens=document.createElement('button');
   lens.className=source.className;
   lens.style.cssText='width:152px;height:48px';
   lens.textContent='光学测试';
   target.append(lens);document.getElementById('root').append(target);
  });
  const optics=editor.locator('#test-glass-optics'),lens=optics.locator('button');
  await expect(lens).toHaveAttribute('data-glass-ready','');
  const refracted=await optics.screenshot({path:join(output,'optics.png')});
  await lens.locator('canvas').evaluate(el=>el.style.visibility='hidden');
  const straight=await optics.screenshot({path:join(output,'optics-without-refraction.png')});
  assert(!refracted.equals(straight),'The mounted filter should refract the grid behind the lens');
  await optics.evaluate(el=>el.remove());
 }
 await editor.getByRole('button',{name:'更多操作'}).click();
 await capture('menu');
 await page.keyboard.press('Escape');
 await editor.getByRole('button',{name:'工作流总览'}).click();
 await expect(editor.locator('.sketchGraphPreview img')).toHaveCount(3);
 await editor.locator('.sketchGraphNode').filter({hasText:'登录页'}).click();
 await expect(editor.getByRole('heading',{name:'草图设置'})).toBeVisible();
 await editor.getByRole('button',{name:'查看全图',exact:true}).click();
 await expect(editor.locator('.graphToolbar [role="status"]')).toContainText('已保存');
 await expect(editor.locator('.sketchGraphPreview img')).toHaveCount(3);
 await capture('graph');
 if(variant==='after'){
  await page.setViewportSize({width:390,height:844});
  const graph=editor.locator('.graphBody');
  await expect.poll(()=>graph.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await expect.poll(()=>editor.locator('.graphCanvas').evaluate(el=>el.clientHeight)).toBeGreaterThan(220);
  await expect(editor.getByRole('button',{name:'编辑草图',exact:true})).toBeVisible();
  await editor.getByRole('button',{name:'查看全图',exact:true}).click();
  await expect(editor.locator('.graphToolbar [role="status"]')).toContainText('已保存');
  await frame.screenshot({path:join(output,'graph-dark-narrow.png'),animations:'disabled'});
  await page.setViewportSize({width:1500,height:960});
  const remove=editor.getByRole('button',{name:'删除草图',exact:true});
  await remove.click();
  const confirmation=editor.getByRole('dialog',{name:'删除草图？'});
  await expect(confirmation.getByRole('button',{name:'取消'})).toBeFocused();
  await expect(confirmation).toHaveAttribute('data-glass-ready','');
  await capture('dialog');
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(remove).toBeFocused();
  assert.equal((await call('graph/get',owner,null)).graph.content.nodes.length,3);
  await remove.click();
  await confirmation.getByRole('button',{name:'删除草图',exact:true}).click();
  await expect.poll(async()=>(await call('graph/get',owner,null)).graph.content.nodes.length).toBe(2);
 }
 await editor.getByRole('button',{name:'返回草图',exact:true}).click();
 await editor.getByLabel('这张图准备用来做什么？').waitFor();
 const current=(await call('drawing/get',owner,{sessionId})).drawing.revision;
 await nativeInput.fill('SKETCH_AGENT_TEST PROPOSE：请预览草图修改。');
 await nativeInput.press('Enter');
 await editor.getByRole('button',{name:'预览修改',exact:true}).click({timeout:35000});
 await expect(editor.getByRole('img',{name:'修改后草图，实线标出新增和变化元素'})).toBeVisible();
 if(variant==='after'){
  await expect(editor.getByRole('button',{name:'确认应用修改',exact:true})).toBeInViewport({ratio:1});
 }
 await capture('proposal');
 assert.equal((await call('drawing/get',owner,{sessionId})).drawing.revision,current);
 await editor.getByRole('button',{name:'修改提议 ⌃',exact:true}).click();
 await editor.getByRole('button',{name:'网页批注',exact:true}).click();
 const review=page.getByRole('region',{name:'网页批注'});
 const markRegion=review.getByRole('button',{name:'圈选区域',exact:true});
 if(variant==='after'){
  await expect(markRegion).toBeDisabled();
  // Host-side portals draw asynchronously. Give software WebGL time to paint
  // its first frame, and require it before opening any preview HTML.
  await expect(markRegion).toHaveAttribute('data-glass-ready','',{timeout:20000});
 }
 await review.getByLabel('工作区 HTML 路径').fill(relative(workspace,fixture).replaceAll('\\','/'));
 await review.getByRole('button',{name:'打开网页'}).click();
 const login=page.frameLocator('iframe[title="网页排版预览"]').getByRole('button',{name:'登录',exact:true});
 await expect(login).toBeVisible();
 await expect(login).toHaveCSS('background-color','rgb(56, 105, 77)');
 await markRegion.click();
 const target=await login.boundingBox();
 await page.mouse.click(target.x+target.width/2,target.y+target.height/2);
 await review.getByLabel('修改意见').fill('确认登录按钮在手机上易点按');
 await capture('web',review);
 await page.setViewportSize({width:390,height:844});
 await expect.poll(()=>review.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 await review.screenshot({path:join(output,'web-dark-narrow.png'),animations:'disabled'});
 await review.getByRole('button',{name:'返回草图'}).click();
 if(variant==='after'){
  await expect.poll(()=>editor.locator('.canvas').evaluate(el=>el.clientHeight)).toBeGreaterThan(400);
  await expect.poll(()=>editor.locator('.actions').evaluate(el=>el.getBoundingClientRect().right<=innerWidth)).toBe(true);
  await frame.screenshot({path:join(output,'board-dark-narrow.png'),animations:'disabled'});
 }
 await editor.getByRole('button',{name:'返回聊天 ×'}).click();
 await expect(frame).toHaveCount(0);
 assert.deepEqual(errors,[]);
 console.log(`PASS ${variant}: same installed DSH scene in both themes, graph, proposal, menu and web annotation. Scripted proposal only.`);
}finally{await browser.close();}
