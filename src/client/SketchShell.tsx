import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Button} from '@deepseek-ai/dsh-client-ui-primitives';
import type {Context} from '@deepseek-ai/cordis';
import type {ConversationSlotProps} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {PropsRenderSlots,PropsRuntime,SnapshotSelectorHook} from '@deepseek-ai/dsh-client-ui-slots';
import type {Appearance} from '../core/appearance.ts';
import {HEADER} from './header-adapter.tsx';
import type {WebFiles} from './web-files.ts';
import {PanelDivider} from './PanelDivider.tsx';
import {SketchFrame} from './SketchFrame.tsx';
import {ConversationWidthControls} from './ConversationWidthControls.tsx';
import original from './ConversationRoot.module.css';
import css from './SketchShell.module.css';
import glass from '../ui/Glass.module.css';
import {loadGlass} from '../ui/load-glass.ts';
import {clipHostViewport} from './host-viewport.ts';
import {conversationLayout} from './conversation-layout.ts';
interface PanelProps {
 useSketchPanel:SnapshotSelectorHook<Readonly<Record<string,boolean>>>;
 setPanel:(id:string,value:boolean)=>void;requestPanelClose:(id:string)=>void;
 subscribePanelClose:(listener:(id:string)=>void)=>()=>void;prunePanels:(ids:readonly string[])=>void;
}
export function SketchButton(props:PropsRuntime<'conversation.input.right'>&PanelProps) {
 const open=props.useSketchPanel(s=>!!s[props.sessionId]);
 return <Button type="button" size="sm" variant="toolbar" className={`${css.button} ${glass.lens}`} aria-label="打开手绘参考板" aria-pressed={open} title={open?'保存并返回聊天':'绘制参考草图'} onClick={()=>open?props.requestPanelClose(props.sessionId):props.setPanel(props.sessionId,true)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m14 4 6 6M4 20l4-1 13-13-3-3L5 16z"/></svg><span>参考板</span></Button>;
}
export function SketchShell({ctx,props,readWebFile}:{readWebFile:WebFiles;ctx:Context;props:Omit<ConversationSlotProps,'renderSlot'|'__renders'>&PropsRenderSlots<'sketch-reference.header'>&PanelProps&{useHostAppearance:SnapshotSelectorHook<Appearance>}}) {
 const open=props.useSketchPanel(s=>!!props.sessionId&&!!s[props.sessionId]);
 const shell=useRef<HTMLDivElement>(null);
 const panel=useRef<HTMLElement>(null);
 useLayoutEffect(()=>{if(open&&shell.current)return clipHostViewport(shell.current);},[open]);
 const appearance=props.useHostAppearance(s=>s);
 const sessions=props.useSessions(s=>({ids:s.ids,phase:s.phase}),(a,b)=>a.ids===b.ids&&a.phase===b.phase);
 useEffect(()=>{if(sessions.phase==='ready')props.prunePanels(sessions.ids);},[sessions,props.prunePanels]);
 const ratio=useRef(40);
 const [fullscreen,setFullscreen]=useState(false),[collapsed,setCollapsed]=useState(false),[floating,setFloating]=useState({x:24,y:100});
 const chat=useRef<HTMLDivElement>(null),drag=useRef<{x:number;y:number;left:number;top:number}|null>(null);
 useEffect(()=>{setFullscreen(false);setCollapsed(false);},[open,props.sessionId]);
 const clamp=(x:number,y:number)=>({x:Math.max(8,Math.min(x,window.innerWidth-(chat.current?.offsetWidth??420)-8)),y:Math.max(8,Math.min(y,window.innerHeight-(chat.current?.offsetHeight??500)-8))});
 useEffect(()=>{if(!fullscreen)return;const resize=()=>setFloating(p=>{const next=clamp(p.x,p.y);return next.x===p.x&&next.y===p.y?p:next;});const observer=new ResizeObserver(resize);if(chat.current)observer.observe(chat.current);window.addEventListener('resize',resize);return()=>{observer.disconnect();window.removeEventListener('resize',resize);};},[fullscreen]);
 const toggleFullscreen=()=>{if(!fullscreen)setFloating({x:24,y:Math.max(70,window.innerHeight-570)});setFullscreen(v=>!v);setCollapsed(false);};
 const session=props.useSession(s=>s),conversation=props.useConversation(s=>s);
 useEffect(()=>{if(open&&!session?.removed&&panel.current)return loadGlass(panel.current,glass.lens!,glass.tinted!);},[open,session?.removed]);
 const workspace=props.useSessions(s=>props.sessionId===undefined?undefined:s.byId[props.sessionId]?.cwd);
 const summaryBlank=props.useSessions(s=>props.sessionId===undefined?undefined:s.byId[props.sessionId]?.blank);
 const {phase,hero}=conversationLayout(session,conversation,props.sessionId,summaryBlank,typeof props.openWorkspace==='function');
 return <div ref={shell} className={`${css.shell} ${glass.theme}`} data-glass-theme={appearance.theme} data-sketch-open={open} data-sketch-fullscreen={open&&fullscreen}>
  <div ref={chat} className={`${original.root} ${css.chat}`} data-phase={phase} data-collapsed={collapsed} style={open&&fullscreen?{left:floating.x,top:floating.y}:open?{flexBasis:'var(--sketch-chat-width,40%)'}:undefined}>
   <div className={css.floatingHeader} hidden={!open||!fullscreen}>
    <div className={css.floatingDrag} role="toolbar" aria-label="移动悬浮对话" tabIndex={0}
     onKeyDown={e=>{if(e.target!==e.currentTarget)return;const delta={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[e.key];if(delta){e.preventDefault();setFloating(p=>clamp(p.x+delta[0]!,p.y+delta[1]!));}}}
     onPointerDown={e=>{if(!e.isPrimary||e.button!==0)return;drag.current={x:e.clientX,y:e.clientY,left:floating.x,top:floating.y};e.currentTarget.setPointerCapture(e.pointerId);}}
     onPointerMove={e=>{const start=drag.current;if(start&&e.currentTarget.hasPointerCapture(e.pointerId))setFloating(clamp(start.left+e.clientX-start.x,start.top+e.clientY-start.y));}}
     onPointerUp={e=>{drag.current=null;if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}}
     onPointerCancel={()=>{drag.current=null;}}>原生对话</div>
    <Button size="sm" variant="toolbar" className={glass.lens} aria-label={collapsed?'展开悬浮对话':'收起悬浮对话'} onClick={()=>setCollapsed(v=>!v)}>{collapsed?'展开':'收起'}</Button>
   </div>
   {props.renderSlot(HEADER,{})}
   {props.renderFactorySlot('conversation.content',{variant:'main',phase,hero,onWorkspaceSelected:props.openWorkspace},{slots:{widthControls:ConversationWidthControls}})}
  </div>
  {open&&!session?.removed && <><PanelDivider shell={shell} preference={ratio}/>
   <aside ref={panel} className={css.panel}><Button size="sm" variant="toolbar" className={`${css.fullscreenToggle} ${glass.lens}`} aria-label={fullscreen?'退出画板全屏':'画板全屏'} title={fullscreen?'恢复右侧画板':'全屏画板与悬浮对话'} onClick={toggleFullscreen}>{fullscreen?<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M4 10h6V4m10 10h-6v6M10 10 3 3m11 11 7 7"/></svg>:<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M9 3H3v6m12 12h6v-6M3 3l7 7m11 11-7-7"/></svg>}</Button><SketchFrame readWebFile={readWebFile} key={`${props.sessionId}:${workspace??''}`} ctx={ctx} props={props} appearance={appearance} subscribeClose={props.subscribePanelClose} onClose={()=>{if(props.sessionId)props.setPanel(props.sessionId,false);}} /></aside></>}
 </div>;
}
