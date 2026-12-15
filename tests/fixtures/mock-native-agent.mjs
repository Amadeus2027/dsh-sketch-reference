// Isolated DSH browser fixture. Synthetic model responses; real native Agent/tool loop.
// Never load in a real profile. No credentials or model/network requests.
import {randomUUID} from 'node:crypto';
import {LlmAdapter} from '@deepseek-ai/dsh-llm';
export const inject=['llm','tools','sketchReference','webServer','connection','attachments'];
export function apply(ctx){
 const calls=[];let imageSaves=0;const previous=ctx.llm.stream,saveImage=ctx.attachments.saveImage;
 ctx.attachments.saveImage=async function(input){imageSaves++;return saveImage.call(this,input);};
 ctx.effect(()=>()=>{ctx.attachments.saveImage=saveImage;});
 ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/sketch-reference-test-agent-stats',auth:'required',handler:(req,res,peer)=>{
  const rejection='requestRejection' in ctx.connection?ctx.connection.requestRejection(req):!peer||peer.signal.aborted?401:undefined;if(rejection){res.writeHead(rejection);res.end();return;}
  if(req.method==='POST'){ctx.get('sketchReference').events.close();res.writeHead(204);res.end();return;}
  res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
  const id=new URL(req.url,'http://127.0.0.1').searchParams.get('sessionId'),session=id?ctx.get('sessions')?.get(id):null;
  const directory=session?{original:session.header.cwd,effective:ctx.get('workingDirectory')?.get(session)??session.header.cwd}:null;
  res.end(JSON.stringify({scripted:true,directoryAvailable:!!ctx.get('workingDirectory'),calls,imageSaves,directory,registered:['sketch_read','sketch_annotate'].map(name=>!!ctx.tools.get(name)),eventClients:ctx.get('sketchReference').events.size}));
 }}));
 ctx.llm.stream=async function*(request){
  if(request.system?.startsWith('你是手绘参考板')){yield* previous.call(this,request);return;}
  if(request.purpose==='session-title'){yield* text('草图协作测试');return;}
  const index=request.messages.findLastIndex(m=>m.role==='user'&&m.content.some(c=>c.type==='text'&&c.text.includes('SKETCH_AGENT_TEST')));
  if(index<0)throw new Error('Real model calls disabled by native Agent test fixture');
  const task=request.messages[index].content.filter(c=>c.type==='text').map(c=>c.text).join('');
  const results=request.messages.slice(index+1).filter(m=>m.role==='tool').flatMap(m=>m.content.filter(c=>c.type==='text').map(c=>{try{return JSON.parse(c.text);}catch{return null;}})).filter(Boolean);
  const toolImages=request.messages.slice(index+1).filter(m=>m.role==='tool').flatMap(m=>m.content.filter(c=>c.type==='image').map(c=>c.attachment));
  const call={sessionId:request.sessionId,task,toolImages,hasImage:request.messages[index].content.some(c=>c.type==='image'),step:results.length,aborted:false,tools:request.tools?.map(t=>t.name)??[]};calls.push(call);
  request.signal?.throwIfAborted();request.signal?.addEventListener('abort',()=>{call.aborted=true;},{once:true});
  if(task.includes('FAIL'))throw new Error('Synthetic native model failure');
  if(task.includes('CANCEL'))await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,60000);request.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(request.signal.reason);},{once:true});});
  const directoryMatch=/CHANGE_DIRECTORY=(\S+)/.exec(task)?.[1],directory=directoryMatch?decodeURIComponent(directoryMatch):undefined;
  if(directory){const session=ctx.get('sessions').get(request.sessionId),service=ctx.get('workingDirectory');if(!session||!service)throw new Error('Directory test requires workingDirectory');if(service.get(session)!==directory){
   // Current DSH moved directories to Host operations; older DSH offered the working_directory tool.
   const agent=typeof service.set==='function'?ctx.get('agents')?.get(request.sessionId):undefined;
   if(agent){await service.set(agent,directory);yield* tool('sketch_read',{});return;}
   yield* tool('working_directory',{cd:directory});return;
  }}
  if(task.includes('READ_VISUAL')&&request.messages.slice(index+1).some(m=>m.role==='tool'&&m.isError)){yield* text('SKETCH_VISUAL_REFUSED：图片读取失败，未修改草图。');return;}
  if(task.includes('FOCUS_STATE')&&request.messages.slice(index+1).some(m=>m.role==='tool'&&m.isError)){yield* text('SKETCH_FOCUS_REFUSED：草图工具拒绝读取，请重新设置或清除重点。');return;}
  if(request.messages.slice(index+1).filter(m=>m.role==='tool').length>12){yield* text('SKETCH_TEST_LIMIT：测试工具调用未收敛，停止模拟。');return;}
  const annotated=results.find(r=>r.batchId&&r.message?.includes('批注已保存'));
  if(annotated){yield* text('SKETCH_AGENT_DONE：模拟原生回答与批注已完成。');return;}
  const proposed=results.find(r=>r.proposalId);
  if(proposed){
   yield* text('SKETCH_EDIT_DONE：修改提议已保存，等待用户确认。'+(proposed.supersedesProposalId?'已取代上一份待确认提议。':''));
   return;
  }
  const read=results.findLast(r=>typeof r.hasDrawing==='boolean');
  if(!read){yield* tool('sketch_read',{});return;}
  if(task.includes('READ_VISUAL')){
   const image=results.find(r=>r.image?.attachmentId);if(!image){yield* tool('sketch_read_image',{revision:read.revision,scope:task.includes('FOCUS_VISUAL')?'focus':'all'});return;}
   if(!toolImages.length)throw new Error('Native tool image block missing');yield* text(`SKETCH_VISUAL_DONE：${image.scope} 原生图片可见，未修改草图。`);return;
  }
  if(task.includes('FOCUS_STATE')){yield* text(`SKETCH_FOCUS_STATE：${read.focus?.stale?'stale':read.focus?'current':'none'}`);return;}
  if(!read.hasDrawing){yield* text('SKETCH_NO_DRAWING：当前没有已保存草图。');return;}
  if(task.includes('READ_FOCUS')){
   if(read.scope!=='focus'){yield* tool('sketch_read',{scope:'focus',mode:'elements',revision:read.revision});return;}
   yield* text(`SKETCH_FOCUS_DONE：已读取 ${read.totalElements} 个重点元素，未创建批注或修改。`);return;
  }
  if(task.includes('PROPOSE_STYLE')){
   const target=read.elements.find(e=>e.type==='ellipse'),label=read.elements.find(e=>e.type==='text');
   yield* tool('sketch_propose_edit',{revision:read.revision,expectedProposalId:read.proposal?.id??null,
    summary:'浅黄色椭圆和较大文字',operations:[
     {op:'style',elementId:target.id,backgroundColor:'#fff2b3',fillStyle:'solid',strokeColor:'#253555',strokeWidth:2},
     {op:'style',elementId:label.id,fontSize:28},
    ]});return;
  }
  if(task.includes('PROPOSE')){
   if(read.elements.length&&!('x' in read.elements[0])){yield* tool('sketch_read',{mode:'elements',revision:read.revision});return;}
   const target=read.elements.find(e=>e.type==='rectangle');
   const operations=[{op:'move',elementId:target.id,x:target.x+50,y:target.y+40},{op:'resize',elementId:target.id,width:200,height:120},
    ...['rectangle','ellipse','diamond','text','arrow'].map((type,i)=>({op:'create',type,x:420+i*20,y:160+i*60,width:120,height:40,...(type==='text'?{text:'Agent 中文文字'}:{})})),
    ...(read.elements.some(e=>e.id==='edit-delete')?[{op:'delete',elementId:'edit-delete'}]:[])];
   yield* tool('sketch_propose_edit',{revision:read.revision,expectedProposalId:read.proposal?.id??null,...(read.proposal?.status==='pending'?{moveBase:'saved'}:{}),summary:'模拟受限修改：移动、调整、新增与删除',operations});return;
  }
  if(task.includes('READ_ONLY')){yield* text(`SKETCH_AGENT_READ_DONE：当前已保存 ${read.totalElements} 个元素，未创建批注。`);return;}
  const target=read.elements.find(e=>e.type==='rectangle')??read.elements[0];
  yield* tool('sketch_annotate',{revision:read.revision,expectedBatchId:read.annotations?.batchId??null,summary:'模拟通用草图解释，仅验证原生工具链路',comments:[
   {title:'几何关系',reason:'这是测试批注，不代表模型的实际识别结果。',...(target?{anchor:{type:'element',elementId:target.id}}:{})},
   {title:'整体说明',reason:'不确定位置时使用全局说明。',anchor:{type:'element',elementId:'synthetic-unknown-id'}},
   {title:'同图补充',reason:'同一元素的多个批注应能分别点击。',...(target?{anchor:{type:'element',elementId:target.id}}:{})},
  ]});
 };
 const stream=ctx.llm.stream;
 class ScriptedAdapter extends LlmAdapter {
  async listModels(provider){return [{provider,id:'deepseek-flash',name:'Flash (scripted fixture)',inputModalities:['text','image']},{provider,id:'deepseek-pro',name:'Pro (scripted fixture)',inputModalities:['text','image']}];}
  async resolveModel(provider,model){return {provider,id:model,name:model,inputModalities:['text','image']};}
  stream(request){return stream(request);}
 }
 // Replaces disabled credential adapters only in this isolated test profile.
 ctx.llm.registerAdapter(['deepseek-official','deepseek-account'],new ScriptedAdapter());
 ctx.effect(()=>()=>{ctx.llm.stream=previous;});
}
function* tool(name,args){const id=randomUUID(),argumentsJson=JSON.stringify(args);yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:argumentsJson};yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:argumentsJson}};yield {type:'finish',reason:{kind:'tool-calls'}};}
function* text(value){yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:value};yield {type:'block-end',index:0,block:{type:'text',text:value}};yield {type:'finish',reason:{kind:'stop'}};}
