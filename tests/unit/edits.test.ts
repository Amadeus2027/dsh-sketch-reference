import {it,expect} from 'vitest';
import type {KvTable} from '@deepseek-ai/dsh-storage-domain';
import {randomUUID} from 'node:crypto';
import {Repository} from '../../src/host/repository.ts';
import {EditRepository} from '../../src/host/edit-repository.ts';
import {proposalLabel,EDIT_LIMITS,proposeEditSchema,proposalSchema,validateOperations,validateEditScene,createdElementId,type EditProposal,type EditOperation} from '../../src/core/edits.ts';
import {canonical,ownerKey,type Drawing,type Owner} from '../../src/core/contracts.ts';
import {Autosave} from '../../src/editor/autosave.ts';
import {requestBodyLimit,SCENE_LIMITS,RPC_LIMITS} from '../../src/core/limits.ts';
import type {JsonValue} from '../../src/core/scene.ts';
import {SketchAgent} from '../../src/host/agent.ts';
import {CommentRepository} from '../../src/host/comment-repository.ts';
import {createSketchTools} from '../../src/host/tools.ts';
import type {AgentBatch} from '../../src/core/agent.ts';
import type {SessionHeader} from '@deepseek-ai/dsh-session';

const owner:Owner={sessionId:'edits',createdAt:'1',cwd:'/test'};
it('admits a bounded editable scene for confirmation without widening small read/update requests',()=>{expect(requestBodyLimit('proposal/apply')).toBe(SCENE_LIMITS.maxSceneBytes+RPC_LIMITS.envelopeBytes);expect(requestBodyLimit('proposal/dismiss')).toBe(RPC_LIMITS.envelopeBytes);});
function memory<T>(){const rows=new Map<string,T>();return {rows,table:{get:(k:string)=>rows.get(k),put:async(k:string,v:T)=>{rows.set(k,structuredClone(v));},update:async(k:string,f:(v:T)=>T)=>{const v=f(rows.get(k)!);rows.set(k,structuredClone(v));return v;},entries:()=>rows.entries(),get size(){return rows.size;}} as unknown as KvTable<string,T>};}
async function setup(){
 const drawings=new Repository(memory<Drawing>().table),store=memory<EditProposal>(),edits=new EditRepository(store.table,drawings),check=async()=>{};
 const drawing=await drawings.save(owner,{expectedRevision:null,mutationId:randomUUID(),goal:'任意草图',scene:{elements:[{id:'r',type:'rectangle',x:10,y:20,width:80,height:60},{id:'other',type:'ellipse',x:200,y:20,width:30,height:30}],appState:{viewBackgroundColor:'#ffffff'},files:{}}},check);
 const input=(operations:EditOperation[]=[{op:'move',elementId:'r',x:60,y:80}])=>({revision:drawing.revision,expectedProposalId:edits.get(owner)?.id??null,summary:'移动形状',operations});
 const proposal=()=>edits.propose(owner,input(),'call',check);
 return {drawings,store,edits,drawing,input,proposal,check};
}
it('proposals persist without changing drawings and enforce session/revision/CAS/idempotency',async()=>{
 const s=await setup(),before=canonical(s.drawing),input=s.input();const p=await s.proposal();expect(proposalSchema.parse(JSON.parse(JSON.stringify(p)))).toEqual(p);expect(canonical(s.drawings.get(owner))).toBe(before);
 expect((await s.edits.propose(owner,input,'call',s.check)).id).toBe(p.id);
 await expect(s.edits.propose(owner,{...input,summary:'different'},'call',s.check)).rejects.toMatchObject({code:'MUTATION_REUSED'});
 await expect(s.edits.propose(owner,input,'second',s.check)).rejects.toMatchObject({code:'PROPOSAL_CHANGED'});
 await expect(s.edits.propose(owner,{...s.input(),revision:randomUUID()},'stale',s.check)).rejects.toMatchObject({code:'REVISION_CONFLICT'});
 expect(new EditRepository(s.store.table,s.drawings).get(owner)?.id).toBe(p.id);expect(s.edits.get({...owner,cwd:'/else'})).toBeNull();expect(s.edits.get({...owner,createdAt:'2'})).toBeNull();
});
it('returns a tiny unchanged response rather than retransmitting the recovery snapshot on notifications',async()=>{
 const s=await setup(),p=await s.proposal();expect(s.edits.read(owner,null).proposal?.id).toBe(p.id);
 const response=s.edits.read(owner,{knownId:p.id,knownStatus:p.status});expect(response).toEqual({available:true,unchanged:true,proposal:null});expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(100);
 await s.edits.dismiss(owner,p.id,s.check);expect(s.edits.read(owner,{knownId:p.id,knownStatus:'pending'})).toMatchObject({unchanged:false,proposal:{status:'dismissed'}});
});
it('exposes only a proposal tool, binds its owner to the official Agent execution context, and supplies no apply tool',async()=>{
 const s=await setup(),agent=new SketchAgent({snapshot:async(_session,signal)=>{signal.throwIfAborted();return {owner,drawing:s.drawings.get(owner)};},check:async(_owner,_revision,signal)=>signal.throwIfAborted(),changed:()=>{}},new CommentRepository(memory<AgentBatch>().table),s.edits);
 const tools=createSketchTools(agent,new AbortController().signal,p=>p);expect(tools.map(t=>t.name)).toEqual(['sketch_read','sketch_annotate','sketch_propose_edit','sketch_graph_read']);
 const exec={signal:new AbortController().signal,callId:'native'} as Parameters<typeof tools[0]['execute']>[1];
 await expect(tools[2]!.execute(s.input(),exec)).rejects.toThrow('owning Agent');
 await expect(tools[2]!.execute(s.input(),{...exec,agent:{session:{header:{id:owner.sessionId,createdAt:1,cwd:owner.cwd} as unknown as SessionHeader}}} as typeof exec)).resolves.toMatchObject({status:'pending'});
 expect(s.drawings.get(owner)?.revision).toBe(s.drawing.revision);expect(agent.measurements.at(-1)).toMatchObject({tool:'sketch_propose_edit',inputTokens:null});
});
it('validates actual deltas and refuses unrelated content, forged creates and arbitrary fields',async()=>{
 const s=await setup(),p=await s.proposal(),scene=structuredClone(p.before);Object.assign(scene.elements[0]!,{x:60,y:80});expect(()=>validateEditScene(p,scene)).not.toThrow();
 const forged=structuredClone(scene);forged.elements[1]!.width=900;expect(()=>validateEditScene(p,forged)).toThrow('未提议');
 const style=structuredClone(scene);style.elements[0]!.strokeColor='#fff';expect(()=>validateEditScene(p,style)).toThrow('未提议');
 expect(proposeEditSchema.safeParse({...s.input(),scene}).success).toBe(false);expect(proposeEditSchema.safeParse({...s.input(),operations:[{op:'move',elementId:'r',x:1,y:2,execute:'code'}]}).success).toBe(false);
 const c=await s.edits.propose(owner,s.input([{op:'create',type:'rectangle',x:0,y:0,width:40,height:30}]),'create',s.check);
 const created={...c.before,elements:[...c.before.elements,{id:createdElementId(c.id,0),type:'rectangle' as const,x:0,y:0,width:40,height:30}]};expect(()=>validateEditScene(c,created)).not.toThrow();
 created.elements.at(-1)!.frameId='unproposed-frame';expect(()=>validateEditScene(c,created)).toThrow();delete created.elements.at(-1)!.frameId;
 created.elements.at(-1)!.roundness={type:3};expect(()=>validateEditScene(c,created)).toThrow();delete created.elements.at(-1)!.roundness;
 created.elements.at(-1)!.customData={code:'never'};expect(()=>validateEditScene(c,created)).toThrow();
});
it('applies through drawing CAS and safely retries a lost acknowledgement without a second drawing write',async()=>{
 const s=await setup(),p=await s.proposal(),scene=structuredClone(p.before);Object.assign(scene.elements[0]!,{x:60,y:80});
 const saved=await s.edits.apply(owner,p.id,scene,s.check);expect(saved.mutationId).toBe(p.id);expect(saved.revision).not.toBe(p.baseRevision);expect(s.edits.get(owner)?.status).toBe('applied');
 expect((await s.edits.apply(owner,p.id,scene,s.check)).revision).toBe(saved.revision);
 await s.drawings.save(owner,{expectedRevision:saved.revision,mutationId:randomUUID(),scene:p.before,goal:p.goal},s.check);
 await expect(s.edits.apply(owner,p.id,scene,s.check)).rejects.toMatchObject({code:'PROPOSAL_CHANGED'});expect(s.drawings.get(owner)?.scene).toEqual(p.before);
});
it('deduplicates no-op confirmations and simultaneous confirmations of the same proposal',async()=>{
 const s=await setup(),noop=await s.edits.propose(owner,s.input([{op:'move',elementId:'r',x:10,y:20}]),'noop',s.check);
 const first=await s.edits.apply(owner,noop.id,noop.before,s.check);expect(first.revision).toBe(s.drawing.revision);expect((await s.edits.apply(owner,noop.id,noop.before,s.check)).revision).toBe(first.revision);
 const p=await s.edits.propose(owner,s.input(),'next',s.check),scene=structuredClone(p.before);Object.assign(scene.elements[0]!,{x:60,y:80});
 const results=await Promise.all([s.edits.apply(owner,p.id,scene,s.check),s.edits.apply(owner,p.id,scene,s.check)]);expect(results[0]!.revision).toBe(results[1]!.revision);
});
it('recovers a drawing commit when subsequent proposal metadata persistence fails',async()=>{
 const s=await setup(),p=await s.proposal(),scene=structuredClone(p.before);Object.assign(scene.elements[0]!,{x:60,y:80});
 const put=s.store.table.put.bind(s.store.table);let fail=true;s.store.table.put=async(...args)=>{if(fail){fail=false;throw new Error('metadata failed');}return put(...args);};
 await expect(s.edits.apply(owner,p.id,scene,s.check)).rejects.toThrow('metadata failed');expect(s.drawings.get(owner)?.mutationId).toBe(p.id);
 const committed=s.drawings.get(owner)!.revision;expect((await s.edits.apply(owner,p.id,scene,s.check)).revision).toBe(committed);expect(s.edits.get(owner)?.status).toBe('applied');
});
it('refuses stale, dismissed, replaced and cancelled proposals without changing the latest drawing',async()=>{
 const s=await setup(),p=await s.proposal();await s.edits.dismiss(owner,p.id,s.check);
 await expect(s.edits.apply(owner,p.id,p.before,s.check)).rejects.toThrow();
 const p2=await s.edits.propose(owner,s.input(),'new',s.check);await expect(s.edits.dismiss(owner,p.id,s.check)).rejects.toMatchObject({code:'PROPOSAL_CHANGED'});
 const changed=await s.drawings.save(owner,{expectedRevision:s.drawing.revision,mutationId:randomUUID(),scene:s.drawing.scene,goal:'changed'},s.check);
 const scene=structuredClone(p2.before);Object.assign(scene.elements[0]!,{x:60,y:80});await expect(s.edits.apply(owner,p2.id,scene,s.check)).rejects.toMatchObject({code:'REVISION_CONFLICT'});expect(s.drawings.get(owner)).toEqual(changed);
 const abort=new AbortController();abort.abort();await expect(s.edits.propose(owner,s.input(),'abort',async()=>abort.signal.throwIfAborted())).rejects.toThrow();
});
it('rejects locked/bound/grouped targets, unsupported resizing and duplicate deletion',async()=>{
 const s=await setup(),move:EditOperation={op:'move',elementId:'r',x:0,y:0};
 for(const extra of [{locked:true},{groupIds:['g']},{boundElements:[{id:'label',type:'text'}]}] as Record<string,JsonValue>[])expect(()=>validateOperations({...s.drawing.scene,elements:[{...s.drawing.scene.elements[0]!,...extra}]},[move])).toThrow('首版');
 expect(()=>validateOperations({...s.drawing.scene,elements:[{id:'text',type:'text',text:'a',x:0,y:0,width:50,height:20}]},[{op:'resize',elementId:'text',width:40,height:30}])).toThrow('首版');
 expect(()=>validateOperations(s.drawing.scene,[{op:'delete',elementId:'r'},{op:'delete',elementId:'r'}])).toThrow();
 expect(proposeEditSchema.safeParse(s.input([{op:'create',type:'text',x:0,y:0,width:1,height:1}])).success).toBe(false);
 expect(proposeEditSchema.safeParse(s.input(Array(21).fill(move))).success).toBe(false);
});
it('only adopts externally acknowledged saves into a settled queue, then supports normal undo persistence',async()=>{
 const s=await setup(),queue=new Autosave(owner,s.drawing,input=>s.drawings.save(owner,input,s.check),()=>{},()=>{}),p=await s.proposal(),scene=structuredClone(p.before);Object.assign(scene.elements[0]!,{x:60,y:80});
 const saved=await s.edits.apply(owner,p.id,scene,s.check);queue.acceptExternal(saved,p.baseRevision);expect(queue.revision).toBe(saved.revision);expect(queue.state).toBe('clean');
 queue.update({scene:p.before,goal:p.goal});expect(()=>queue.acceptExternal(saved,saved.revision)).toThrow();await queue.settle();expect(s.drawings.get(owner)?.scene).toEqual(p.before);queue.dispose();
});

it('rejects text requiring private normalization before proposal admission, retaining legacy record compatibility',async()=>{
 const s=await setup();for(const text of ['a\tb','a\r\nb']){const args=s.input([{op:'create',type:'text',x:0,y:0,width:100,height:30,text}]);expect(proposeEditSchema.safeParse(args).success).toBe(true);await expect(s.edits.propose(owner,args,'text',s.check)).rejects.toMatchObject({code:'UNSUPPORTED_EDIT'});}
 expect(s.edits.get(owner)).toBeNull();expect(s.drawings.get(owner)).toEqual(s.drawing);
});

it('admits signed two-point arrows including axes while refusing malformed spans and unrelated fields',async()=>{
 const s=await setup();
 for(const [dx,dy] of [[80,60],[-80,60],[80,-60],[-80,-60],[80,0],[-80,0],[0,60],[0,-60]]){
  const op={op:'create',type:'arrow',x:300,y:200,width:Math.abs(dx!),height:Math.abs(dy!),points:[[0,0],[dx,dy]]};
  expect(proposeEditSchema.safeParse(s.input([op] as EditOperation[])).success).toBe(true);
 }
 const arrow={op:'create',type:'arrow',x:300,y:200,width:80,height:60,points:[[0,0],[-80,-60]]};
 for(const op of [{...arrow,points:[[1,0],[-80,-60]]},{...arrow,points:[[0,0],[-79,-60]]},{...arrow,points:[[0,0],[-80,-60],[0,0]]},{...arrow,width:0,height:0,points:[[0,0],[0,0]]},{...arrow,x:-100000},{...arrow,type:'rectangle'},{...arrow,width:-80}])expect(proposeEditSchema.safeParse(s.input([op] as EditOperation[])).success).toBe(false);
});

it('checks the declared arrow direction, position, spans and bindings against the confirmed proposal',async()=>{
 const s=await setup(),op:EditOperation={op:'create',type:'arrow',x:300,y:200,width:80,height:60,points:[[0,0],[-80,-60]]};
 const p=await s.edits.propose(owner,s.input([op]),'reverse-arrow',s.check);
 const scene:Drawing['scene']={...p.before,elements:[...p.before.elements,{id:createdElementId(p.id,0),type:'arrow',x:300,y:200,width:80,height:60,points:[[-0.5,-0.5],[-79.5,-59.5]],startBinding:null,endBinding:null,startArrowhead:null,endArrowhead:'arrow'}]};
 expect(()=>validateEditScene(p,scene)).not.toThrow();
 for(const extra of [{points:[[0.5,0.5],[79.5,59.5]]},{x:301},{width:81},{startBinding:{elementId:'r'}}]){
  const forged=structuredClone(scene);Object.assign(forged.elements.at(-1)!,extra);expect(()=>validateEditScene(p,forged)).toThrow();
 }
 const horizontal=await s.edits.propose(owner,{...s.input([{op:'create',type:'arrow',x:300,y:200,width:80,height:0,points:[[0,0],[-80,0]]}]),expectedProposalId:p.id},'horizontal-arrow',s.check);
 const shifted:Drawing['scene']={...horizontal.before,elements:[...horizontal.before.elements,{id:createdElementId(horizontal.id,0),type:'arrow',x:300,y:200,width:80,height:0,points:[[0,0.1],[-80,0.1]],startArrowhead:null,endArrowhead:'arrow'}]};
 expect(()=>validateEditScene(horizontal,shifted)).toThrow('箭头');
});

it('rejects native-collapsing arrow spans before storing, while keeping legacy records readable',async()=>{
 const s=await setup();
 for(const width of [0.5,1]){
  const args=s.input([{op:'create',type:'arrow',x:0,y:0,width,height:0}]);
  expect(proposeEditSchema.safeParse(args).success).toBe(true);
  await expect(s.edits.propose(owner,args,'small-'+width,s.check)).rejects.toMatchObject({code:'UNSUPPORTED_EDIT',message:expect.stringContaining('大于 1')});
 }
 expect(s.edits.get(owner)).toBeNull();expect(s.drawings.get(owner)).toEqual(s.drawing);
 const p=await s.edits.propose(owner,s.input([{op:'create',type:'arrow',x:0,y:0,width:1.5,height:0}]),'native-safe',s.check);
 expect(proposalSchema.safeParse({...p,operations:[{op:'create',type:'arrow',x:0,y:0,width:0.5,height:0}]}).success).toBe(true);
});
it('checks growing confirmation and dismissal receipts before writing or changing a drawing',async()=>{
 const s=await setup(),p=await s.proposal(),pendingBytes=Buffer.byteLength(JSON.stringify(p));
 // A synthetic historical record fills the remaining quota exactly. The actual
 // repository admission and byte calculation are exercised, not mocked away.
 const padding='x'.repeat(EDIT_LIMITS.storageBytes-pendingBytes-2);
 s.store.rows.set('history',{toJSON:()=>padding} as unknown as EditProposal);
 const scene=structuredClone(p.before);Object.assign(scene.elements[0]!,{x:60,y:80});
 await expect(s.edits.apply(owner,p.id,scene,s.check)).rejects.toMatchObject({code:'STORAGE_FULL'});
 await expect(s.edits.dismiss(owner,p.id,s.check)).rejects.toMatchObject({code:'STORAGE_FULL'});
 expect(s.drawings.get(owner)).toEqual(s.drawing);expect(s.store.rows.get(ownerKey(owner))?.status).toBe('pending');
 s.store.rows.delete('history');await expect(s.edits.apply(owner,p.id,scene,s.check)).resolves.toMatchObject({mutationId:p.id});
});

it('separates preview, stale, dismissed and historical applied receipts after undo',()=>{
 const pending={status:'pending',baseRevision:'before'} as EditProposal;
 expect(proposalLabel(pending,'before',false,false)).toBe('待预览');
 expect(proposalLabel(pending,'before',false,true)).toBe('已预览 · 待确认');
 expect(proposalLabel(pending,'before',true,true)).toBe('需重新提议');
 expect(proposalLabel(pending,'other',false,true)).toBe('需重新提议');
 expect(proposalLabel({...pending,status:'dismissed'},'other',false,true)).toBe('已忽略');
 const applied={...pending,status:'applied' as const,resultRevision:'after'};
 expect(proposalLabel(applied,'after',false,true)).toBe('已应用（历史记录）');
 expect(proposalLabel(applied,'after',true,true)).toBe('曾应用 · 画板已变化');
 expect(proposalLabel(applied,'undo',false,true)).toBe('曾应用 · 画板已变化');
});

it('requires an explicit base for a second move of the same target and records replacement',async()=>{
 const s=await setup(),first=await s.proposal();
 const replacement=s.input([{op:'move',elementId:'r',x:100,y:80}]);
 await expect(s.edits.propose(owner,replacement,'retry-move',s.check)).rejects.toMatchObject({code:'MOVE_BASE_REQUIRED'});
 expect(s.edits.get(owner)?.id).toBe(first.id);
 const second=await s.edits.propose(owner,{...replacement,moveBase:'pending'},'retry-move',s.check);
 expect(second.supersedesProposalId).toBe(first.id);
 expect(s.edits.get(owner)?.id).toBe(second.id);
 expect(s.drawings.get(owner)?.scene).toEqual(first.before);
 await expect(s.edits.apply(owner,first.id,first.before,s.check)).rejects.toMatchObject({code:'PROPOSAL_CHANGED'});
 const newer=await s.drawings.save(owner,{expectedRevision:s.drawing.revision,mutationId:randomUUID(),scene:s.drawing.scene,goal:'新的用途'},s.check);
 await expect(s.edits.propose(owner,{...replacement,revision:newer.revision,expectedProposalId:second.id,moveBase:'pending'},'stale-base',s.check))
  .rejects.toMatchObject({code:'MOVE_BASE_UNAVAILABLE'});
});

it('validates bounded style changes against the original element without allowing unrelated deltas',async()=>{
 const s=await setup(),style={op:'style' as const,elementId:'r',backgroundColor:'#fff2b3',strokeColor:'#253555',strokeWidth:2,fillStyle:'solid' as const};
 const proposal=await s.edits.propose(owner,s.input([style]),'restyle',s.check);
 const scene=structuredClone(proposal.before);
 const {op:_op,elementId:_id,...change}=style;
 Object.assign(scene.elements[0]!,change);
 expect(()=>validateEditScene(proposal,scene)).not.toThrow();
 const forged=structuredClone(scene);forged.elements[0]!.x++;
 expect(()=>validateEditScene(proposal,forged)).toThrow('未提议');
 for(const invalid of [{op:'style',elementId:'r'},{...style,backgroundColor:'url(example)'},{...style,strokeWidth:17},{...style,x:200}]){
  expect(proposeEditSchema.safeParse({...s.input(),operations:[invalid]}).success).toBe(false);
 }
 expect(()=>validateOperations(proposal.before,[{op:'style',elementId:'r',fontSize:28}])).toThrow('独立文字');
 const text={id:'label',type:'text' as const,x:100,y:200,width:100,height:25,text:'标签',fontSize:20,lineHeight:1.25,autoResize:true};
 const textProposal={...proposal,before:{...proposal.before,elements:[text]},operations:[{op:'style' as const,elementId:'label',fontSize:28}]};
 const textScene={...textProposal.before,elements:[{...text,fontSize:28,width:140,height:35}]};
 expect(()=>validateEditScene(textProposal,textScene)).not.toThrow();
 expect(()=>validateEditScene(textProposal,{...textScene,elements:[{...textScene.elements[0]!,width:900}]})).toThrow('文字尺寸');
 expect(()=>validateEditScene(textProposal,{...textScene,elements:[{...textScene.elements[0]!,text:'换文字'}]})).toThrow('未提议');
});
