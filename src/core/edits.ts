import {z} from 'zod';
import {canonical,ownerSchema,sceneSchema,drawingSchema,SketchError,type Drawing} from './contracts.ts';
import {SCENE_LIMITS} from './limits.ts';

export const EDIT_LIMITS=Object.freeze({operations:20,bytes:16*1024,coordinate:100000,text:500,records:500,storageBytes:128*1024*1024});
const coordinate=z.number().min(-EDIT_LIMITS.coordinate).max(EDIT_LIMITS.coordinate);
const size=z.number().positive().max(EDIT_LIMITS.coordinate);
const span=z.number().min(0).max(EDIT_LIMITS.coordinate);
const arrowPoints=z.tuple([z.tuple([coordinate,coordinate]),z.tuple([coordinate,coordinate])]);
const id=z.string().min(1).max(256);
const label=(max:number)=>z.string().refine(v=>!!v.trim()&&!v.includes('\0')&&Array.from(v).length<=max);
const hexColor=z.string().regex(/^#[0-9a-fA-F]{6}$/);
const styleOperation=z.object({
 op:z.literal('style'),elementId:id,
 backgroundColor:z.union([hexColor,z.literal('transparent')]).optional(),
 fillStyle:z.enum(['solid','hachure','cross-hatch','zigzag']).optional(),
 strokeColor:hexColor.optional(),strokeWidth:z.number().min(1).max(16).optional(),
 fontSize:z.number().min(8).max(128).optional(),
}).strict().refine(({op:_op,elementId:_id,...style})=>Object.values(style).some(v=>v!==undefined),'请提供至少一个样式字段');
export const editOperationSchema=z.discriminatedUnion('op',[
 z.object({op:z.literal('create'),type:z.enum(['rectangle','ellipse','diamond','text','arrow']),x:coordinate,y:coordinate,width:span,height:span,text:label(EDIT_LIMITS.text).optional(),points:arrowPoints.optional()}).strict().superRefine((v,ctx)=>{
  if((v.type==='text')!==!!v.text)ctx.addIssue({code:'custom',message:'只有 text 图形必须提供 text；文字尺寸由 Excalidraw 计算'});
  if(v.type!=='arrow'){
   if(v.points||v.width===0||v.height===0)ctx.addIssue({code:'custom',message:'仅箭头接受 points 或单个零跨度；其他图形尺寸必须为正'});
  }else{
   const [start,end]=v.points??[[0,0],[v.width,v.height]];
   if(start[0]!==0||start[1]!==0||Math.abs(end[0])!==v.width||Math.abs(end[1])!==v.height||v.width+v.height===0||Math.abs(v.x+end[0])>EDIT_LIMITS.coordinate||Math.abs(v.y+end[1])>EDIT_LIMITS.coordinate)ctx.addIssue({code:'custom',message:'箭头 points 为 [[0,0],[dx,dy]]，绝对跨度须与 width/height 一致，不能为零长度或越界'});
  }
 }),
 z.object({op:z.literal('move'),elementId:id,x:coordinate,y:coordinate}).strict(),
 z.object({op:z.literal('resize'),elementId:id,width:size,height:size}).strict(),
 z.object({op:z.literal('delete'),elementId:id}).strict(),
 styleOperation,
]);
export const proposeEditSchema=z.object({revision:z.uuid(),expectedProposalId:z.uuid().nullable(),moveBase:z.enum(['saved','pending']).optional(),summary:label(240),operations:z.array(editOperationSchema).min(1).max(EDIT_LIMITS.operations)}).strict().refine(v=>new TextEncoder().encode(JSON.stringify(v)).length<=EDIT_LIMITS.bytes,'修改提议超过大小上限');
export type EditOperation=z.infer<typeof editOperationSchema>;
export function styleChanges({backgroundColor,fillStyle,strokeColor,strokeWidth,fontSize}:Extract<EditOperation,{op:'style'}>){
 return {
  ...(backgroundColor!==undefined&&{backgroundColor}),...(fillStyle!==undefined&&{fillStyle}),
  ...(strokeColor!==undefined&&{strokeColor}),...(strokeWidth!==undefined&&{strokeWidth}),
  ...(fontSize!==undefined&&{fontSize}),
 };
}
export const proposalSchema=z.object({id:z.uuid(),owner:ownerSchema,baseRevision:z.uuid(),before:sceneSchema,goal:drawingSchema.shape.goal,summary:label(240),operations:proposeEditSchema.shape.operations,
 createdAt:z.iso.datetime(),supersedesProposalId:z.uuid().optional(),status:z.enum(['pending','applied','dismissed']),resultRevision:z.uuid().optional(),applicationDigest:z.string().regex(/^[a-f0-9]{64}$/).optional(),toolCallKey:z.string().regex(/^[a-f0-9]{64}$/),toolInputDigest:z.string().regex(/^[a-f0-9]{64}$/),
}).strict().superRefine((v,ctx)=>{if(v.status==='applied'&&(!v.resultRevision||!v.applicationDigest))ctx.addIssue({code:'custom',message:'应用记录缺少保存确认'});});
export type EditProposal=z.infer<typeof proposalSchema>;
/** Applied is a receipt, not a claim about the current canvas after undo/edit. */
export function proposalLabel(proposal:EditProposal,currentRevision:string|null,dirty:boolean,previewed:boolean){
 if(proposal.status==='dismissed')return '已忽略';
 if(proposal.status==='applied')return dirty||proposal.resultRevision!==currentRevision?'曾应用 · 画板已变化':'已应用（历史记录）';
 return dirty||proposal.baseRevision!==currentRevision?'需重新提议':previewed?'已预览 · 待确认':'待预览';
}
export const proposalActionSchema=z.object({proposalId:z.uuid()}).strict();
export const proposalReadSchema=z.object({knownId:z.uuid(),knownStatus:z.enum(['pending','applied','dismissed'])}).strict();
export const applyEditSchema=z.object({proposalId:z.uuid(),scene:sceneSchema}).strict();
export function createdElementId(proposalId:string,index:number){return `sketch-edit-${proposalId}-${index}`;}
export type EditRestriction='locked'|'grouped'|'bound';
/** A small shared admission summary; no binding geometry is recomputed. */
export function editRestrictions(scene:Drawing['scene']){
 const active=scene.elements.filter(e=>!e.isDeleted),incoming=new Set<string>(),result=new Map<string,EditRestriction>();
 for(const e of active){if(e.containerId)incoming.add(e.containerId);for(const binding of [e.startBinding,e.endBinding]){const id=(binding as {elementId?:string}|null)?.elementId;if(id)incoming.add(id);}}
 for(const e of active){const reason=e.locked?'locked':e.groupIds?.length?'grouped':e.containerId||e.boundElements?.length||e.startBinding||e.endBinding||incoming.has(e.id)?'bound':null;if(reason)result.set(e.id,reason);}
 return result;
}

const shapeTypes=new Set(['rectangle','ellipse','diamond']);
const styledStrokeTypes=new Set([...shapeTypes,'line','arrow','freedraw','text']);
type SceneElement=Drawing['scene']['elements'][number];
function canSetFontSize(e:SceneElement){
 return e.type==='text'&&e.autoResize===true&&e.fontSize!==undefined&&e.lineHeight!==undefined&&!!e.text;
}

export function allowedOperations(element:SceneElement,restriction?:EditRestriction):Exclude<EditOperation['op'],'create'>[]{
 if(restriction||element.isDeleted)return [];
 const operations:Exclude<EditOperation['op'],'create'>[]=['move'];
 if(shapeTypes.has(element.type))operations.push('resize');
 if(styledStrokeTypes.has(element.type))operations.push('style');
 operations.push('delete');
 return operations;
}

export function pendingMoves(proposal:EditProposal|null|undefined){
 const positions=new Map<string,{x:number;y:number}>();
 if(proposal?.status==='pending')for(const op of proposal.operations)if(op.op==='move')positions.set(op.elementId,{x:op.x,y:op.y});
 return positions;
}

/** Admission only; geometry/rendering is delegated to public Excalidraw APIs. */
export function validateOperations(scene:Drawing['scene'],operations:EditOperation[]){
 const live=new Map(scene.elements.filter(e=>!e.isDeleted).map(e=>[e.id,e]));
 const restrictions=editRestrictions(scene);
 let additions=0;
 for(const op of operations){
  if(op.op==='create'){
   if(op.type==='text'&&/[\r\t]/.test(op.text??''))throw new SketchError('UNSUPPORTED_EDIT','新增文字请使用普通换行和空格，当前不接受回车或制表符',422);
   // 0.18.1 insets each nonzero axis by 0.5 at both ends; <=1 collapses/reverses it.
   // Keep stored proposal schema compatible, but refuse these before admission/apply.
   if(op.type==='arrow'&&[op.width,op.height].some(n=>n>0&&n<=1))throw new SketchError('UNSUPPORTED_EDIT','箭头每个非零跨度必须大于 1 个场景单位；水平或竖直的另一跨度可为 0',422);
   additions++;continue;
  }
  const e=live.get(op.elementId);
  if(!e)throw new SketchError('ELEMENT_NOT_FOUND','目标不存在或已删除，请重新读取草图',409);
  if(restrictions.has(e.id))throw new SketchError('UNSUPPORTED_EDIT','首版不修改锁定、绑定或分组元素，请手动调整',409);
  if(!allowedOperations(e).includes(op.op))throw new SketchError('UNSUPPORTED_EDIT',op.op==='resize'?'首版仅调整独立矩形、椭圆和菱形尺寸，请手动调整其他图形':'此元素的样式请在画板手动调整',409);
  if(op.op==='style'){
   if((op.backgroundColor!==undefined||op.fillStyle!==undefined)&&!shapeTypes.has(e.type))throw new SketchError('UNSUPPORTED_EDIT','填充只支持独立的矩形、椭圆或菱形',422);
   if(op.strokeWidth!==undefined&&e.type==='text')throw new SketchError('UNSUPPORTED_EDIT','文字可改颜色和字号，不能改描边宽度',422);
   if(op.fontSize!==undefined&&!canSetFontSize(e))throw new SketchError('UNSUPPORTED_EDIT','字号只支持自动调整尺寸的独立文字，请在画板手动调整其他文字',422);
  }
  if(op.op==='delete')live.delete(e.id);
 }
 if(live.size+additions>SCENE_LIMITS.maxSceneElements)throw new SketchError('EDIT_LIMIT','修改后图形数量超过场景上限，请减少新增图形',413);
}

/** A browser-produced scene may only contain the stored, explicitly proposed delta. */
export function validateEditScene(proposal:EditProposal,scene:Drawing['scene']){
 validateOperations(proposal.before,proposal.operations);
 const expected=new Map(proposal.before.elements.filter(e=>!e.isDeleted).map(e=>[e.id,structuredClone(e)]));
 const originalElements=new Map(proposal.before.elements.map(e=>[e.id,e]));
 const creates=new Map<string,Extract<EditOperation,{op:'create'}>>();
 proposal.operations.forEach((op,index)=>{
  if(op.op==='create'){creates.set(createdElementId(proposal.id,index),op);return;}
  if(op.op==='delete'){expected.delete(op.elementId);return;}
  const element=expected.get(op.elementId)!;
  if(op.op==='style')Object.assign(element,styleChanges(op));
  else Object.assign(element,op.op==='move'?{x:op.x,y:op.y}:{width:op.width,height:op.height});
 });
 const ids=[...expected.keys(),...creates.keys()];
 if(canonical(scene.appState)!==canonical(proposal.before.appState)||canonical(scene.elements.map(e=>e.id))!==canonical(ids))throw new SketchError('INVALID_EDIT','修改结果包含未提议的场景变化');
 const volatile=new Set(['version','versionNonce','updated','index']);
 const stable=(e:unknown)=>Object.fromEntries(Object.entries(e as Record<string,unknown>).filter(([key])=>!volatile.has(key)));
 for(const e of scene.elements){
  const original=expected.get(e.id),op=creates.get(e.id);
  if(original){
   const before=originalElements.get(e.id)!;
   if(original.fontSize!==before.fontSize&&before.fontSize&&original.fontSize&&before.lineHeight&&before.text){
    // Browser-native font measurement can round glyph widths differently.
    const estimatedWidth=before.width*original.fontSize/before.fontSize;
    const height=before.text.split('\n').length*original.fontSize*before.lineHeight;
    if(Math.abs(e.width-estimatedWidth)>Math.max(4,estimatedWidth*0.15)||Math.abs(e.height-height)>0.01)
     throw new SketchError('INVALID_EDIT','字号调整产生的文字尺寸与提议不一致');
    Object.assign(original,{width:e.width,height:e.height});
   }
   if(canonical(stable(original))!==canonical(stable(e)))throw new SketchError('INVALID_EDIT','修改结果包含未提议的元素变化');
   continue;
  }
  if(!op||e.isDeleted||e.type!==op.type||e.x!==op.x||e.y!==op.y||e.link||e.locked||e.containerId||e.startBinding||e.endBinding||e.boundElements?.length||e.groupIds?.length||e.customData||e.frameId||e.roundness)throw new SketchError('INVALID_EDIT','新增图形不符合受限提议');
  const style={angle:0,strokeColor:'#1e1e1e',backgroundColor:'transparent',fillStyle:'solid',strokeWidth:1,strokeStyle:'solid',roughness:1,opacity:100};
  if(Object.entries(style).some(([k,v])=>e[k]!==undefined&&e[k]!==v))throw new SketchError('INVALID_EDIT','新增图形包含未提议的样式');
  if(op.type==='text'){if(e.text!==op.text||e.originalText!==op.text||e.fontFamily!==1||e.fontSize!==20||Object.entries({textAlign:'left',verticalAlign:'top',autoResize:true,lineHeight:1.25}).some(([k,v])=>e[k]!==undefined&&e[k]!==v))throw new SketchError('INVALID_EDIT','新增文字不符合提议');}
  else if(e.width!==op.width||e.height!==op.height)throw new SketchError('INVALID_EDIT','新增尺寸不符合提议');
  // The public 0.18.1 converter can inset arrow endpoints by half a pixel.
  // Validate its bounded result rather than overriding native geometry.
  // Exact zero axes and signed deltas are measured on 0.18.1; re-test on upgrade.
  if(op.type==='arrow'){
   const points=e.points;
   const expected=op.points??[[0,0],[op.width,op.height]];
   if(!points||points.length!==2||points.some((p,i)=>p.some((n,j)=>Math.abs(n-expected[i]![j]!)>1))||[0,1].some(j=>Math.sign(points[1]![j]!-points[0]![j]!)!==Math.sign(expected[1]![j]!)||expected[1]![j]===0&&(points[0]![j]!==0||points[1]![j]!==0))||e.endArrowhead!=='arrow'||e.startArrowhead!==null||e.elbowed)throw new SketchError('INVALID_EDIT','新增箭头不符合提议');
  }
  const allowed=new Set(['id','type','x','y','width','height','angle','strokeColor','backgroundColor','fillStyle','strokeWidth','strokeStyle','roughness','opacity','groupIds','frameId','roundness','seed','version','versionNonce','isDeleted','boundElements','updated','link','locked','index',...(op.type==='text'?['text','originalText','containerId','fontSize','fontFamily','textAlign','verticalAlign','autoResize','lineHeight']:op.type==='arrow'?['points','lastCommittedPoint','startBinding','endBinding','startArrowhead','endArrowhead','elbowed','fixedSegments','startIsSpecial','endIsSpecial']:[])]);
  if(Object.keys(e).some(k=>!allowed.has(k)))throw new SketchError('INVALID_EDIT','新增图形包含未提议的字段');
 }
}
