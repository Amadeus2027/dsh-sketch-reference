import {useId,useLayoutEffect,useRef} from 'react';
import glass from '../ui/Glass.module.css';

export interface Confirmation {
 title: string;
 description: string;
 action: string;
 confirm: () => void;
}

export function GlassConfirmation({request,onDismiss}:{request:Confirmation;onDismiss:()=>void}) {
 const element=useRef<HTMLDialogElement>(null);
 const cancel=useRef<HTMLButtonElement>(null);
 const titleId=useId(),descriptionId=useId();
 useLayoutEffect(()=>{
  element.current?.showModal();
  cancel.current?.focus();
 },[]);

 return <dialog data-sketch-glass-card ref={element} className="glassConfirm" aria-labelledby={titleId} aria-describedby={descriptionId}
  onKeyDown={event=>event.stopPropagation()}
  onClose={event=>{
   const confirmed=event.currentTarget.returnValue==='confirm';
   onDismiss();
   if(confirmed)request.confirm();
  }}>
  <h2 id={titleId}>{request.title}</h2>
  <p id={descriptionId}>{request.description}</p>
  <form method="dialog">
   <button ref={cancel} className={glass.lens} value="cancel">取消</button>
   <button className={`${glass.lens} ${glass.tinted}`} value="confirm"><span>{request.action}</span></button>
  </form>
 </dialog>;
}
