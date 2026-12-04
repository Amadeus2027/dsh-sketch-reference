import {describe,it,expect} from 'vitest';
import type {KvTable} from '@deepseek-ai/dsh-storage-domain';
import {batchSchema,contentDigest,ownerKey,type Batch,type Owner,type CommentUpdate} from '../../src/core/contracts.ts';
import {anchorTarget,adviceIsStale,describeScene,withComments} from '../../src/core/comments.ts';
import {ANALYSIS_LIMITS} from '../../src/core/limits.ts';
import {CommentRepository} from '../../src/host/comment-repository.ts';
import {parseAdvice} from '../../src/host/advice.ts';

const owner:Owner={sessionId:'session',createdAt:'123',cwd:'/workspace'};
const scene={elements:[{id:'navigation',type:'rectangle' as const,x:20,y:40,width:300,height:30}],appState:{viewBackgroundColor:'#ffffff'},files:{}};
const advice={summary:'首页布局',suggestions:[{kind:'improve' as const,title:'增加留白',reason:'导航偏窄',actionPrompt:'按所附手绘参考图增加导航留白。',anchor:{type:'element' as const,elementId:'navigation'}}]};
const batch=():Batch=>({id:crypto.randomUUID(),owner,contentDigest:'digest',goal:'首页',route:{provider:'deepseek-account',model:'deepseek-flash'},advice,createdAt:new Date().toISOString()});
function store(){
 const rows=new Map<string,Batch>();let writes=0;
 const table={get:(k:string)=>rows.get(k),put:async(k:string,v:Batch)=>{writes++;rows.set(k,v);},update:async(k:string,f:(v:Batch)=>Batch)=>{const next=f(rows.get(k)!);writes++;rows.set(k,next);return next;},get size(){return rows.size;}};
 return {repo:new CommentRepository(table as unknown as KvTable<string,Batch>),rows,writes:()=>writes};
}
function change(value:Batch,status:CommentUpdate['status']='resolved'):CommentUpdate{const current=withComments(value);return {batchId:current.id,commentId:current.comments[0]!.id,expectedRevision:current.commentRevision,mutationId:crypto.randomUUID(),status};}

describe('model anchors and bounded scene input',()=>{
 it('restores longer batches with unique valid UUIDs while retaining legacy short-batch IDs',async()=>{
  const s=store(),original=batch(),suggestions=Array.from({length:32},(_,i)=>({...advice.suggestions[0]!,title:`区域${i}`,actionPrompt:`区域${i}`}));
  const extended={...original,advice:{...advice,suggestions}},view=withComments(extended);
  expect(view.comments.slice(0,3).map(c=>c.id)).toEqual([0,1,2].map(i=>original.id.slice(0,-1)+i));
  expect(new Set(view.comments.map(c=>c.id)).size).toBe(32);expect(batchSchema.parse(view).comments).toHaveLength(32);
  expect(withComments(extended).comments).toEqual(view.comments);
  const saved=await s.repo.put(extended,async()=>{});expect(s.repo.get(owner)?.comments).toEqual(saved.comments);
  expect(()=>batchSchema.parse({...view,comments:view.comments.map((c,i)=>i===31?{...c,suggestionIndex:32}:c)})).toThrow();
 });
 it('replaces previous analysis with an empty batch, survives reload, and refuses old status writes',async()=>{
  const s=store(),previous=await s.repo.put(batch(),async()=>{}),oldChange=change(previous);
  const empty=await s.repo.put({...batch(),advice:{summary:'当前没有需要修改的地方。',suggestions:[]}},async()=>{});
  expect(batchSchema.parse(empty).comments).toEqual([]);expect(withComments(empty).comments).toEqual([]);
  const reopened=new CommentRepository({get:(key:string)=>s.rows.get(key)} as unknown as KvTable<string,Batch>);
  expect(reopened.get(owner)?.advice.suggestions).toEqual([]);
  await expect(s.repo.update(owner,oldChange,async()=>{})).rejects.toMatchObject({code:'BATCH_CHANGED'});
  await expect(s.repo.update(owner,{...oldChange,batchId:empty.id,expectedRevision:empty.commentRevision},async()=>{})).rejects.toMatchObject({code:'COMMENT_NOT_FOUND'});
  expect(s.writes()).toBe(2);
 });
 it('keeps comment metadata consistent when zero suggestions are allowed',()=>{
  const existing=withComments(batch());
  expect(()=>batchSchema.parse({...existing,advice:{summary:'没有问题',suggestions:[]}})).toThrow();
  expect(()=>batchSchema.parse({...existing,comments:[]})).toThrow();
  expect(()=>batchSchema.parse({...batch(),advice:{summary:'没有问题',suggestions:[]},comments:[]})).toThrow();
 });
 it('preserves signed Excalidraw path points so a closed triangle is not reduced to three ambiguous bounding boxes',()=>{
  const triangle={...scene,elements:[{id:'left',type:'line' as const,x:100,y:0,width:100,height:100,points:[[0,0],[-100,100]] as [number,number][]},{id:'right',type:'line' as const,x:100,y:0,width:100,height:100,points:[[0,0],[100,100]] as [number,number][]},{id:'base',type:'line' as const,x:0,y:100,width:200,height:0,points:[[0,0],[200,0]] as [number,number][]}]};
  const result=describeScene(triangle);
  expect(result.elements[0]?.points?.[1]).toEqual([-100,100]);
  const endpoints=result.elements.flatMap(e=>e.scenePoints!.map(([x,y])=>`${x},${y}`));
  expect([...new Set(endpoints)].sort()).toEqual(['0,100','100,0','200,100']);
  for(const endpoint of new Set(endpoints))expect(endpoints.filter(p=>p===endpoint)).toHaveLength(2);
 });
 it('does not fabricate absolute points by rotating around the line origin',()=>{
  const result=describeScene({...scene,elements:[{id:'rotated',type:'line',x:100,y:200,width:100,height:0,angle:Math.PI/2,points:[[0,0],[100,0]]}]});
  expect(result.elements[0]).not.toHaveProperty('scenePoints');expect(result.elements[0]?.scenePointsUnavailable).toBe('rotated');expect(result.elements[0]?.points).toEqual([[0,0],[100,0]]);
 });
 it('bounds path point payloads and marks truncation without sending freehand strokes or private metadata',()=>{
  const points=Array.from({length:1000},(_,i)=>[i,-i] as [number,number]);
  const result=describeScene({...scene,elements:[{id:'path',type:'arrow',x:0,y:0,width:999,height:999,points,customData:{private:'NO_LEAK'}},{id:'stroke',type:'freedraw',x:0,y:0,width:999,height:999,points}]});
  expect(result.elements[0]?.points).toHaveLength(32);expect(result.elements[0]?.pointsTruncated).toBe(true);
  expect(result.elements[1]).not.toHaveProperty('points');expect(JSON.stringify(result)).not.toContain('NO_LEAK');
 });
 it('retains an ID supplied for this analysis',()=>{expect(parseAdvice(JSON.stringify(advice),describeScene(scene).elements)).toEqual(advice);});
 it.each([{type:'element',elementId:'invented'},{type:'element',elementId:'deleted'},{type:'region',x:1e12,y:0},null,{type:'element',elementId:'navigation',execute:'code'}])('downgrades an invalid anchor to a global suggestion: %j',anchor=>{
  const parsed=parseAdvice(JSON.stringify({...advice,suggestions:[{...advice.suggestions[0],anchor}]}),describeScene({...scene,elements:[...scene.elements,{...scene.elements[0]!,id:'deleted',isDeleted:true}]}).elements);
  expect(parsed.suggestions[0]?.anchor).toBeUndefined();expect(parsed.suggestions[0]?.actionPrompt).toBe(advice.suggestions[0]?.actionPrompt);
 });
 it('accepts legacy global advice and rejects malformed JSON or executable extra fields',()=>{
  const {anchor:_,...global}=advice.suggestions[0]!;
  expect(parseAdvice(JSON.stringify({...advice,suggestions:[global]})).suggestions[0]?.anchor).toBeUndefined();
  expect(()=>parseAdvice('{broken')).toThrow('格式不完整');
  expect(()=>parseAdvice('这里是您的建议')).toThrow();
  expect(parseAdvice('```json\n'+JSON.stringify(advice)+'\n```',describeScene(scene).elements)).toEqual(advice);
  expect(()=>parseAdvice(JSON.stringify({...advice,suggestions:[{...global,tool:'execute'}]}))).toThrow('格式或长度');
 });
 it('limits structure size and element count and excludes unrelated state',()=>{
  const input={...scene,elements:Array.from({length:2000},(_,i)=>({...scene.elements[0]!,id:String(i).padEnd(256,'x'),customData:{secret:'UNRELATED'}}))};
  const result=describeScene(input);
  expect(result.elements.length).toBeLessThanOrEqual(ANALYSIS_LIMITS.maxElements);expect(result.truncated).toBe(true);expect(result.totalElements).toBe(2000);
  expect(new TextEncoder().encode(JSON.stringify(result.elements)).length).toBeLessThanOrEqual(ANALYSIS_LIMITS.maxStructureBytes);
  expect(JSON.stringify(result)).not.toContain('UNRELATED');expect(result).not.toHaveProperty('appState');
 });
 it('truncates element text by codepoints and omits deleted primitives',()=>{
  const result=describeScene({...scene,elements:[{...scene.elements[0]!,id:'deleted',isDeleted:true},{...scene.elements[0]!,type:'text',text:'😀'.repeat(1000)}]});
  expect(result.totalElements).toBe(1);expect(Array.from(result.elements[0]!.text!).length).toBe(160);
 });
 it('never rebinds a removed target by position or array index',()=>{
  expect(anchorTarget(advice.suggestions[0]!.anchor,scene.elements)?.id).toBe('navigation');
  expect(anchorTarget(advice.suggestions[0]!.anchor,[{...scene.elements[0]!,id:'different'}])).toBeNull();
  expect(anchorTarget(advice.suggestions[0]!.anchor,[{...scene.elements[0]!,isDeleted:true}])).toBeNull();
 });
});

describe('durable comments independent from drawing CAS',()=>{
 it('reads old batches as stable open comments without rewriting storage',()=>{
  const s=store(),old=batch();s.rows.set(ownerKey(owner),old);
  expect(batchSchema.parse(old)).toEqual(old);expect(s.repo.get(owner)).toEqual(s.repo.get(owner));
  expect(s.repo.get(owner)?.comments[0]?.status).toBe('open');expect(s.writes()).toBe(0);
 });
 it('updates a legacy batch without stored comment IDs and persists the synthesized target',async()=>{
  const s=store(),old=batch();s.rows.set(ownerKey(owner),old);
  const target=withComments(old).comments[0]!.id;
  const updated=await s.repo.update(owner,change(old),async()=>{});
  expect(updated.comments[0]).toMatchObject({id:target,status:'resolved'});
  expect(batchSchema.parse(s.rows.get(ownerKey(owner)))).toEqual(updated);
  expect(s.writes()).toBe(1);
 });
 it('persists resolve, reopen and ignore and restores them through a new repository',async()=>{
  const s=store(),initial=await s.repo.put(batch(),async()=>{});
  let current=await s.repo.update(owner,change(initial),async()=>{});expect(current.comments[0]?.status).toBe('resolved');
  current=await s.repo.update(owner,change(current,'open'),async()=>{});expect(current.comments[0]?.status).toBe('open');
  current=await s.repo.update(owner,change(current,'ignored'),async()=>{});
  expect(batchSchema.parse(current)).toEqual(current);expect(s.repo.get(owner)?.comments[0]?.status).toBe('ignored');
  const reopened=new CommentRepository({get:(k:string)=>s.rows.get(k)} as unknown as KvTable<string,Batch>);
  expect(reopened.get(owner)?.comments).toEqual(current.comments);
 });
 it('rejects racing status writes and deduplicates an ambiguous retry',async()=>{
  const s=store(),initial=await s.repo.put(batch(),async()=>{}),input=change(initial);
  const results=await Promise.allSettled([s.repo.update(owner,input,async()=>{}),s.repo.update(owner,change(initial,'ignored'),async()=>{})]);
  expect(results.map(r=>r.status)).toEqual(['fulfilled','rejected']);
  const saved=s.repo.get(owner)!;expect(await s.repo.update(owner,input,async()=>{})).toEqual(saved);
  await expect(s.repo.update(owner,{...input,status:'ignored'},async()=>{})).rejects.toMatchObject({code:'MUTATION_REUSED'});
 });
 it('does not attach old state changes to a new analysis or another session',async()=>{
  const s=store(),first=await s.repo.put(batch(),async()=>{}),input=change(first);
  await s.repo.put(batch(),async()=>{});
  await expect(s.repo.update(owner,input,async()=>{})).rejects.toMatchObject({code:'BATCH_CHANGED'});
  for(const identity of [{...owner,sessionId:'other'},{...owner,createdAt:'later'},{...owner,cwd:'/other'}]){
   expect(s.repo.get(identity)).toBeNull();await expect(s.repo.update(identity,input,async()=>{})).rejects.toMatchObject({code:'BATCH_CHANGED'});
  }
 });
 it('rechecks lifecycle immediately before a comment write',async()=>{
  const s=store(),first=await s.repo.put(batch(),async()=>{});let checks=0;
  await expect(s.repo.update(owner,change(first),async()=>{if(++checks===2)throw new Error('Session removed');})).rejects.toThrow('Session removed');
  expect(s.repo.get(owner)?.comments[0]?.status).toBe('open');
 });
 it('leaves drawing digest, analysis version and suggestion text unchanged',async()=>{
  const s=store(),first=await s.repo.put({...batch(),analysisRevision:crypto.randomUUID()},async()=>{}),digest=await contentDigest(scene);
  const resolved=await s.repo.update(owner,change(first),async()=>{});
  expect(resolved.contentDigest).toBe(first.contentDigest);expect(resolved.analysisRevision).toBe(first.analysisRevision);expect(resolved.advice).toEqual(first.advice);
  expect(await contentDigest(scene)).toBe(digest);expect(adviceIsStale(resolved,'digest','首页')).toBe(false);
  expect(adviceIsStale(resolved,'changed','首页')).toBe(true);expect(adviceIsStale(resolved,'digest','新用途')).toBe(true);
  expect(adviceIsStale(resolved,null,'首页')).toBe(true);
 });
 it('rejects inconsistent persisted comment indexes or duplicate IDs',()=>{
  const current=withComments(batch());expect(batchSchema.safeParse({...current,comments:[{...current.comments[0],suggestionIndex:2}]}).success).toBe(false);
  expect(batchSchema.safeParse({...current,commentRevision:undefined}).success).toBe(false);
 });
});
