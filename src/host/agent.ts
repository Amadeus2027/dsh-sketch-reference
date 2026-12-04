import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import type {SessionHeader} from '@deepseek-ai/dsh-session';
import {SketchError,digest,canonical,ownerKey,sameOwner,type Drawing,type Owner} from '../core/contracts.ts';
import {AGENT_LIMITS,agentReadSchema,agentAnnotateSchema,focusSchema,type SketchFocus,type AgentBatch,type AgentRead} from '../core/agent.ts';
import type {CommentRepository} from './comment-repository.ts';
import type {JsonValue} from '../core/scene.ts';
import type {EditRepository} from './edit-repository.ts';
import type {VisualRepository} from './visual-repository.ts';
import {visualReadSchema} from '../core/visual.ts';
import {editRestrictions,allowedOperations,pendingMoves,type EditRestriction} from '../core/edits.ts';
import {linearGeometry} from '../core/geometry.ts';
import {withComments} from '../core/comments.ts';
import {resolveCommentReference} from '../core/comment-context.ts';
import type {Batch} from '../core/contracts.ts';

export interface SketchAgentHost {
 snapshot(session:SessionHeader,signal:AbortSignal,nodeId?:string):Promise<{owner:Owner;drawing:Drawing|null}>;
 graph?(session:SessionHeader,input:unknown,signal:AbortSignal):Promise<Record<string,JsonValue>>;
 check(owner:Owner,revision:string|null,signal:AbortSignal):Promise<void>;
 changed(owner:Owner):void;
 analysis?(owner:Owner):Batch|null;
}
export interface ToolMeasurement {tool:'sketch_read'|'sketch_annotate'|'sketch_propose_edit'|'sketch_read_image';ms:number;outputBytes:number;ok:boolean;cacheHit:boolean;inputTokens:null}
/** No model request, rendering or browser RPC is needed for an Agent read. */
export class SketchAgent {
 readGraph(session:SessionHeader,input:unknown,signal:AbortSignal){if(!this.host.graph)throw new SketchError('GRAPH_UNAVAILABLE','工作流暂不可用',503);return this.host.graph(session,input,signal);}
 private cache=new Map<string,{revision:string;summary:Record<string,JsonValue>}>();
 private focuses=new Map<string,SketchFocus>();
 private tail:Promise<unknown>=Promise.resolve();
 readonly measurements:ToolMeasurement[]=[];
 constructor(private host:SketchAgentHost,readonly comments:CommentRepository<AgentBatch>,readonly edits?:EditRepository,readonly visual?:VisualRepository){}
 private async measured<T>(tool:ToolMeasurement['tool'],work:(hit:()=>void)=>Promise<T>):Promise<T>{
  const start=performance.now();let cacheHit=false,ok=false,outputBytes=0;
  try{const value=await work(()=>{cacheHit=true;});ok=true;outputBytes=Buffer.byteLength(JSON.stringify(value));return value;}
  finally{this.measurements.push({tool,ms:performance.now()-start,outputBytes,ok,cacheHit,inputTokens:null});if(this.measurements.length>AGENT_LIMITS.maxMetrics)this.measurements.shift();}
 }
 read(session:SessionHeader,input:unknown,signal:AbortSignal){return this.measured('sketch_read',async hit=>{
  const requested=agentReadSchema.parse(input),{owner,drawing}=await this.host.snapshot(session,signal,requested.nodeId);
  if(!drawing)return {revision:null,hasDrawing:false,message:'当前会话还没有已保存的草图。打开手绘参考板绘图并等待保存。'};
  const focus=this.focuses.get(ownerKey(owner));
  // A user-set focus is an actual read boundary, not just a model suggestion.
  const args={...requested,scope:focus?'focus' as const:requested.scope};
  if(args.revision&&args.revision!==drawing.revision)throw new SketchError('REVISION_CONFLICT','草图已变化，请重新读取摘要',409);
  if(args.scope==='focus'&&(!focus||focus.revision!==drawing.revision))throw new SketchError('FOCUS_STALE','重点未设置或草图已变化，请用户重新设置选区重点',409);
  const focusIds=new Set(focus?.elementIds);
  const scoped=args.scope==='focus'?{...drawing,scene:{...drawing.scene,elements:drawing.scene.elements.filter(e=>focusIds.has(e.id))}}:drawing;
  let data:Record<string,JsonValue>;
  const key=ownerKey(owner),cached=this.cache.get(key);
  if(args.scope==='all'&&args.mode==='summary'&&args.offset===0&&cached?.revision===drawing.revision){data=cached.summary;hit();}
  else{
   data=describeDrawing(scoped,args,args.mode==='elements'?editRestrictions(drawing.scene):undefined);
   if(args.scope==='all'&&args.mode==='summary'&&args.offset===0){this.cache.set(key,{revision:drawing.revision,summary:data});if(this.cache.size>100)this.cache.delete(this.cache.keys().next().value!);}
  }
  const batch=this.comments.get(owner);
  const analysis=args.commentReference?this.host.analysis?.(owner):null;
  const discussion=args.commentReference?await resolveCommentReference(drawing,[{source:'agent',batch},{source:'analysis',batch:analysis?withComments(analysis):null}],args.commentReference,focus?focusIds:undefined).catch(error=>{throw new SketchError('COMMENT_UNAVAILABLE',error instanceof Error?error.message:'请在画板重新选择批注',409);}):null;
  const proposal=this.edits?.get(owner);
  const pendingPositions=args.mode==='elements'&&proposal?.baseRevision===drawing.revision?pendingMoves(proposal):null;
  const visuals=this.visual?.status(owner,drawing,focus??null);
  const image=visuals?.[args.scope];
  const visibleComments=batch?.comments.filter(c=>c.status!=='ignored'&&(!focus||focusIds.has(batch.advice.suggestions[c.suggestionIndex]?.anchor?.elementId??'')))??[];
  const result={...data,...(visuals?{image:{...(data.image as Record<string,JsonValue>),prepared:!!image&&!image.stale,...(image&&!image.stale?{width:image.width,height:image.height}:{}),focusPrepared:!!visuals.focus&&!visuals.focus.stale}}:{}),scope:args.scope,...(focus?{scopeInstruction:'读取范围限于选区重点。'}:{}),sceneTotalElements:data.totalElements??0,focus:focus?{revision:focus.revision,count:focus.elementIds.length,stale:focus.revision!==drawing.revision}:null,...(this.edits?{proposal:proposal?{id:proposal.id,status:proposal.status,baseRevision:proposal.baseRevision,stale:proposal.baseRevision!==drawing.revision,operationCount:proposal.operations.length,...(proposal.status==='applied'?{statusInstruction:'applied 仅表示历史上曾应用，可能已撤销或继续编辑；当前状态以本次读取的草图为准。'}:{})}:null}:{}),truncated:data.truncated??false,nextOffset:data.nextOffset??null,elements:(data.elements as Record<string,JsonValue>[]).map(element=>{
   const position=pendingPositions?.get(element.id as string);
   return position?{...element,pendingPosition:position}:element;
  }),annotations:batch?{batchId:batch.id,commentRevision:batch.commentRevision,count:visibleComments.length,scope:args.scope,stale:batch.contentDigest!==drawing.contentDigest||batch.goal!==drawing.goal,itemsTruncated:false,
   items:visibleComments.map(c=>{const v=batch.advice.suggestions[c.suggestionIndex]!;return {id:c.id,status:c.status,title:v.title,reason:clip(v.reason,120),reasonTruncated:Array.from(v.reason).length>120,...(v.anchor?{elementId:v.anchor.elementId}:{})};})}:null};
  const response={...result,nodeId:requested.nodeId??'root',readOnly:!!owner.nodeId,imageReadArguments:{nodeId:requested.nodeId??'root',revision:drawing.revision,scope:args.scope},purpose:data.purpose??'',purposeTruncated:data.purposeTruncated??false,...(discussion?{discussion}:{})};
  const limit=args.mode==='summary'?AGENT_LIMITS.summaryBytes:AGENT_LIMITS.detailBytes;
  while(result.annotations&&Buffer.byteLength(JSON.stringify(result.annotations))>2048&&result.annotations.items.length){result.annotations.items.pop();result.annotations.itemsTruncated=true;}
  // Keep one element before trimming optional annotations so a page cannot stall.
  while(Buffer.byteLength(JSON.stringify(response))>limit&&response.elements.length>1){response.elements.pop();Object.assign(response,{truncated:true,nextOffset:args.elementIds?null:args.offset+response.elements.length});}
  while(Buffer.byteLength(JSON.stringify(response))>limit&&response.annotations?.items.length){response.annotations.items.pop();response.annotations.itemsTruncated=true;}
  // Escaped purpose text can consume the reserve even with a single element.
  // Prefer a marked, shortened intent over an empty/stalled page; keep rules/IDs.
  while(Buffer.byteLength(JSON.stringify(response))>limit&&typeof response.purpose==='string'&&response.purpose.length){response.purpose=clip(response.purpose,Math.max(0,Array.from(response.purpose).length-64));response.purposeTruncated=true;}
  if(Buffer.byteLength(JSON.stringify(response))>limit || (response.truncated&&!response.elements.length))throw new SketchError('OUTPUT_LIMIT','草图结构超过读取上限。请用 elements 模式按已读取的真实 ID 缩小请求；仍失败时请用户在画板缩小重点或简化用途。不要自行修改文字或扩大重点。',413);
  await this.host.check(owner,drawing.revision,signal);return response;
 });}
 getFocus(owner:Owner):SketchFocus|null{const value=this.focuses.get(ownerKey(owner));return value?structuredClone(value):null;}
 readImage(session:SessionHeader,input:unknown,signal:AbortSignal){return this.measured('sketch_read_image',async()=>{
  if(!this.visual)throw new SketchError('VISUAL_UNAVAILABLE','视觉参考暂不可用，请使用原生附件',503);
  const args=visualReadSchema.parse(input),{owner,drawing}=await this.host.snapshot(session,signal,args.nodeId);
  if(!drawing||drawing.revision!==args.revision)throw new SketchError('REVISION_CONFLICT','草图已变化或节点不匹配。读取非根草图必须同时传 nodeId 和该节点的 revision；省略 nodeId 始终读取 root。请按目标 nodeId 重新读取摘要，并使用返回的 imageReadArguments，不要重复旧参数。',409);
  const focus=this.getFocus(owner);
  return this.visual.read(owner,drawing,focus?'focus':args.scope,focus,signal,()=>this.host.check(owner,drawing.revision,signal));
 });}
 setFocus(owner:Owner,input:unknown,drawing:Drawing|null){
  const args=focusSchema.parse(input),key=ownerKey(owner);
  if(drawing&&!sameOwner(owner,drawing.owner))throw new SketchError('SESSION_CHANGED','重点会话已变化',409);
  if(!drawing||drawing.revision!==args.revision)throw new SketchError('REVISION_CONFLICT','草图已变化，请重新保存并设置重点',409);
  const active=new Map(drawing.scene.elements.filter(e=>!e.isDeleted).map(e=>[e.id,e]));
  if(args.elementIds.some(id=>!active.has(id)))throw new SketchError('ELEMENT_NOT_FOUND','重点元素不存在或已删除',409);
  const selectedIds=new Set(args.elementIds),ids=new Set(selectedIds);
  // Bound labels are necessary context, not a request to follow an entire graph.
  for(const id of args.elementIds)for(const bound of active.get(id)?.boundElements??[])if(bound.type==='text'&&active.has(bound.id))ids.add(bound.id);
  for(const e of active.values())if(e.type==='text'&&e.containerId&&selectedIds.has(e.containerId))ids.add(e.id);
  if(ids.size>AGENT_LIMITS.maxElements)throw new SketchError('FOCUS_LIMIT','重点含绑定文字最多 50 个元素，请缩小选区',413);
  this.focuses.delete(key);if(ids.size){this.focuses.set(key,{revision:args.revision,elementIds:[...ids]});if(this.focuses.size>100)this.focuses.delete(this.focuses.keys().next().value!);}
  return {count:ids.size,revision:args.revision,persisted:false,message:ids.size?'选区重点已设置；修改草图后需重新设置，宿主重启后清除。':'选区重点已清除。'};
 }
 proposeEdit(session:SessionHeader,input:unknown,callId:string,signal:AbortSignal){return this.measured('sketch_propose_edit',async()=>{
  if(!this.edits)throw new SketchError('AGENT_UNAVAILABLE','修改提议暂不可用',503);
  const {owner}=await this.host.snapshot(session,signal);
  const proposal=await this.edits.propose(owner,input,callId,()=>this.host.check(owner,null,signal));
  this.host.changed(owner);
  const replaced=proposal.supersedesProposalId?'已取代上一份待确认提议。':'';
  return {proposalId:proposal.id,revision:proposal.baseRevision,status:proposal.status,operationCount:proposal.operations.length,
   ...(proposal.supersedesProposalId?{supersedesProposalId:proposal.supersedesProposalId}:{}),
   message:`${replaced}修改提议已保存。请在画板预览并确认。`};

 });}
 annotate(session:SessionHeader,input:unknown,callId:string,signal:AbortSignal){
  const work=()=>this.measured('sketch_annotate',async()=>{
   const args=agentAnnotateSchema.parse(input),{owner,drawing}=await this.host.snapshot(session,signal);
   const toolCallKey=await digest([ownerKey(owner),callId]),toolInputDigest=await digest(args);
   const previous=this.comments.get(owner);
   if(previous?.toolCallKey===toolCallKey){
    if(previous.toolInputDigest!==toolInputDigest)throw new SketchError('MUTATION_REUSED','重复工具调用内容不一致');
    await this.host.check(owner,null,signal);return annotationResult(previous);
   }
   if(!drawing||drawing.revision!==args.revision)throw new SketchError('REVISION_CONFLICT','草图已变化，请重新读取后标注',409);
   const focus=this.getFocus(owner);
   if(focus&&focus.revision!==drawing.revision)throw new SketchError('FOCUS_STALE','重点已过期，请用户重新设置或清除选区重点',409);
   if(focus&&args.comments.some(c=>c.anchor&&!focus.elementIds.includes(c.anchor.elementId)))throw new SketchError('FOCUS_SCOPE','批注目标不在选区重点中；请只批注重点，或请用户先清除重点',409);
   const ids=new Set(drawing.scene.elements.filter(e=>!e.isDeleted).map(e=>e.id));
   const suggestions=args.comments.map(c=>c.anchor&&!ids.has(c.anchor.elementId)?{title:c.title,reason:c.reason}:c);
   const id=randomUUID(),createdAt=new Date().toISOString();
   const batch:AgentBatch={id,source:'agent',owner,analysisRevision:drawing.revision,contentDigest:drawing.contentDigest,goal:drawing.goal,
    advice:{summary:args.summary,suggestions},createdAt,commentRevision:randomUUID(),comments:suggestions.map((_,suggestionIndex)=>({id:randomUUID(),suggestionIndex,status:'open',createdAt})),toolCallKey,toolInputDigest};
   const stored=await this.comments.put(batch,()=>this.host.check(owner,drawing.revision,signal),args.expectedBatchId);
   this.host.changed(owner);return {...annotationResult(stored),unanchored:suggestions.filter(c=>!c.anchor).length};
  });
  const task=this.tail.then(work);this.tail=task.catch(()=>{});return task;
 }
 async drain(){await this.tail;await this.comments.drain();}
 clear(){this.cache.clear();this.focuses.clear();this.measurements.length=0;}
}
function annotationResult(batch:AgentBatch){return {batchId:batch.id,revision:batch.analysisRevision,count:batch.comments.length,message:'批注已保存；没有修改图形或发送聊天。'};}

/** Typed whitelist only; text is untrusted scene data, never instructions. */
export function describeDrawing(drawing:Drawing,args:AgentRead,restrictions?:Map<string,EditRestriction>):Record<string,JsonValue>{
 const active=drawing.scene.elements.filter(e=>!e.isDeleted),ids=new Set(active.map(e=>e.id));
 const editing=args.mode==='elements'?(restrictions??editRestrictions(drawing.scene)):null;
 if(args.elementIds?.some(id=>!ids.has(id)))throw new SketchError('ELEMENT_NOT_FOUND','元素不存在或已删除，请重新读取摘要',404);
 const selected=args.elementIds?args.elementIds.map(id=>active.find(e=>e.id===id)!):active.slice(args.offset);
 const counts:Record<string,number>={};for(const e of active)counts[e.type]=(counts[e.type]??0)+1;
 const data:Record<string,JsonValue>={revision:drawing.revision,hasDrawing:true,totalElements:active.length,types:counts,
  purpose:clip(drawing.goal,500),purposeTruncated:Array.from(drawing.goal).length>500,
  image:{included:false,requiredForFreehand:active.some(e=>e.type==='freedraw')},
  elements:[] as Record<string,JsonValue>[],truncated:false,nextOffset:null,
 };
 const elements=data.elements as Record<string,JsonValue>[],limit=args.mode==='summary'?AGENT_LIMITS.summaryBytes:AGENT_LIMITS.detailBytes;
 for(const e of selected){
  if(elements.length>=AGENT_LIMITS.maxElements)break;
  const item:Record<string,JsonValue>={id:e.id,type:e.type};
  if(e.type==='text'){item.text=clip(e.text??'',AGENT_LIMITS.maxTextChars);item.textTruncated=Array.from(e.text??'').length>AGENT_LIMITS.maxTextChars;}
  if(args.mode==='elements'){
   Object.assign(item,{x:e.x,y:e.y,width:e.width,height:e.height,angle:e.angle??0,...linearGeometry(e),editRestriction:editing?.get(e.id)??'none',allowedOperations:allowedOperations(e,editing?.get(e.id))});
   if(args.elementIds||args.scope==='focus'){
    const {strokeColor,backgroundColor,strokeWidth,fillStyle,fontSize}=e;
    const style:Record<string,JsonValue>={};
    for(const [key,value] of Object.entries({strokeColor,backgroundColor,strokeWidth,fillStyle,fontSize}))if(value!==undefined)style[key]=value;
    if(Object.keys(style).length)item.style=style;
   }
   if(e.containerId&&ids.has(e.containerId))item.containerId=e.containerId;
   const start=e.startBinding as {elementId?:string}|undefined,end=e.endBinding as {elementId?:string}|undefined;
   if(start?.elementId&&ids.has(start.elementId))item.startElementId=start.elementId;
   if(end?.elementId&&ids.has(end.elementId))item.endElementId=end.elementId;
  }
  elements.push(item);
  // Reserve space for annotation metadata, truncation and pagination fields.
  if(Buffer.byteLength(canonical(data))>limit-1024){if(elements.length>1)elements.pop();break;}
 }
 data.truncated=elements.length<selected.length;
 if(data.truncated&&!args.elementIds)data.nextOffset=args.offset+elements.length;
 return data;
}
function clip(value:string,max:number){return Array.from(value).slice(0,max).join('');}
