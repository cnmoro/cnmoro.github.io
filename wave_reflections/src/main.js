import * as T from 'three';
import { Walker, worlds, UP, transfer, R } from './physics.js';
import { Field, benchmark, SIZE } from './field.js';
import { illuminate, sunDir } from './light.js';
import { Reflections } from './reflections.js';
import { maps, buildWorlds } from './world.js';
import { suit } from './suit.js';
import { mobile, touchControls } from './touch.js';
import { Sound } from './audio.js';

const $=id=>document.getElementById(id);
const canvas=$('view'), sound=new Sound(), player=new Walker();
const V=T.Vector3, Q=T.Quaternion;
const clamp=T.MathUtils.clamp;
const keys=new Set();
const two=n=>String(n).padStart(2,'0');
const scene=new T.Scene(), camera=new T.PerspectiveCamera(55,1,.07,900);
let touch,renderer,field,lake,moveSun,avatar,motes;
// The suit follows the current disk's field, while each disk keeps its own
// wave solution and reflection as the camera travels between them.
const suitField={view:{},light:{},mode:{},local:{},tint:{}};
let index=0,w,linked=false,completed=false,flight=null;
let yaw=0,pitch=.122,zoom=5.65,boom=5.65,panel='',busy=false,hidden=false;
let age=0,elapsed=0,last=0,noticeEnd=0,carry=0,running=false,travel=0;
let relayLag=0;
let checking=false,nextRead=0,stepTimer=0,labResult=null;
const distance=()=>Math.hypot(player.pos.x-w.gate.x,player.pos.z-w.gate.z);
function notice(message,seconds=2){
  $('notice').textContent=message;noticeEnd=age+seconds;
}
function resize(){
  const ratio=Math.min(window.devicePixelRatio,mobile?1.35:1.7,Math.sqrt((mobile?780000:3000000)/(innerWidth*innerHeight)));
  camera.fov=mobile && innerWidth<innerHeight?71:55;
  renderer.setPixelRatio(ratio);
  renderer.setSize(innerWidth,innerHeight,false);
  camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();
  lake.resize(renderer.domElement.width,renderer.domElement.height);
}
function arrive(i,initial=false){
  index=i;w=worlds[i];flight=null;linked=false;checking=false;
  player.reset();
  yaw=Math.atan2(-w.gate.x,player.pos.z-w.gate.z);pitch=.122;boom=zoom;
  player.heading=yaw;
  for(const dest of worlds){
    dest.field.mode.value=0;
    dest.rocks.castShadow=dest===w;
    dest.setLinked(completed || worlds.indexOf(dest)<i);
  }
  field=w.field;
  lake.useSky(avatar.root,w.reflection.probe);
  moveSun(w.origin);
  if(initial){
    for(const dest of worlds){
      const f=dest.field;
      if(f.phaseLag!==0 || f.period!==+$('period').value || Number.isFinite(f.pulseAge)){
        f.phaseLag=0;
        f.period=+$('period').value;
        f.reset();f.advance(420);f.resolve();
      }
    }
  }
  $('phaseValue').textContent=Math.round(field.phaseLag*180/Math.PI)+'°';
  carry=0;
  $('step').textContent=two(i+1)+' / 05';
  $('where').textContent=w.name;
  $('gravity').textContent=w.g.toFixed(2)+' G';
  [...$('track').children].forEach((p,j)=>p.className=j<i||completed?'done':j===i?'current':'');
  if(!initial){notice(w.name+'   ·   '+w.g.toFixed(2)+' g');sound.tone(96,42,.77,.42);}
}
function reset(){
  elapsed=travel=0;running=completed=false;
  panelTo('');arrive(0,true);notice('Expedition restarted');
}
function pulse(){
  if(flight || busy)return;
  if(field.pulseAge<70){notice('Pulse recharging',.5);return;}
  sound.pulse();field.pulse(player.pos);
  checking=!linked && distance()<=7.1 && player.pos.y<2.5;
  nextRead=3;
  if(!checking&&!linked)notice('Send a pulse within 7 m of the relay');
}
function updateField(dt){
  carry+=dt*(field.mode.value && panel==='lab'?24:180);
  const steps=Math.min(12,Math.floor(carry));
  if(!steps)return;
  field.advance(steps);carry-=steps;
  // The outgoing pulse keeps moving. Drive the destination with its new
  // phase during the flight so the illumination never swaps at touchdown.
  if(flight){
    flight.to.field.advance(steps);
    flight.to.field.resolve();
  }
  if(checking && field.pulseAge>=nextRead){
    nextRead+=6;
    const intensity=field.read(w.gate.x,w.gate.z);
    if(intensity>.00045){
      relayLag=field.receiverLag(w.gate.x,w.gate.z);
      linked=true;checking=false;w.setLinked(true);
      sound.link();notice('Relay linked   ·   '+Math.round(relayLag*180/Math.PI)+'° phase offset');
    }else if(field.pulseAge>215){
      checking=false;notice('Signal too weak · Move closer and pulse again');
    }
  }
}
function hop(){
  if(flight)return;
  if(!linked){notice('Charge the relay with a pulse first');return;}
  if(distance()>3.35){notice('Move closer to the relay');return;}
  const to=worlds[(index+1)%worlds.length];
  const target=to.localToWorld(new V(0,0,12));
  const dir=target.clone().sub(w.localToWorld(player.pos)).normalize();
  flight={to,start:player.pos.clone(),clock:0,dir,
    camera:camera.position.clone(),aim:avatar.root.position.clone().addScaledVector(w.normal,1.83)};
  field.mode.value=0;
  to.field.period=field.period;
  to.field.phaseLag=relayLag;
  touch.cancel();sound.hop();keys.clear();notice('In transit   ·   '+to.name,3);
}
function fly(dt){
  const f=flight;f.clock+=dt;
  const t=Math.min(1,f.clock/4.6);
  const pos=transfer(w,f.to,f.start,t);
  const up=w.normal.clone().lerp(f.to.normal,t).normalize();
  avatar.root.position.copy(pos);
  const rot=new Q().setFromRotationMatrix(new T.Matrix4().lookAt(pos,pos.clone().add(f.dir),up));
  avatar.root.quaternion.copy(rot);
  let offset=f.dir.clone().multiplyScalar(-9).addScaledVector(up,4.7);
  const side=f.dir.clone().cross(up);
  offset.addScaledVector(side,Math.sin(Math.PI*t)*5.5);
  const sm=T.MathUtils.smoothstep(t,0,.18);
  const landing=T.MathUtils.smoothstep(t,.74,1);
  const endYaw=Math.atan2(-f.to.gate.x,12-f.to.gate.z);
  const endRot=f.to.rotation.clone().multiply(new Q().setFromAxisAngle(UP,endYaw));
  avatar.root.quaternion.slerp(endRot,landing);
  offset.lerp(new V(0,2.63,zoom).applyQuaternion(endRot),landing);
  camera.position.copy(f.camera).lerp(pos.clone().add(offset),sm);
  const aim=f.aim.clone().lerp(pos.clone().addScaledVector(up,1.8).addScaledVector(f.dir,Math.sin(t*Math.PI)*5),sm);
  camera.up.copy(up);camera.lookAt(aim);
  if(t===1){
    const final=index===4;
    arrive((index+1)%worlds.length);
    if(final&&!completed){
      completed=true;sound.link();
      $('summary').textContent='You linked five half-worlds in '+Math.floor(elapsed/60)+'m '+Math.floor(elapsed%60)+'s and walked '+Math.round(travel)+' m across their surfaces.';
      panelTo('win');
    }
  }
}
function walk(dt){
  const axis=(positive,negative)=>Number(keys.has(positive))-Number(keys.has(negative));
  yaw+=axis('ArrowLeft','ArrowRight')*dt*1.94;
  pitch=clamp(pitch+axis('ArrowDown','ArrowUp')*dt*1.2,-.22,1.1);
  const q=new Q().setFromAxisAngle(UP,yaw);
  const input=new V(axis('KeyD','KeyA')+touch.x,0,axis('KeyS','KeyW')+touch.z).clampLength(0,1).applyQuaternion(q);
  if(input.lengthSq()>.01)running=true;
  const old=player.pos.clone(), landed=player.grounded;
  const ok=player.step(dt,w,input,touch.sprint||keys.has('ShiftLeft')||keys.has('ShiftRight'));
  const p=player.pos;
  travel+=Math.hypot(p.x-old.x,p.z-old.z);
  const speed=Math.hypot(player.vel.x,player.vel.z);
  if(!ok){player.reset();notice('Recovered at the landing site');}
  if(!landed && player.grounded)sound.tone(92,38,.28,.34);
  if(player.grounded && speed>.6){
    stepTimer-=speed*dt;
    if(stepTimer<0){stepTimer=1.76;sound.tone(146,45,.104,.094);}
  }
  avatar.root.position.copy(w.localToWorld(p));
  avatar.root.quaternion.copy(w.rotation).multiply(new Q().setFromAxisAngle(UP,player.heading));
  avatar.animate(age,dt,speed,!player.grounded,false);
  const look=w.rotation.clone().multiply(q);
  const offset=new V(0,Math.sin(pitch)*zoom,Math.cos(pitch)*zoom).applyQuaternion(q);
  const headHeight=1.95;
  let clear=zoom;
  // Shorten the camera boom when a rock lies between the suit and the lens.
  for(const [x,z,r] of w.obstacles){
    const s=clamp(((x-p.x)*offset.x+(z-p.z)*offset.z)/(offset.x**2+offset.z**2),0,1);
    if(Math.hypot(p.x+offset.x*s-x,p.z+offset.z*s-z)<r+.4 && p.y+headHeight+offset.y*s<3*r)
      clear=Math.min(clear,Math.max(1.42,s*zoom-r-.4));
  }
  boom=Math.min(clear,T.MathUtils.damp(boom,clear,6,dt));
  offset.multiplyScalar(boom/zoom);
  offset.y=Math.max(.38-p.y,headHeight+offset.y);
  camera.position.copy(w.localToWorld(p.clone().add(offset)));
  camera.quaternion.copy(look).multiply(new Q().setFromAxisAngle(new V(1,0,0),-pitch));
  camera.up.copy(w.normal);
  if(panel==='lab' && $('overhead').checked){
    const portrait=touch.enabled&&innerWidth<innerHeight;
    const aspect=portrait?innerWidth/innerHeight:(innerWidth-Math.min(innerWidth*.39,478))/innerHeight;
    const height=58/Math.min(1,aspect);
    const x=portrait?0:height*Math.min(.195,239/innerWidth)*camera.aspect;
    camera.position.copy(w.localToWorld(new V(x,height,portrait?height*.36:0)));
    camera.quaternion.copy(w.rotation).multiply(new Q().setFromAxisAngle(new V(1,0,0),-Math.PI/2));
  }
  updateField(dt);
}
function draw(){
  field.resolve();
  for(const k of Object.keys(suitField))suitField[k].value=field[k].value;
  lake.boot.value.copy(avatar.root.position);
  if(flight)moveSun(avatar.root.position);
  lake.render(camera);
  renderer.render(scene,camera);
}
function frame(ms){
  requestAnimationFrame(frame);
  const dt=Math.min(.055,(ms-last)/1000);last=ms;
  if(busy || (panel&&panel!=='lab'))return;
  age+=dt;
  if(running && !completed && !panel)elapsed+=dt;
  if(flight){
    updateField(dt);
    avatar.animate(age,dt,0,true,true);
    fly(dt);
    if(!flight)walk(0);
  }else walk(dt);
  motes.position.copy(w.origin);motes.rotation.y=.016*age;
  draw();
  hud();
}
function hud(){
  $('hud').hidden=hidden || !!panel;
  if(hidden||panel)return;
  const d=distance();
  const dx=w.gate.x-player.pos.x,dz=w.gate.z-player.pos.z;
  const theta=Math.atan2(-dx,-dz)-yaw;
  const degrees=(((-yaw*180/Math.PI)%360)+360)%360;
  $('ticks').style.transform='translateX('+(-degrees*3.55)+'px)';
  $('compass').hidden=!!flight;
  $('goal').textContent=flight?'Crossing to '+flight.to.name:linked?(d<=3.35?'Hop to '+worlds[(index+1)%5].name:'Enter the relay'):d>7.1?'Reach the relay':'Charge the relay';
  const marker=$('marker');
  marker.hidden=!!flight || d<4.25;
  if(!marker.hidden){
    const point=w.localToWorld(w.gate).addScaledVector(w.normal,6.28).project(camera);
    const angle=Math.atan2(Math.sin(theta),Math.cos(theta));
    const x=point.z>1?(angle<0?.95:.05):clamp(point.x*.5+.5,.05,.95);
    const y=point.z>1?.5:clamp(.5-point.y*.5,.17,.77);
    marker.style.left=x*100+'%';marker.style.top=y*100+'%';
    marker.classList.toggle('linked',linked);
    $('range').textContent=Math.ceil(d)+' m';
  }
  touch.update(linked,!!flight);
  const act=$('action');
  act.hidden=!!flight || d>(linked?3.35:7.1);
  const message=touch.enabled?(linked?'Tap Hop':checking?'Listening for pulse…':'Tap Pulse'):linked?'<kbd>E</kbd> Hop to '+worlds[(index+1)%5].name:checking?'Listening for pulse…':'<kbd>Q</kbd> Send pulse';
  if(!act.hidden && act.innerHTML!==message)act.innerHTML=message;
  $('notice').style.opacity=age<noticeEnd?1:0;
}
function panelTo(next){
  if(busy)return;
  panel=next;keys.clear();touch.cancel();
  if(panel!=='lab'){
    field.mode.value=0;
    $('phase').checked=false;
  }
  if(panel && document.pointerLockElement)document.exitPointerLock();
  $('overlay').hidden=!panel;
  $('overlay').classList.toggle('side',panel==='lab');
  for(const id of ['win','lab','pause'])$(id).hidden=panel!==id;
  $('hud').hidden=hidden || !!panel;
  if(!panel)canvas.focus();
}
function bindUI(){
  const compass=['N','NE','E','SE','S','SW','W','NW'];
  for(let a=-90;a<=450;a+=5){
    const mark=document.createElement('i');mark.style.left=a*3.55+'px';
    if(a%45===0){mark.className='major';mark.textContent=compass[(a/45+8)%8];}
    $('ticks').append(mark);
  }
  document.addEventListener('pointerdown',()=>sound.arm());
  touch=touchControls({canvas,canMove:()=>!flight&&!panel&&!busy,
    look:(x,y)=>{yaw-=x;pitch=clamp(pitch+y,-.22,1.1);},
    jump:()=>{running=true;if(player.jump())sound.tone(144,266,.31,.1);},
    interact:()=>{running=true;linked?hop():pulse();},
    reset:()=>{if(!flight){player.reset();yaw=player.heading=Math.atan2(-w.gate.x,12-w.gate.z);pitch=.122;}panelTo('');}
  });
  let drag=false;
  canvas.onpointerdown=e=>{if(e.pointerType==='touch')return;drag=true;if(panel==='lab')return;
    if(!panel && !document.pointerLockElement) canvas.requestPointerLock?.()?.catch(()=>{});
  };
  window.addEventListener('pointerup',()=>drag=false);
  document.addEventListener('mousemove',e=>{
    if((document.pointerLockElement===canvas||drag)&&!flight&&!panel){
      yaw-=e.movementX*.0026;pitch=clamp(pitch+e.movementY*.0023,-.22,1.1);
    }
  });
  canvas.onwheel=e=>{zoom=clamp(zoom+e.deltaY*.004,3.95,9.4);};
  $('resume').onclick=$('close').onclick=()=>panelTo('');
  $('restart').onclick=$('again').onclick=reset;
  $('explore').onclick=()=>{panelTo('');arrive(0,true);};
  $('pauseBtn').onclick=()=>panelTo('pause');
  $('labBtn').onclick=()=>{if(!flight)panelTo('lab');};
  $('fire').onclick=pulse;
  $('test').onclick=()=>runTest(false);
  $('pathTest').onclick=()=>runTest(true);
  $('previewBtn').onclick=()=>$('reference').hidden=false;
  $('reference').onclick=()=>$('reference').hidden=true;
  $('audio').onclick=()=>{sound.toggle();$('muted').style.display=sound.enabled?'none':'';$('speaker').style.display=sound.enabled?'':'none';};
  $('muted').style.display='none';
  $('overhead').onchange=()=>walk(0);
  $('phase').onchange=()=>field.mode.value=Number($('phase').checked);
  $('period').oninput=()=>{
    field.period=+$('period').value;
    $('wavelength').textContent=(field.period*R*2/SIZE).toFixed(2)+' m';
  };
  $('period').oninput();
  window.addEventListener('resize',resize);
  window.addEventListener('blur',()=>{keys.clear();drag=false;});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&!panel)panelTo('pause');});
  window.addEventListener('keyup',e=>keys.delete(e.code));
  window.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||busy||panel==='win')return;
    const key=e.code;
    if(!$('reference').hidden){$('reference').hidden=true;return;}
    if(e.repeat)return;
    sound.arm();
    if(key==='KeyM')$('audio').click();
    if(key==='KeyF') (document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()).catch(()=>{});
    if(key==='Escape'||key==='KeyP')return panelTo(panel?'':'pause');
    if(key==='KeyL'&&!flight)return panelTo(panel==='lab'?'':'lab');
    if(key==='KeyQ'&&panel==='lab')return pulse();
    if(panel)return;
    if(key==='Space'||key.startsWith('Arrow'))e.preventDefault();
    if(key==='KeyH')hidden=!hidden;
    if(flight)return;
    keys.add(key);
    if(['KeyW','KeyA','KeyS','KeyD','Space','KeyQ'].includes(key))running=true;
    if(key==='Space'&&player.jump())sound.tone(144,266,.31,.1);
    if(key==='KeyR'){player.reset();player.heading=Math.atan2(-w.gate.x,12-w.gate.z);yaw=Math.atan2(-w.gate.x,12-w.gate.z);pitch=.122;}
    if(key==='KeyQ')pulse();
    if(key==='KeyE')hop();
  });
}
async function runTest(path){
  if(busy||flight)return;
  const out=$('results');
  busy=true;labResult=null;
  $('method').textContent=path?'The 3D test traces one new sample per pixel. Geometry setup and shader compilation are excluded. WebGL uses shader cores for traversal.':'384² surface cells · Three wave steps per update. Reference rays trace the same plane with up to two reflections. The outputs differ in noise, phase and response time.';
  const controls=document.querySelectorAll('#lab button, #lab input');
  controls.forEach(el=>el.disabled=true);
  $('previewBtn').hidden=true;
  out.textContent='Warming both renderers…';
  try{
    field.mode.value=0;$('phase').checked=false;
    field.reset();field.advance(580);checking=false;
    if(path){
      const {compare}=await import('./reference.js');
      const {preview,measurement:x}=await compare(renderer,scene,camera,field,draw,msg=>out.textContent=msg);
      out.innerHTML='<div>Game frame <span>'+x.gameMs.toFixed(3)+' ms</span></div><div>Path tracer · 1 sample/pixel <span>'+x.pathMs.toFixed(3)+' ms</span></div>'+
        '<strong>'+x.speedup.toFixed(2)+'× frame speed · '+x.resolution.join(' × ')+'</strong>Static BVH · 3 bounces · '+x.timer+'. The reference uses PBR materials and skips wave effects, sprites and haze.';
      $('reference').querySelector('img').src=preview;
      $('previewBtn').textContent='View traced frame · '+x.samples+' samples/pixel';
      $('previewBtn').hidden=false;
      labResult=x;return;
    }
    const x=await benchmark(field,draw,i=>out.textContent='Measuring GPU time · '+(i+1)+' / 9');
    if(!Number.isFinite(x.speedup)||!Number.isFinite(x.frameSpeedup))throw Error('Timer resolution too low for a reliable comparison.');
    const rows=[['Wave + light filter',x.wave],['Ray pass · 1 / 8 / 64', [x.rays1,x.rays8,x.rays64]],['Full frame · wave / 64 rays',[x.frameWave,x.frameRays]],['Cold wave crossing',x.firstCrossing]];
    out.innerHTML=rows.map(([label,v])=>'<div>'+label+'<span>'+[v].flat().map(n=>n.toFixed(3)).join(' / ')+' ms</span></div>').join('')+
      '<strong>'+x.speedup.toFixed(2)+'× lighting · '+x.frameSpeedup.toFixed(2)+'× frame</strong>Against 64 rays per cell · '+x.timer;
    labResult=x;
  }catch(e){out.textContent=e.message;console.error(e);}
  finally{
    field.view.value=field.buffers[field.index].texture;
    busy=false;controls.forEach(el=>el.disabled=false);
  }
}
async function start(){
  renderer=new T.WebGLRenderer({canvas,antialias:!mobile,alpha:false,powerPreference:'high-performance'});
  if(!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float'))throw Error('The wave solver needs WebGL 2 with floating-point render targets.');
  renderer.userData={mobile};
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1;
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
  lake=new Reflections(renderer,scene);resize();
  const textures=await maps();
  moveSun=illuminate(renderer,scene);
  for(const dest of worlds){
    const f=dest.field=new Field(renderer);
    f.bind(dest);
    f.advance(420);
    f.resolve();
  }
  field=worlds[0].field;
  motes=buildWorlds(scene,textures,lake);
  moveSun(worlds[0].origin);
  lake.bakeSun(sunDir);
  lake.bakeSky();
  avatar=suit(scene,suitField);
  bindUI();arrive(0,true);walk(0);draw();hud();
  $('boot').hidden=true;
  last=performance.now();requestAnimationFrame(frame);
  if(location.search.includes('test'))window.game={get field(){return field;},worlds,player,renderer,scene,camera,lake,touch,
    get state(){return {index,linked,done:completed,flight:!!flight,panel,busy,distance:distance(),age,labResult};}};
}
start().catch(err=>{
  console.error(err);
  $('status').textContent='Cannot start · '+err.message+' Try a browser with WebGL 2 and hardware acceleration enabled.';
});
