export const GLASS_VIEWPORT_MOVE='sketch-glass-viewport-move';
export const GLASS_VIEWPORT_SETTLED='sketch-glass-viewport-settled';

// Opt in per tab for hardware GPU comparisons. Leave off for normal use.
export const pauseGlassOnViewportMove=(()=>{
 try{return sessionStorage.getItem('dsh-sketch:pause-glass-snapshots')==='1';}
 catch{return false;}
})();

export function notifyGlassViewportMove(){
 if(pauseGlassOnViewportMove)window.dispatchEvent(new Event(GLASS_VIEWPORT_MOVE));
}
