import glass from '../ui/Glass.module.css';
import {useCallback,useEffect,useRef,useState} from 'react';
import {z} from 'zod';
import {proposalLabel,proposalSchema,type EditProposal,type EditOperation} from '../core/edits.ts';
import type {Owner,Drawing} from '../core/contracts.ts';
import type {ExcalidrawElement} from '@excalidraw/excalidraw/element/types';
import {rpc} from './rpc.ts';
import {downloadScene} from './export.ts';

const stateSchema=z.object({available:z.boolean(),unchanged:z.boolean(),proposal:proposalSchema.nullable()}).strict();
const shapeNames={rectangle:'矩形',ellipse:'椭圆',diamond:'菱形',text:'文字',arrow:'箭头'};
const fills={solid:'实色',hachure:'斜线','cross-hatch':'交叉线',zigzag:'锯齿'};
function describeOperation(op:EditOperation){
 switch(op.op){
  case 'create':return `新增${shapeNames[op.type]}${op.text?`（${op.text}）`:''}`;
  case 'move':return `移动 ${op.elementId} 至 (${op.x}, ${op.y})`;
  case 'resize':return `调整 ${op.elementId} 尺寸为 ${op.width} × ${op.height}`;
  case 'delete':return `删除 ${op.elementId}`;
  case 'style':{
   const settings=[
    op.backgroundColor&&(op.backgroundColor==='transparent'?'透明填充':`填充 ${op.backgroundColor}`),
    op.fillStyle&&fills[op.fillStyle],
    op.strokeColor&&`描边或文字颜色 ${op.strokeColor}`,
    op.strokeWidth!==undefined&&`描边宽度 ${op.strokeWidth}`,
    op.fontSize!==undefined&&`字号 ${op.fontSize}`,
   ].filter(Boolean);
   return `调整 ${op.elementId} 的样式（${settings.join('、')}）`;
  }
 }
}
export function useEditProposal(owner:Owner){
 const [proposal,setProposal]=useState<EditProposal|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[available,setAvailable]=useState(false);
 const abort=useRef(new AbortController()),mounted=useRef(true),epoch=useRef(0),flight=useRef<Promise<void>|null>(null),again=useRef(false);
 const known=useRef<EditProposal|null>(null);
 const refresh=useCallback(()=>{
  if(flight.current){again.current=true;return flight.current;}
  const task=(async()=>{do{again.current=false;const token=epoch.current;let next:z.infer<typeof stateSchema>;
   try{next=stateSchema.parse(await rpc('proposal/get',owner,known.current?{knownId:known.current.id,knownStatus:known.current.status}:null,abort.current.signal));}catch(e){if(mounted.current&&token!==epoch.current){again.current=true;continue;}throw e;}
   if(!mounted.current)return;if(token!==epoch.current){again.current=true;continue;}setAvailable(next.available);if(next.available){if(!next.unchanged){known.current=next.proposal;setProposal(next.proposal);}setError('');}else if(known.current)setError('修改协作暂不可用；原草图保留，请刷新后再操作。');
  }while(again.current&&mounted.current);})().catch(e=>{if(mounted.current)setError(e instanceof Error?e.message:'修改提议读取失败');}).finally(()=>{flight.current=null;});flight.current=task;return task;
 },[owner]);
 useEffect(()=>{mounted.current=true;void refresh();return()=>{mounted.current=false;abort.current.abort();};},[refresh]);
 const dismiss=async()=>{if(!proposal||busy)return;epoch.current++;setBusy(true);try{const next=proposalSchema.parse(await rpc('proposal/dismiss',owner,{proposalId:proposal.id},abort.current.signal));if(mounted.current){epoch.current++;known.current=next;setProposal(next);setError('');}}catch(e){if(mounted.current)setError(e instanceof Error?e.message:'忽略失败');}finally{if(mounted.current)setBusy(false);}};
 return {proposal,error,busy,available,refresh,dismiss,invalidate:()=>{epoch.current++;}};
}
export interface EditPreview {scene:Drawing['scene'];elements:readonly ExcalidrawElement[];images:{before:Blob;after:Blob}}
export function EditPanel({state,disabled,uncertain,onPreview,onApply,onReload,currentRevision,dirty}:{currentRevision:string|null;dirty:boolean;state:ReturnType<typeof useEditProposal>;disabled:boolean;uncertain:boolean;onPreview:(p:EditProposal)=>Promise<EditPreview>;onApply:(p:EditProposal,preview:EditPreview)=>Promise<void>;onReload:()=>void}){
 const {proposal,error,busy,available,refresh,dismiss}=state;
 const [disclosure,setDisclosure]=useState<{id:string;open:boolean}|null>(null);
 const [prepared,setPrepared]=useState<{id:string;preview:EditPreview}|null>(null);
 const preview=prepared&&prepared.id===proposal?.id?prepared.preview:null;
 const open=disclosure&&disclosure.id===proposal?.id?disclosure.open:proposal?.status==='pending'||!!preview;
 const [imageUrls,setImageUrls]=useState<{preview:EditPreview;before:string;after:string}|null>(null);
 const images=imageUrls?.preview===preview?imageUrls:null;
 const [working,setWorking]=useState(false),[message,setMessage]=useState('');
 const alive=useRef(true),selected=useRef(proposal?.id);selected.current=proposal?.id;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{setMessage('');},[currentRevision,dirty]);
 useEffect(()=>{setPrepared(null);setMessage('');},[proposal?.id]);
 useEffect(()=>{if(!preview){setImageUrls(null);return;}const before=URL.createObjectURL(preview.images.before),after=URL.createObjectURL(preview.images.after);setImageUrls({preview,before,after});return()=>{URL.revokeObjectURL(before);URL.revokeObjectURL(after);};},[preview]);
 if(!proposal&&!error)return null;
 const run=async(task:()=>Promise<void>)=>{setWorking(true);setMessage('');try{await task();}catch(e){if(alive.current)setMessage(e instanceof Error?e.message:'修改提议操作失败');}finally{if(alive.current)setWorking(false);}};
 const stale=proposal?.status==='pending'&&(dirty||proposal.baseRevision!==currentRevision);
 const blocked=disabled||working||busy;
 return <section className="editPanel" aria-label="Agent 修改提议">
  <div className="editTitle"><button className={glass.lens} aria-expanded={open} disabled={!proposal} onClick={()=>{if(proposal)setDisclosure({id:proposal.id,open:!open});}}><span>修改提议 {open?'⌃':'⌄'}</span></button><span>{proposal?.summary}</span><small>{proposal?proposalLabel(proposal,currentRevision,dirty,!!preview):''}</small><button disabled={blocked} onClick={()=>void refresh()}>刷新提议</button></div>
  {proposal?.status==='pending'&&proposal.supersedesProposalId&&<p className="editReplacement" role="status">已取代上一份待确认提议</p>}
  {open&&proposal&&<div className="editBody">
   <div className="editContent">
   <div className={`editPlan ${glass.tile}`}>
   <p>{proposal.status==='applied'?'这是曾应用的修改记录，可能已被撤销或继续编辑；请以当前画板为准。':proposal.status==='dismissed'?'这条提议已忽略，没有应用到画板。':stale?'草图或用途已变化，请让 Agent 重新读取后提议。旧提议不能覆盖当前画板。':'仅在点击确认后修改画板。可用原生撤销或修改前备份恢复。'}</p>
   <ol>{proposal.operations.map((op,i)=><li key={i}>{describeOperation(op)}</li>)}</ol>
   </div>
   {images&&<><p className="editLegend">同一视角对照 · 绿色新增 · 红色删除 · 蓝色移动、尺寸或样式 · 序号对应上方操作</p><div className="editComparison">
    <figure><figcaption>修改前 · 虚线定位</figcaption><img src={images.before} alt="修改前草图，虚线标出受影响元素"/></figure>
    <figure><figcaption>{proposal.status==='applied'&&!uncertain?'曾应用的提议效果（历史）':'修改后 · 尚未应用'}</figcaption><img src={images.after} alt="修改后草图，实线标出新增和变化元素"/></figure>
   </div></>}
   </div>
   <div className="commentTools">
    {proposal.status==='pending'&&!uncertain&&<button className={glass.lens} disabled={blocked||stale||!available} onClick={()=>void run(async()=>{const value=await onPreview(proposal);if(alive.current&&selected.current===proposal.id)setPrepared({id:proposal.id,preview:value});})}>预览修改</button>}
    {preview&&(proposal.status==='pending'||uncertain)&&<button className={`primary ${glass.lens} ${glass.tinted}`} disabled={blocked||!available||!!stale&&!uncertain} onClick={()=>void run(async()=>{await onApply(proposal,preview);if(alive.current){setMessage('修改已保存，可使用 Excalidraw 撤销。');void refresh();}})}><span>{uncertain?'重试确认修改':'确认应用修改'}</span></button>}
    {proposal.status==='pending'&&!uncertain&&<button disabled={blocked} onClick={()=>void dismiss()}>忽略提议</button>}
    <button onClick={()=>downloadScene(proposal.before)}>下载修改前草稿</button>
   </div>
  </div>}
  {(message||error)&&<div role="alert">{message||error}</div>}
  {uncertain&&<div role="alert">修改结果尚未确认。请重试同一修改，或保留本地备份后载入服务器版本。<button disabled={blocked} onClick={onReload}>载入服务器版本</button></div>}
 </section>;
}
