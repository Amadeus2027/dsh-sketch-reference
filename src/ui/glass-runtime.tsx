import {createPortal,flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {GlassLayer,GLASS_CSS} from './vendor/liquid-glass/glass-layer.tsx';
import {BLUR,TINT,cardOptics} from './vendor/liquid-glass/glass-card.tsx';
import {GLASS_VIEWPORT_MOVE,GLASS_VIEWPORT_SETTLED} from './glass-viewport.ts';

const card=cardOptics();
const glassRoot='[data-sketch-glass-root]';
const localBackdrop=`header, footer, .boardContext, .graphToolbar, .editPanel, .canvas, [data-sketch-glass-backdrop], ${glassRoot}`;
// GlassDialog and GlassPopup share this pane preset in upstream.
const pane=cardOptics(.6,{
 borderColor:'#000000',borderAlpha:.08,borderWidth:.3,frostMix:.89,frostEdge:1.15,
 bendDepth:.7,bendCurve:12,
 dark:{tintColor:'#000000',borderColor:'#ffffff',borderAlpha:.79},
});

/** Paint only plugin-owned controls. The real buttons keep their focus, hit
 * targets and click handlers. The detached React root only renders portals. */
export function mount(root:HTMLElement,lensClass:string,tintedClass:string,pauseSnapshotsDuringViewportMove=false) {
 const document=root.ownerDocument;
 const style=document.createElement('style');
 style.textContent=GLASS_CSS;
 document.head.append(style);
 const renderer=createRoot(document.createElement('div'));
 const selector=`.${CSS.escape(lensClass)},[data-sketch-glass-card],.canvas .excalidraw .App-toolbar`;
 const controls=new Map<HTMLElement,{id:number;slot:HTMLSpanElement}>();
 let key=0,frame=0;
 let viewportIdle=0;
 const snapshotPaused=pauseSnapshotsDuringViewportMove?()=>viewportIdle!==0:undefined;
 const onViewportMove=()=>{
  clearTimeout(viewportIdle);
  viewportIdle=window.setTimeout(()=>{
   viewportIdle=0;
   for(const element of controls.keys())element.dispatchEvent(new Event(GLASS_VIEWPORT_SETTLED));
  },160);
 };
 if(snapshotPaused)window.addEventListener(GLASS_VIEWPORT_MOVE,onViewportMove);

 const sync=()=>{
  const targets=new Set(root.querySelectorAll<HTMLElement>(selector));
  let changed=false;
  for(const [element,coat] of controls){
   if(targets.has(element)){
    if(coat.slot.parentElement!==element)element.prepend(coat.slot);
   }else{
    coat.slot.remove();
    delete element.dataset.glassHost;
    controls.delete(element);
    changed=true;
   }
  }
  for(const element of targets)if(!controls.has(element)){
   // The host may replace its textContent during React reconciliation. Keep
   // the renderer's children in a detached-safe container of their own.
   const slot=document.createElement('span');
   slot.style.display='contents';
   slot.dataset.sketchGlassSlot='';
   slot.dataset.glassSkip='';
   slot.setAttribute('aria-hidden','true');
   element.dataset.glassHost='';
   element.prepend(slot);
   controls.set(element,{slot,id:++key});
   changed=true;
  }
  if(!changed)return;
  renderer.render([...controls].map(([element,{id,slot}])=>{
   const isLens=element.classList.contains(lensClass);
   const drawingTools=element.matches('.canvas .excalidraw .App-toolbar');
   const isPane=element.hasAttribute('data-sketch-glass-card');
   const layer=drawingTools
    ? <GlassLayer material="tinted" swell={false} backdrop={localBackdrop}/>
    : isLens
     ? <GlassLayer material={element.classList.contains(tintedClass)?'tinted':'clear'} backdrop={localBackdrop} snapshotPaused={snapshotPaused}/>
     : <GlassLayer tint={isPane ? .6 : TINT} blur={isPane?10.25:BLUR} optics={isPane?pane:card} swell={false} backdrop={isPane?glassRoot:localBackdrop} snapshotPaused={snapshotPaused}/>;
   return createPortal(layer,slot,id.toString());
  }));
 };
 const queue=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;sync();});};
 const observer=new MutationObserver(records=>{
  for(const record of records)for(const node of [...record.addedNodes,...record.removedNodes]){
   if(node instanceof HTMLElement&&(node.matches(selector)||node.querySelector(selector)
    ||(node.hasAttribute('data-sketch-glass-slot')&&!node.parentElement))){queue();return;}
  }
 });
 observer.observe(root,{childList:true,subtree:true});
 const themeObserver=new MutationObserver(()=>{
  for(const element of controls.keys())element.dispatchEvent(new Event('glass-measure'));
 });
 themeObserver.observe(document.documentElement,{attributeFilter:['data-theme','data-ds-theme']});
 themeObserver.observe(document.body,{attributeFilter:['data-ds-dark-theme']});
 const hostTheme=root.closest('[data-glass-theme]');
 if(hostTheme)themeObserver.observe(hostTheme,{attributeFilter:['data-glass-theme']});
 sync();

 return ()=>{
  cancelAnimationFrame(frame);
  if(snapshotPaused){window.removeEventListener(GLASS_VIEWPORT_MOVE,onViewportMove);clearTimeout(viewportIdle);}
  observer.disconnect();
  themeObserver.disconnect();
  for(const [element,coat] of controls){coat.slot.remove();delete element.dataset.glassHost;}
  // May be called from a React layout cleanup in the native DSH renderer.
  queueMicrotask(()=>{flushSync(()=>renderer.unmount());style.remove();});
 };
}
