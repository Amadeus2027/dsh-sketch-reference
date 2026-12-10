import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Excalidraw,MainMenu,CaptureUpdateAction} from '@excalidraw/excalidraw';
import type {ExcalidrawImperativeAPI,AppState} from '@excalidraw/excalidraw/types';
import type {ExcalidrawElement} from '@excalidraw/excalidraw/element/types';
import {loadSchema,drawingSchema,batchSchema,analysisModeSchema,canonical,contentDigest,digest,type Owner,type Drawing,type Batch,type RouteOption,type CommentStatus,type CommentUpdate,type AnalysisMode} from '../core/contracts.ts';
import {withComments,anchorTarget,adviceIsStale} from '../core/comments.ts';
import {CommentList,CommentOverlay,type CommentActions} from './comments.tsx';
import {normalize} from './scene.ts';
import {useAgentComments} from './agent-comments.ts';
import {useEditProposal,EditPanel,type EditPreview} from './edit-proposals.tsx';
import {buildEditElements} from './edit-scene.ts';
import {editComparison} from './edit-preview.ts';
import {validateEditScene,type EditProposal} from '../core/edits.ts';
import {focusResultSchema} from '../core/agent.ts';
import {useVisualReference} from './visual-reference.ts';
import {rpc} from './rpc.ts';
import {Autosave} from './autosave.ts';
import {SceneUpdates} from './scene-updates.ts';
import {captureView,readView,writeView} from './view-state.ts';
import {useAppearance} from './appearance.ts';
import {RPC_LIMITS} from '../core/limits.ts';
import {writePending,clearPending,consumePending,recoverPending} from './pending.ts';
import {pngExport,download,downloadScene,base64} from './export.ts';
import {createSceneExport} from './scene-export.ts';
import {startBridge,stageImage,insertAdvice,insertComment,openWebReview,closeBoard} from './bridge.ts';
import type {CommentRequest} from '../core/comment-context.ts';
import {GraphWorkspace} from './graph-workspace.tsx';
import glass from '../ui/Glass.module.css';
import {notifyGlassViewportMove} from '../ui/glass-viewport.ts';
import {GlassConfirmation,type Confirmation} from './GlassConfirmation.tsx';
import {GraphEditorTools,type GraphEditorProps} from './graph-tools.tsx';
const labels={clean:'已保存',dirty:'未保存',saving:'正在保存',error:'保存失败',conflict:'版本冲突'};
export function SketchApp({sessionId}:{sessionId:string}) {
 const [loaded,setLoaded]=useState<ReturnType<typeof loadSchema.parse>|null>(null),[error,setError]=useState('');
 const [reload,setReload]=useState(0),requestedClose=useRef<(()=>void)|null>(null);
 const registerClose=useCallback((handler:(()=>void)|null)=>{requestedClose.current=handler;},[]);
 useEffect(()=>startBridge(()=>{if(requestedClose.current)requestedClose.current();else void closeBoard();}),[sessionId]);
 useEffect(()=>{
  const abort=new AbortController();setLoaded(null);setError('');
  void rpc('drawing/get',null,{sessionId},abort.signal).then(v=>{if(!abort.signal.aborted)setLoaded(loadSchema.parse(v));}).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
  return()=>abort.abort();
 },[sessionId,reload]);
 if(!loaded)return <main className="loading"><h1>手绘参考板</h1><p role="status">{error||'正在载入会话草图…'}</p>{error&&<button onClick={()=>setReload(v=>v+1)}>重试</button>}<button onClick={()=>void closeBoard()}>返回聊天</button></main>;
 return <GraphWorkspace key={reload} loaded={loaded} registerClose={registerClose} renderBoard={(data,graph,onReload)=><Board owner={data.owner} initial={data.drawing} latestAdvice={data.latestAdvice} routes={data.routes} registerClose={registerClose} onReload={onReload} graph={graph}/>}/>;
}
function Board({owner,initial,latestAdvice,routes,onReload,registerClose,graph}:{owner:Owner;initial:Drawing|null;latestAdvice:Batch|null;routes:RouteOption[];onReload:()=>void;registerClose:(handler:(()=>void)|null)=>void;graph:GraphEditorProps}) {
 const appearance=useAppearance();
 const [initialView]=useState(()=>readView(owner)),lastView=useRef(initialView);
 const [exportScene]=useState(()=>createSceneExport(pngExport));
 const [adviceOpen,setAdviceOpen]=useState(false),[exporting,setExporting]=useState(false);
 const [messageInfo,setMessageInfo]=useState(false),[syncingComments,setSyncingComments]=useState(false),syncing=useRef(false);
 const closeAction=useRef<()=>void>(()=>{});
 useEffect(()=>{registerClose(()=>closeAction.current());return()=>registerClose(null);},[registerClose]);
 const [recovery]=useState(()=>recoverPending(owner));
 const [confirmation,setConfirmation]=useState<Confirmation|null>(null);
 // A found backup is not consumed until selected and successfully persisted.
 const recoveredPending=useRef<typeof recovery.pending>(null);
 const wroteLocalDraft=useRef(false);
 const [pending,setPending]=useState(recovery.pending),[backupUnavailable,setBackupUnavailable]=useState(!recovery.available);
 const [,render]=useState(0),[goal,setGoal]=useState(initial?.goal??''),[message,setMessage]=useState(''),[batch,setBatch]=useState(latestAdvice),[stale,setStale]=useState(()=>adviceIsStale(latestAdvice,initial?.contentDigest,initial?.goal??'')),[busy,setBusy]=useState(false),[preparing,setPreparing]=useState(false);
 const analysisComments=useMemo(()=>batch?withComments(batch):null,[batch]);
 const [source,setSource]=useState<'analysis'|'agent'>('analysis');
 const [editor,setEditor]=useState<ExcalidrawImperativeAPI|null>(null),[selected,setSelected]=useState<string|null>(null),[showComments,setShowComments]=useState(true),[showIgnored,setShowIgnored]=useState(false);
 const [hovered,setHovered]=useState<string|null>(null);
 const discussionPending=useRef(false),[discussing,setDiscussing]=useState(false);
 const [commentSaving,setCommentSaving]=useState(false),[commentError,setCommentError]=useState<{message:string;conflict:boolean}|null>(null);
 const pendingComment=useRef<CommentUpdate|null>(null);
 const [missing,setMissing]=useState(()=>new Set(analysisComments?.comments.filter(c=>!anchorTarget(analysisComments.advice.suggestions[c.suggestionIndex]?.anchor,initial?.scene.elements??[])&&analysisComments.advice.suggestions[c.suggestionIndex]?.anchor).map(c=>c.id)));
 const reportMissing=useCallback((ids:Set<string>)=>setMissing(previous=>previous.size===ids.size&&[...ids].every(id=>previous.has(id))?previous:ids),[]);
 const [routeIndex,setRouteIndex]=useState(0),[copy,setCopy]=useState('');
 const [inputMode,setInputMode]=useState<AnalysisMode>('hybrid');
 const api=useRef<ExcalidrawImperativeAPI|null>(null),mounted=useRef(true),active=useRef<AbortController|null>(null),goalRef=useRef(goal);
 const ready=useCallback((instance:ExcalidrawImperativeAPI)=>{api.current=instance;setEditor(instance);},[]);
 const canvas=useRef<HTMLDivElement>(null),layoutBox=useRef('');
 const refreshLayout=useCallback(()=>{if(!api.current||!canvas.current)return;const rect=canvas.current.getBoundingClientRect(),key=[rect.left,rect.top,rect.width,rect.height].join(':');if(key!==layoutBox.current){layoutBox.current=key;api.current.refresh();}},[]);
 useLayoutEffect(refreshLayout);
 useEffect(()=>{if(!canvas.current)return;const observer=new ResizeObserver(refreshLayout);observer.observe(canvas.current);return()=>observer.disconnect();},[refreshLayout,editor]);
 const digestGeneration=useRef(0);
 const lifecycle=useRef(new AbortController());goalRef.current=goal;
 const [queue]=useState(()=>new Autosave(owner,initial,async input=>{
  const selected=recoveredPending.current;
  const saved=drawingSchema.parse(await rpc('drawing/save',owner,input,lifecycle.current.signal,true));
  // This also runs if navigation finishes the save after React has unmounted.
  if(selected&&selected===recoveredPending.current){try{consumePending(owner,selected);recoveredPending.current=null;}catch{if(mounted.current)setBackupUnavailable(true);}}
  return saved;
 },()=>{
  if(mounted.current)render(v=>v+1);
 },(draft,revision)=>{try{writePending(owner,draft,revision);wroteLocalDraft.current=true;}catch{if(mounted.current)setBackupUnavailable(true);}}));
 const visual=useVisualReference(owner);
 // Warm only a settled saved version. No model call or native-chat attachment;
 // repeated versions reuse the existing export and immutable image record.
 const focusKey=JSON.stringify(visual.state?.selection??null);
 useEffect(()=>{
  const revision=queue.revision;if(!revision||queue.state!=='clean'||!visual.state?.available||pending)return;
  const timer=setTimeout(()=>void visual.prepareCurrent(revision,queue.current().scene,exportScene,()=>mounted.current&&queue.revision===revision&&queue.state==='clean').catch(()=>{}),500);
  return()=>clearTimeout(timer);
 },[queue.revision,queue.state,visual.state?.available,focusKey,pending,queue,exportScene,visual.prepareCurrent]);
 const prepareChatReference=async()=>{const revision=queue.revision;if(revision)await visual.prepareCurrent(revision,queue.current().scene,exportScene,()=>mounted.current&&queue.revision===revision&&queue.state==='clean').catch(()=>{});};
 const edits=useEditProposal(owner),[editUncertain,setEditUncertain]=useState(false);
 const agent=useAgentComments(owner,()=>api.current?normalize(api.current.getSceneElements(),api.current.getAppState() as unknown as Record<string,unknown>,queue.current().scene):queue.current().scene,()=>goalRef.current,()=>void edits.refresh());
 const comments=source==='agent'?agent.batch:analysisComments,displayBatch=source==='agent'?agent.batch:batch,displayStale=source==='agent'?agent.stale:stale;
 const savingComments=source==='agent'?agent.saving||!!agent.pending:commentSaving||!!pendingComment.current;
 useEffect(()=>{setSource(agent.batch?'agent':'analysis');setSelected(null);setCopy('');},[agent.batch?.id]);
 const applyScene=useRef<(elements:readonly {id:string}[],state:Record<string,unknown>)=>void>(()=>{}),sceneError=useRef<string|null>(null);
 const [updates]=useState(()=>new SceneUpdates((elements,state)=>applyScene.current(elements,state)));
 useEffect(()=>{
  mounted.current=true;
  let closing=false;
  const shutdown=()=>{
   if(closing)return;closing=true;writeView(owner,lastView.current);mounted.current=false;updates.dispose();active.current?.abort();
   const deadline=setTimeout(()=>lifecycle.current.abort(),RPC_LIMITS.ordinaryTimeoutMs);
   void queue.shutdown().catch(()=>{}).finally(()=>{clearTimeout(deadline);lifecycle.current.abort();});
   document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',shutdown);
  };
  const hide=()=>{if(document.visibilityState==='hidden'){writeView(owner,lastView.current);updates.flush();void queue.settle().catch(()=>{});}};
  document.addEventListener('visibilitychange',hide);window.addEventListener('pagehide',shutdown);
  return shutdown;
 },[queue,updates,owner]);
 useEffect(()=>{
  try {
   if(!pending){
    if(queue.state==='clean'&&wroteLocalDraft.current){clearPending(owner);wroteLocalDraft.current=false;}
    return;
   }
   const current=canonical(queue.current());
   if(canonical({scene:pending.draft.scene,goal:pending.draft.goal})!==current)return;
   const initialDraft={scene:initial?.scene??{elements:[],appState:{viewBackgroundColor:'#ffffff'},files:{}},goal:initial?.goal??''};
   if(current===canonical(initialDraft)){
    try{consumePending(owner,pending);recoveredPending.current=null;}finally{setPending(null);}
   }
  }catch{setBackupUnavailable(true);}
 },[queue.state,owner,initial,pending]);
 const updateStale=(scene:Drawing['scene'],currentGoal:string)=>{
  if((!batch&&!agent.batch)||!mounted.current)return;
  setStale(!!batch);agent.setStale(!!agent.batch);const generation=++digestGeneration.current;
  void contentDigest(scene).then(value=>{if(mounted.current&&generation===digestGeneration.current&&currentGoal===goalRef.current){setStale(adviceIsStale(batch,value,currentGoal));agent.setStale(adviceIsStale(agent.batch,value,currentGoal));}});
 };
 applyScene.current=(elements,state)=>{
  try{const scene=normalize(elements,state,queue.current().scene);sceneError.current=null;if(queue.update({scene,goal:goalRef.current}))updateStale(scene,goalRef.current);}
  catch(error){sceneError.current=error instanceof Error?error.message:'草图超出限制';if(mounted.current){setMessageInfo(false);setMessage(sceneError.current);}}
 };
 const updated=(elements:readonly ExcalidrawElement[],appState:AppState)=>{
  const previous=lastView.current;
  if(!previous||previous.zoom.value!==appState.zoom.value||previous.scrollX!==appState.scrollX||previous.scrollY!==appState.scrollY){
   lastView.current=captureView(appState);
   if(previous)notifyGlassViewportMove();
  }
  if(!pending)updates.accept(elements,appState as unknown as Record<string,unknown>);
 };
 const capture=()=>{
  if(pending)return queue.current().scene;
  if(!api.current)throw new Error('画板尚未就绪');updates.accept(api.current.getSceneElements(),api.current.getAppState() as unknown as Record<string,unknown>);updates.flush();
  if(sceneError.current)throw new Error(sceneError.current);return queue.current().scene;
 };
 const settle=async()=>{if(api.current)capture();return queue.settle();};
 const prepareEdit=async(proposal:EditProposal):Promise<EditPreview>=>{
  if(!api.current||pending||busy||preparing)throw new Error('请先结束当前操作');
  setPreparing(true);
  try{await settle();if(!mounted.current)throw new Error('画板已关闭');
   if(queue.revision!==proposal.baseRevision||canonical(queue.current().scene)!==canonical(proposal.before)||goalRef.current!==proposal.goal)throw new Error('草图已变化，请让 Agent 重新读取并提议');
   await document.fonts.ready;
   const elements=buildEditElements(api.current.getSceneElementsIncludingDeleted(),proposal),scene=normalize(elements,api.current.getAppState() as unknown as Record<string,unknown>,queue.current().scene);
   validateEditScene(proposal,scene);return {elements,scene,images:await editComparison(proposal,scene)};
  }finally{if(mounted.current)setPreparing(false);}
 };
 const applyEdit=async(proposal:EditProposal,preview:EditPreview)=>{
  if(!api.current||pending||busy||preparing)throw new Error('请先结束当前操作');
  setPreparing(true);
  try{await settle();if(!mounted.current)throw new Error('画板已关闭');
   if(queue.revision!==proposal.baseRevision||canonical(queue.current().scene)!==canonical(proposal.before)||goalRef.current!==proposal.goal)throw new Error('草图已变化，请重新提议，未覆盖本地内容');
   let saved:Drawing;
   edits.invalidate();
   try{saved=drawingSchema.parse(await rpc('proposal/apply',owner,{proposalId:proposal.id,scene:preview.scene},lifecycle.current.signal,true));}
   catch(e){
    if(mounted.current){
     const code=(e as {code?:string})?.code;
     if(code==='PROPOSAL_CHANGED'||code==='REVISION_CONFLICT')void edits.refresh();
     else setEditUncertain(true);
    }
    throw e;
   }
   if(!mounted.current)return;
   edits.invalidate();
   queue.acceptExternal(saved,proposal.baseRevision);
   api.current.updateScene({elements:preview.elements,appState:{selectedElementIds:{}},captureUpdate:CaptureUpdateAction.IMMEDIATELY});
   setEditUncertain(false);updateStale(saved.scene,saved.goal);setMessage('本次修改曾应用并保存；可用原生撤销，当前状态以画板为准。');
  }finally{if(mounted.current)setPreparing(false);}
 };
 const focusSelection=(clear=false)=>void run(async()=>{
  if(!api.current||preparing)throw new Error('画板尚未就绪');setPreparing(true);
  try{const ids=clear?[]:Object.entries(api.current.getAppState().selectedElementIds).filter(([,chosen])=>chosen).map(([id])=>id);
   if(!clear&&!ids.length)throw new Error('请先使用画板原生选择或框选工具选中图形');
   await settle();if(!mounted.current)return;if(!queue.revision)throw new Error('请先绘制并保存草图');
   const result=focusResultSchema.parse(await rpc('agent/focus',owner,{revision:queue.revision,elementIds:ids},lifecycle.current.signal));
   await visual.refresh();
   if(mounted.current){setMessageInfo(true);setMessage(`${result.message}${result.count?` 共 ${result.count} 个元素。Agent 的结构和图像读取仅限此重点；需要全图时请先清除重点。`:''}`);}
  }finally{if(mounted.current)setPreparing(false);}
 });
 const prepareVisual=(scope:'all'|'focus')=>void run(async()=>{
  if(!api.current||pending||preparing)throw new Error('请先结束当前操作');setPreparing(true);
  try{await settle();if(!mounted.current)return;if(!queue.revision)throw new Error('先画一点内容并保存');
   const current=await visual.refresh(),focus=current.selection;
   if(scope==='focus'&&(!focus||focus.stale||focus.revision!==queue.revision))throw new Error('请先选中图形并设置当前选区重点');
   const scene=queue.current().scene,png=await exportScene(scene,scope==='focus'?focus!.elementIds:undefined);
   visual.accept(await rpc('visual/prepare',owner,{revision:queue.revision,scope,pngBase64:await base64(png)},lifecycle.current.signal));
   if(mounted.current)setMessage(scope==='focus'?'重点视觉参考已更新；Agent 可按需读取，尚未发送消息或调用模型。':'视觉参考已更新；关闭画板后 Agent 仍可按需读取，尚未调用模型。');
  }finally{if(mounted.current)setPreparing(false);}
 });
 const run=async(task:()=>Promise<void>)=>{setMessage('');setMessageInfo(false);try{await task();}catch(e){if(mounted.current){setMessageInfo(false);setMessage(e instanceof Error?e.message:'操作失败');}}};
 const saveComment=async(input:CommentUpdate)=>{
  setCommentSaving(true);setCommentError(null);
  try{
   const result=batchSchema.parse(await rpc('advice/update',owner,input,lifecycle.current.signal));
   if(mounted.current){setBatch(result);pendingComment.current=null;if(input.status==='ignored'){setSelected(value=>value===input.commentId?null:value);setCopy('');}}
  }catch(e){if(mounted.current)setCommentError({message:e instanceof Error?e.message:'批注保存失败',conflict:['COMMENT_CONFLICT','BATCH_CHANGED'].includes((e as {code?:string}).code??'')});}
  finally{if(mounted.current)setCommentSaving(false);}
 };
 const changeComment=(commentId:string,status:CommentStatus)=>{
  if(source==='agent'){agent.change(commentId,status);return;}
  if(!comments||pendingComment.current)return;
  const input:CommentUpdate={batchId:comments.id,expectedRevision:comments.commentRevision,mutationId:crypto.randomUUID(),commentId,status};
  pendingComment.current=input;void saveComment(input);
 };
 const refreshAnalysis=async()=>{
  if(commentSaving)return false;
  const result=await rpc('advice/get',owner,null,lifecycle.current.signal),next=result===null?null:batchSchema.parse(result);
  if(!mounted.current)return false;
  pendingComment.current=null;setCommentError(null);setBatch(next);setSelected(null);
  const currentGoal=goalRef.current,generation=++digestGeneration.current;
  setStale(!!next);
  if(next){const value=await contentDigest(capture());if(mounted.current&&generation===digestGeneration.current&&goalRef.current===currentGoal)setStale(adviceIsStale(next,value,currentGoal));}
  return true;
 };
 const refreshComments=()=>void run(async()=>{
  if(syncing.current)return;
  syncing.current=true;setSyncingComments(true);
  try{
   const confirmed=source==='agent'?await agent.refresh():await refreshAnalysis();
   if(confirmed&&mounted.current){setMessageInfo(true);setMessage('批注已同步，未调用模型。');}
  }finally{syncing.current=false;if(mounted.current)setSyncingComments(false);}
 });
 const selectComment=(id:string,locate:boolean)=>{
  setSelected(id||null);setHovered(null);if(id)setAdviceOpen(true);if(!id||!comments||!api.current)return;
  const comment=comments.comments.find(c=>c.id===id),target=anchorTarget(comment?comments.advice.suggestions[comment.suggestionIndex]?.anchor:undefined,api.current.getSceneElements());
  if(target&&locate)api.current.scrollToContent(target,{animate:false});
 };
 const discuss=(id:string,intent:CommentRequest['intent'])=>void run(async()=>{
  if(owner.nodeId)throw new Error('新增草图的批注暂不支持插入聊天，请复制建议文字；Agent 可按节点读取草图');
  if(discussionPending.current)return;
  if(!comments||preparing||busy||pending||savingComments||editUncertain)throw new Error('请先结束或确认当前操作');
  discussionPending.current=true;setDiscussing(true);setPreparing(true);
  try{await settle();if(!mounted.current||!queue.revision)throw new Error('画板已关闭或草图尚未保存');
   await prepareChatReference();
   await insertComment(owner,{source,batchId:comments.id,commentId:id,revision:queue.revision,intent});
   if(mounted.current)await closeBoard();
  }finally{discussionPending.current=false;if(mounted.current){setDiscussing(false);setPreparing(false);}}
 });
 const actions:CommentActions={select:selectComment,hover:setHovered,discuss,change:changeComment,use:index=>void run(async()=>{if(owner.nodeId)throw new Error('新增草图请复制建议文字；Agent 可按节点读取草图');if(!batch)return;await settle();setMessage(await insertAdvice(owner,batch.id,index));}),prompt:index=>{setCopy(batch?.advice.suggestions[index]?.actionPrompt??'');setAdviceOpen(true);}};
 const analyze=()=>void run(async()=>{
  if(busy)return;if(pendingComment.current)throw new Error('请先重试保存或刷新批注');const route=routes[routeIndex];if(!route)throw new Error('请先在 Harness 中登录 DS 或配置官方 DS 路线');
  const abort=new AbortController();active.current=abort;setBusy(true);setPreparing(true);
  try {
   const scene=capture();if(!scene.elements.length)throw new Error('先画一点内容');
   queue.update({scene,goal:goalRef.current});await settle();
   if(!queue.revision)throw new Error('草图尚未保存');
   const revision=queue.revision,pngBase64=inputMode==='structure'?'':await base64(await exportScene(scene));
   abort.signal.throwIfAborted();setPreparing(false);
   const result=batchSchema.parse(await rpc('advice/generate',owner,{revision,pngBase64,route:{provider:route.provider,model:route.model},inputMode},abort.signal));
   if(mounted.current){const generation=++digestGeneration.current;setBatch(result);setSource('analysis');setSelected(withComments(result).comments[0]?.id??null);setShowComments(true);setCopy('');setStale(true);const currentGoal=goalRef.current,value=await contentDigest(capture());if(mounted.current&&generation===digestGeneration.current&&currentGoal===goalRef.current)setStale(adviceIsStale(result,value,currentGoal));}
  }catch(e){if(abort.signal.aborted)throw new Error('分析已取消，草图保留');throw e;
  }finally{if(mounted.current){setBusy(false);setPreparing(false);}active.current=null;}
 });
 const close=()=>void run(async()=>{
  // The recovery prompt freezes editing. Leave its snapshot for the next open.
  if(pending){await closeBoard();return;}
  if(preparing)throw new Error('请等待当前操作完成');if(editUncertain)throw new Error('修改结果尚未确认，请重试或载入服务器版本后关闭');if(pendingComment.current||agent.pending)throw new Error('批注状态尚未确认保存，请重试或刷新批注后关闭');
  setPreparing(true);
  try{try{await settle();}catch{throw new Error('请先重试保存或下载草稿备份，再关闭');}await prepareChatReference();await closeBoard();}
  finally{if(mounted.current)setPreparing(false);}
 });
 closeAction.current=close;
 const recover=()=>{if(!pending || !api.current)return;const {scene,goal:restored}=pending.draft;setGoal(restored);goalRef.current=restored;
  if(pending.draft.base!==queue.revision){setMessage('恢复副本与服务器版本不同。已载入本地供导出；为防止覆盖，请下载草稿后载入服务器版本。');queue.state='conflict';queue.error='恢复副本版本冲突';}
  else{recoveredPending.current=pending;}
  api.current.updateScene({elements:scene.elements as unknown as ExcalidrawElement[]});queue.update({scene,goal:restored});setPending(null);
 };
 const initialData={elements:(initial?.scene.elements??[]) as unknown as ExcalidrawElement[],appState:{...(initial?.scene.appState??{}),...initialView,viewBackgroundColor:'#ffffff',currentItemFontFamily:1} as Partial<AppState>};
 return <main className="board">
  <header><div><h1>手绘参考板</h1><span className={`save ${queue.state}`} role="status" title={labels[queue.state]}>{labels[queue.state]}</span>{exporting&&<span role="status">正在导出…</span>}</div><button className={glass.lens} onClick={close}>返回聊天 ×</button></header>
  <div className="boardContext">
  <GraphEditorTools onReview={()=>openWebReview(owner)} graph={graph} api={editor} disabled={preparing||busy||!!pending||editUncertain||!!pendingComment.current||!!agent.pending} beforeAction={settle}/>
  <section className="intent"><label className="srOnly" htmlFor="goal">这张图准备用来做什么？</label><input id="goal" maxLength={2000} value={goal} disabled={preparing||!!pending} placeholder="草图用途（选填）" onChange={e=>{const value=e.target.value;void run(async()=>{const scene=api.current?capture():queue.current().scene;setGoal(value);goalRef.current=value;queue.update({scene,goal:value});updateStale(scene,value);});}} />
  </section>
  </div>
  {owner.nodeId&&<div className="notice info">Agent 可读取此草图。请在根草图中添加参考图或应用修改。</div>}
  {(batch||agent.batch||busy)&&<section className="advice" aria-label="AI 建议与批注">
   <div className="adviceTitle">
    <button className={`adviceDisclosure ${glass.lens}`} aria-controls="comment-details" aria-expanded={adviceOpen} aria-label={adviceOpen?'收起建议与批注':'展开建议与批注'} onClick={()=>{setAdviceOpen(v=>!v);setHovered(null);}}>建议与批注{displayBatch&&<span className="commentCount">{displayBatch.advice.suggestions.length}</span>}<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{transform:adviceOpen?'rotate(180deg)':undefined}}><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg></button>
    {displayStale&&!busy&&<small>较早版本</small>}
    {busy&&<><span role="status">正在分析草图…</span><button onClick={()=>{active.current?.abort();setMessage('分析已取消，草图保留');}}>取消</button></>}
    {comments&&<div className="commentHeaderTools">
     {comments.comments.some(c=>c.status==='ignored')&&<button aria-pressed={showIgnored} onClick={()=>setShowIgnored(v=>!v)}>{showIgnored?'隐藏已忽略':'显示已忽略'}</button>}
     {comments.comments.length>0&&<button className="markerToggle" aria-pressed={showComments} onClick={()=>setShowComments(v=>!v)}>{showComments?'隐藏图中标记':'显示图中标记'}</button>}
    </div>}
   </div>
   <div id="comment-details" className="adviceDetails" hidden={!adviceOpen}>
   {batch&&agent.batch&&<div className="commentTools" role="group" aria-label="批注来源"><button aria-pressed={source==='analysis'} onClick={()=>{setSource('analysis');setSelected(null);setCopy('');}}>AI 分析建议</button><button aria-pressed={source==='agent'} onClick={()=>{setSource('agent');setSelected(null);setCopy('');}}>Agent 批注</button></div>}
   {comments&&<>
    {comments.comments.length===0&&<p className="commentEmpty" role="status">{comments.advice.summary}</p>}
    <CommentList batch={comments} selected={selected} stale={displayStale||!!pending} showIgnored={showIgnored} actions={actions} missing={missing}/></>}
   {copy&&<div className="copy"><textarea readOnly aria-label="建议指令" value={copy}/><button onClick={()=>void run(async()=>{await navigator.clipboard.writeText(copy);setMessage('指令已复制');})}>复制</button><button onClick={()=>setCopy('')}>收起</button></div>}
   </div>
  </section>}
  <EditPanel currentRevision={queue.revision} dirty={queue.state!=='clean'} state={edits} disabled={!editor||preparing||busy||!!pending||queue.state==='conflict'||!!agent.pending||!!pendingComment.current} uncertain={editUncertain} onPreview={prepareEdit} onApply={applyEdit} onReload={onReload}/>
  {agent.error&&<div className="notice" role="alert">Agent 批注：{agent.error}{agent.pending&&<button disabled={agent.saving} onClick={agent.retry}>重试 Agent 批注保存</button>}<button disabled={agent.saving} onClick={()=>void agent.refresh()}>刷新 Agent 批注</button></div>}
  {visual.error&&<div className="notice" role="status">{visual.error}</div>}
  {agent.disconnected&&<div className="notice" role="status">批注实时同步已断开，绘图和保存仍可使用。<button onClick={()=>void agent.refresh()}>刷新 Agent 批注</button></div>}
  {backupUnavailable&&<div className="notice" role="status">浏览器恢复存储不可用或空间不足，无法保证本地恢复副本；自动保存仍会尝试写入服务器。请及时下载草稿备份。</div>}
  {pending&&<div className="notice">发现未保存的恢复副本。
   <button onClick={recover}>恢复本地草稿</button>
   <button onClick={close}>稍后恢复并返回聊天</button>
   <button onClick={()=>downloadScene(pending.draft.scene)}>下载恢复副本</button>
   <button onClick={()=>setConfirmation({title:'使用已保存版本？',description:'新的编辑可能替换本标签页的恢复副本。',action:'继续编辑',confirm:()=>setPending(null)})}>使用已保存版本</button>
  </div>}
  {commentError&&<div className="notice" role="alert">批注状态未确认保存：{commentError.message}{!commentError.conflict&&<button disabled={commentSaving} onClick={()=>{if(pendingComment.current)void saveComment(pendingComment.current);}}>重试批注保存</button>}<button disabled={commentSaving||syncingComments} onClick={refreshComments}>刷新批注</button></div>}
  {(message||queue.error)&&<div className={`notice${messageInfo&&!queue.error?' info':''}`} role={messageInfo&&!queue.error?'status':'alert'}>{queue.error||message}{queue.state==='error'&&<button onClick={()=>void run(async()=>{await settle();})}>重试保存</button>}{queue.state==='conflict'&&<><button onClick={()=>void run(async()=>{downloadScene(capture());})}>下载我的草稿</button><button onClick={onReload}>载入服务器版本</button></>}</div>}
  <div ref={canvas} className="canvas" data-preparing={preparing||!!pending}>
   <Excalidraw theme={appearance.theme} langCode="zh-CN" initialData={initialData} excalidrawAPI={ready} onChange={updated} UIOptions={{canvasActions:{loadScene:false,saveToActiveFile:false,export:false,saveAsImage:false,toggleTheme:false},tools:{image:false}}}>
    <MainMenu>
     <MainMenu.Item shortcut="Ctrl+F" onSelect={()=>editor?.toggleSidebar({name:'default',tab:'search',force:true})} icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" strokeWidth="1.5"/><path d="m16 16 5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>}>在画布中查找</MainMenu.Item>
     <MainMenu.DefaultItems.Help/>
     <MainMenu.DefaultItems.ClearCanvas/>
     <MainMenu.Separator/>
     <MainMenu.DefaultItems.ChangeCanvasBackground/>
    </MainMenu>
   </Excalidraw>
   {comments&&<CommentOverlay api={editor} batch={comments} selected={selected} hovered={hovered} stale={displayStale} saving={savingComments||busy||preparing} shown={showComments} showIgnored={showIgnored} missing={missing} disabled={!!pending||preparing} actions={actions} onMissing={reportMissing}/>}
   {(preparing||!!pending)&&<div className="freeze" role="status">{pending?'请先选择是否恢复本地草稿':discussing?'正在打开聊天…':'正在保存并生成参考图…'}</div>}
  </div>
  <footer>
   {visual.state?.available&&<span className="collaborationStatus" aria-label="协作状态">{visual.state.selection?`重点 ${visual.state.selection.elementIds.length} 个${visual.state.selection.revision!==queue.revision||queue.state!=='clean'?' · 已过期':''}`:''}{visual.state.all?`${visual.state.selection?' · ':''}视觉参考${!visual.state.all.stale&&visual.state.all.revision===queue.revision&&queue.state==='clean'?'可读':'待更新'}`:''}</span>}<div className={`actions ${glass.tray}`} role="group" aria-label="草图操作">
   <button className="trayAction" disabled={!editor||!!pending||busy||preparing||queue.state==='conflict'||commentSaving} onClick={analyze}><span>{batch?'重新分析草图':'AI 分析草图'}</span></button>
   <button className={`primary ${glass.lens} ${glass.tinted}`} disabled={!!owner.nodeId||!editor||!!pending||preparing} title={owner.nodeId?'请在根草图中添加参考图':'将 PNG 添加到当前聊天草稿'} onClick={()=>void run(async()=>{setPreparing(true);try{const scene=capture();queue.update({scene,goal:goalRef.current});await settle();const png=await exportScene(scene);const result=await stageImage(owner,png,await digest(scene));setMessageInfo(true);setMessage(stale&&batch?'参考图已更新；输入框中若有旧建议，请重新获取后替换。'+result:result);}finally{if(mounted.current)setPreparing(false);}})}>添加参考图</button>
   <div className="more">
    <button className={glass.lens} type="button" {...{popovertarget:'board-options'}} aria-label="更多操作" title="更多操作">···</button>
    <div id="board-options" {...{popover:'auto'}} className="moreMenu" data-sketch-glass-card role="group" aria-label="导出与模型选项"
     onClick={event=>{if((event.target as Element).closest('button'))event.currentTarget.hidePopover();}}>
     <fieldset><legend>导出</legend>
      <button disabled={!editor||!!pending||preparing||exporting} onClick={()=>{void run(async()=>{setExporting(true);try{download(await exportScene(capture()),'sketch-reference.png');}finally{if(mounted.current)setExporting(false);}});}}>导出 PNG</button>
      <button onClick={()=>{void run(async()=>{downloadScene(capture());});}}>草稿备份</button>
     </fieldset>
     <fieldset><legend>协作</legend>
      <button disabled={commentSaving||agent.saving||syncingComments} title="重新读取已保存批注，不调用模型" onClick={refreshComments}>{syncingComments?'正在同步批注…':'同步批注'}</button>
      {agent.available&&<><button disabled={!editor||!!pending||preparing} onClick={()=>focusSelection()}>选区作为重点</button><button disabled={!editor||!!pending||preparing} onClick={()=>focusSelection(true)}>清除选区重点</button></>}
      {agent.available&&<button disabled={preparing} onClick={()=>void run(async()=>{await visual.refresh();await edits.refresh();setMessage('协作状态已刷新');})}>刷新协作状态</button>}
      {visual.state?.available&&<><button disabled={!editor||!!pending||preparing} onClick={()=>prepareVisual('all')}>更新视觉参考</button><button disabled={!editor||!!pending||preparing||!visual.state.selection||visual.state.selection.stale} onClick={()=>prepareVisual('focus')}>更新重点视觉参考</button></>}
     </fieldset>
     <fieldset><legend>AI 分析</legend>
      <label className="route">分析内容 <select aria-label="分析内容" disabled={busy||preparing} value={inputMode} onChange={e=>setInputMode(analysisModeSchema.parse(e.target.value))}><option value="hybrid">图片与结构（推荐）</option><option value="image">仅图片</option><option value="structure">仅结构（不发送图片）</option></select></label>
      <label className="route">建议模型 <select aria-label="建议模型" disabled={busy||!routes.length} value={routeIndex} onChange={e=>setRouteIndex(Number(e.target.value))}>{!routes.length&&<option>尚未配置官方 DS</option>}{[...new Set(routes.map(r=>r.provider))].map(provider=><optgroup key={provider} label={routes.find(r=>r.provider===provider)!.providerName}>{routes.map((r,i)=>r.provider===provider&&<option key={r.model} value={i}>{r.name}</option>)}</optgroup>)}</select></label>
      <small>点击分析时使用模型。仅结构模式适合文字、形状和连线。</small>
     </fieldset>
    </div>
   </div>
  </div></footer>
  {confirmation&&<GlassConfirmation request={confirmation} onDismiss={()=>setConfirmation(null)}/>}
 </main>;
}
