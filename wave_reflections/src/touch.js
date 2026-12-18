// Pointer capture lets a thumb steer outside the pad, independently of a
// second finger aiming the camera or a third tapping an action.
export const mobile=matchMedia('(pointer: coarse)').matches ||
  (navigator.maxTouchPoints>0 && Math.min(screen.width,screen.height)<1100);

export function touchControls({canvas,canMove,look,jump,interact,reset}){
  const stick=document.getElementById('stick');
  const knob=stick.firstElementChild;
  const action=document.getElementById('touchAction');
  let moveId=null,lookId=null,x=0,y=0;
  const input={x:0,z:0,sprint:false,enabled:mobile};
  function enable(){
    input.enabled=true;
    document.documentElement.classList.add('touch');
  }
  if(mobile)enable();
  else document.addEventListener('pointerdown',e=>{if(e.pointerType==='touch')enable()});
  function center(){
    moveId=null;
    input.x=input.z=0;
    input.sprint=false;
    knob.style.transform='';
    stick.classList.remove('running');
  }
  input.cancel=()=>{center();lookId=null;};
  function steer(e){
    if(e.pointerId!==moveId)return;
    const r=stick.getBoundingClientRect(), radius=r.width*.32;
    const dx=e.clientX-r.left-r.width/2,dz=e.clientY-r.top-r.height/2;
    const d=Math.hypot(dx,dz), scale=Math.min(1,radius/Math.max(1,d));
    const amount=Math.min(1,Math.max(0,(d/radius-.13)/.62))/Math.max(1,d);
    input.x=dx*amount;input.z=dz*amount;input.sprint=d>radius*1.06;
    knob.style.transform='translate('+dx*scale+'px,'+dz*scale+'px)';
    stick.classList.toggle('running',input.sprint);
  }
  stick.onpointerdown=e=>{
    if(moveId!==null||!canMove())return;
    e.preventDefault();moveId=e.pointerId;stick.setPointerCapture(moveId);steer(e);
  };
  stick.onpointermove=steer;
  stick.onlostpointercapture=stick.onpointercancel=stick.onpointerup=e=>{
    if(e.pointerId===moveId)center();
  };
  canvas.addEventListener('pointerdown',e=>{
    if(e.pointerType!=='touch'||lookId!==null||!canMove())return;
    e.preventDefault();lookId=e.pointerId;x=e.clientX;y=e.clientY;canvas.setPointerCapture(lookId);
  });
  canvas.addEventListener('pointermove',e=>{
    if(e.pointerId!==lookId)return;
    const gain=3.1/Math.max(450,Math.min(innerWidth,innerHeight));
    look((e.clientX-x)*gain,(e.clientY-y)*gain*.74);
    x=e.clientX;y=e.clientY;
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])
    canvas.addEventListener(type,e=>{if(e.pointerId===lookId)lookId=null;});
  for(const [el,fn] of [[document.getElementById('touchJump'),jump],[action,interact]]){
    el.onpointerdown=e=>{e.preventDefault();if(canMove())fn();};
    el.onclick=e=>{if(!e.detail&&canMove())fn();};
  }
  document.getElementById('recover').onclick=reset;
  document.getElementById('touchPad').oncontextmenu=e=>e.preventDefault();
  for(const type of ['blur','resize','pagehide'])window.addEventListener(type,input.cancel);
  input.update=(linked,inFlight)=>{
    if(!input.enabled)return;
    document.getElementById('touchPad').hidden=inFlight;
    const label=linked?'Hop':'Pulse';
    if(action.lastElementChild.textContent!==label)action.lastElementChild.textContent=label;
    action.classList.toggle('charged',linked);
  };
  return input;
}
