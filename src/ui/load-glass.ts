import {ASSETS} from '../core/contracts.ts';

type GlassModule = typeof import('./glass-runtime.tsx');

export function loadGlass(root:HTMLElement,lensClass:string,tintedClass:string,pauseSnapshotsDuringViewportMove=false) {
 let mounted=true;
 let cleanup:(()=>void)|undefined;
 root.dataset.sketchGlassRoot='';
 // Vite builds this same-origin module separately. Native DSH avoids fetching
 // React, WebGL or shaders until the user opens the plugin panel.
 const url=new URL(`${ASSETS}/assets/glass-runtime.js`,location.origin).href;
 void import(/* @vite-ignore */ url).then((module:GlassModule)=>{
  if(mounted&&root.isConnected)cleanup=module.mount(root,lensClass,tintedClass,pauseSnapshotsDuringViewportMove);
 }).catch(()=>{}); // The CSS surface remains interactive if the renderer cannot start.
 return ()=>{mounted=false;cleanup?.();delete root.dataset.sketchGlassRoot;};
}
