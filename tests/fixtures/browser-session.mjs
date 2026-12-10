// Fixed-version DSH/React test inspection. Production exposes no test globals.
import {expect} from '@playwright/test';

export async function prepareHost(page,url,{expectSketch=true,softwareRendering=false}={}){
 // DSH's onboarding and workspace popovers can keep animating under SwiftShader.
 // Use DOM activation after visibility and enabled checks only for these native
 // controls. Even a forced coordinate click can miss the moving picker button.
 const hostClick=async(button,timeout=2000)=>{
  if(!softwareRendering)return button.click({timeout});
  await expect(button).toBeVisible({timeout:10000});
  await expect(button).toBeEnabled({timeout:10000});
  await button.evaluate(element=>element.click());
 };
 await page.goto(url);
 for(let i=0;i<5;i++){
  await page.waitForTimeout(300);
  for(const name of [/^(Continue|继续)$/,/^(Configure later|稍后配置)$/]){const b=page.getByRole('button',{name});if(await b.isVisible().catch(()=>false)&&await b.isEnabled().catch(()=>false))await hostClick(b).catch(async error=>{if(await b.isVisible().catch(()=>false)&&await b.isEnabled().catch(()=>false))throw error;});}
  // Current hosts use a dismissible account dialog instead of Configure later.
  if(await page.getByText('Get started',{exact:true}).isVisible().catch(()=>false)){
   const close=page.getByRole('button',{name:'Close',exact:true});if(await close.isVisible())await hostClick(close,30000);
  }
 }
 const choose=page.getByRole('button',{name:'Choose workspace',exact:true});
 if(await choose.isVisible()){
  await hostClick(choose,30000);
  const existing=page.getByRole('menuitem',{name:'dsh-sketch-reference',exact:true});
  const edit=page.getByRole('button',{name:'Edit path',exact:true});
  if(softwareRendering)await existing.or(edit).first().waitFor({state:'visible',timeout:10000});
  else await existing.waitFor({state:'visible',timeout:1000}).catch(()=>{});
  if(await existing.isVisible())await hostClick(existing,30000);else{
   await hostClick(edit,30000);
   const path=page.getByRole('textbox',{name:'Edit path',exact:true});
   await path.fill(process.cwd());await path.press('Enter');
   await hostClick(page.getByRole('button',{name:'Open',exact:true}),30000);
   if(softwareRendering)await page.getByText('Select Workspace Directory',{exact:true}).waitFor({state:'hidden',timeout:10000});
  }
 }
 if(expectSketch)await page.getByRole('button',{name:'打开手绘参考板'}).waitFor();
}
export async function hostContext(page,operation,arg){
 return page.evaluate(async({operation,arg})=>{
  const node=document.querySelector('[aria-label="打开手绘参考板"]');let fiber=node?.[Object.keys(node).find(k=>k.startsWith('__reactFiber$'))],ctx;
  for(;fiber;fiber=fiber.return)if(fiber.memoizedProps?.ctx){ctx=fiber.memoizedProps.ctx;break;}
  if(!ctx)throw new Error('Pinned fixture context unavailable');
  if(operation==='theme'){ctx.get('theme').setTheme(arg);return;}
  if(operation==='selectModel'){const {sessionId,...selection}=arg;return ctx.get('modelDirectories').directoryFor(sessionId).select(selection);}
  const ui=ctx.get('uiWorkspace');
  if(operation==='create'){
   const workspace=ui.workspaces.list.getSnapshot().items.find(w=>w.path===arg);
   if(!workspace)throw new Error('Fixture workspace missing: '+JSON.stringify(ui.workspaces.list.getSnapshot().items.map(w=>({path:w.path,workspaceId:w.workspaceId}))));
   const id=await ui.sessions.create({workspaceId:workspace.workspaceId});ui.openSession(id);return id;
  }
  if(operation==='createAt'){const id=await ui.sessions.create({cwd:arg});ui.openSession(id);return id;}
  if(operation==='open'){ui.openSession(arg);return;}
  if(operation==='archive')return ui.archiveSession(arg);
  if(operation==='unarchive')return ui.unarchiveSession(arg);
  throw new Error('Unknown fixture operation');
 },{operation,arg});
}
export async function editorFrame(page){const frame=await (await page.locator('iframe[title="手绘参考板"]').elementHandle()).contentFrame();await frame.waitForURL(/index\.html\?sessionId=/);return frame;}
export async function openCommentMenu(frame){
 const menu=frame.locator('.commentActions');
 if(!await menu.isVisible())await frame.getByRole('button',{name:'批注操作',exact:true}).click();
 await menu.waitFor();return menu;
}
export async function commentAction(frame,name){const menu=await openCommentMenu(frame);await menu.getByRole('button',{name,exact:true}).click();}
export function installEditorInspection(){
 // Chromium may run an iframe init script while its URL is still about:blank.
 // Install test inspection in every document; callers only use editor frames.
 window.__sketchEditor=()=>{
  const node=document.querySelector('main.board');let fiber=node?.[Object.keys(node).find(k=>k.startsWith('__reactFiber$'))];
  for(;fiber;fiber=fiber.return)for(const candidate of [fiber,fiber.alternate])for(let hook=candidate?.memoizedState;hook;hook=hook.next){const value=hook.memoizedState;if(value?.getSceneElements&&value?.updateScene)return value;}
  throw new Error('Editor API not ready');
 };
 window.__sketchMetrics={backups:0,graphBackups:0,longTasks:[],hashes:0,rasterizations:0};
 const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('dsh-sketch:v1:'))window.__sketchMetrics.backups++;if(key.startsWith('dsh-sketch-graph:v1:'))window.__sketchMetrics.graphBackups++;return original.call(this,key,value);};
 const rasterize=HTMLCanvasElement.prototype.toBlob;HTMLCanvasElement.prototype.toBlob=function(...args){window.__sketchMetrics.rasterizations++;return rasterize.apply(this,args);};
 const hash=crypto.subtle.digest.bind(crypto.subtle);crypto.subtle.digest=(...args)=>{window.__sketchMetrics.hashes++;return hash(...args);};
 new PerformanceObserver(list=>window.__sketchMetrics.longTasks.push(...list.getEntries().map(e=>({start:e.startTime,ms:e.duration})))).observe({type:'longtask',buffered:true});
}
