import { defineConfig } from 'vite';
import {fileURLToPath} from 'node:url';
/** Excalidraw 0.18.1 unconditionally appends an esm.sh font fallback.
 * Replace only that fallback at build time so all sources remain local.
 */
export default defineConfig({root:'src/editor',base:'./',publicDir:false,plugins:[{
 name:'sketch-local-font-fallback',
 transform(code,id){
  if(!id.includes('@excalidraw/excalidraw/dist/prod/chunk-')||!code.includes('https://esm.sh/'))return null;
  const start=code.indexOf('`https://esm.sh/');
  const tail='/dist/prod/`',end=code.indexOf(tail,start);
  if(start<0||end<start)throw new Error('Excalidraw fallback format changed; re-audit the local font adapter');
  const patched=code.slice(0,start)+'new URL("/sketch-reference-assets/",window.location.origin).href'+code.slice(end+tail.length);
  return {code:patched,map:null};
 }
},{
 // The embedded editor selects zh-CN. Keep it and Excalidraw's English fallback.
 // Add new locales here when the editor gains another language setting.
 name:'sketch-editor-locales',
 apply:'build',
 resolveDynamicImport(specifier,importer){
  if(typeof specifier!=='string'||!importer.replaceAll('\\','/').includes('/@excalidraw/excalidraw/dist/prod/'))return null;
  const locale=/^\.\/locales\/([a-z]{2,3}(?:-[A-Z]{2,3})?)-[A-Z0-9]+\.js$/.exec(specifier)?.[1];
  return locale&&locale!=='zh-CN'&&locale!=='en'?'\0sketch-unused-editor-locale':null;
 },
 load(id){if(id==='\0sketch-unused-editor-locale')return 'export {}';}
}],build:{
 outDir:'../../lib/editor',emptyOutDir:true,target:'es2022',sourcemap:false,
 rollupOptions:{
  preserveEntrySignatures:'exports-only',
  input:{
   editor:fileURLToPath(new URL('./src/editor/index.html',import.meta.url)),
   'glass-runtime':fileURLToPath(new URL('./src/ui/glass-runtime.tsx',import.meta.url)),
  },
  output:{entryFileNames:chunk=>chunk.name==='glass-runtime'?'assets/glass-runtime.js':'assets/[name]-[hash].js'},
 },
}});
