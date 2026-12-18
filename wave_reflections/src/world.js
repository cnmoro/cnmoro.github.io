import * as T from 'three';
import { mergeGeometries } from '../vendor/jsm/utils/BufferGeometryUtils.js';
import { R, random, worlds } from './physics.js';
import { illuminated } from './light.js';

const tau=2*Math.PI;
const V=T.Vector3;
const basic=color=>new T.MeshBasicMaterial({color});
const standard=(color,metalness=.08,roughness=.78)=>new T.MeshStandardMaterial({color,metalness,roughness});
export function mesh(parent,g,m,x=0,y=0,z=0,shadow=true){
  const obj=new T.Mesh(g,m);
  obj.position.set(x,y,z);
  obj.castShadow=obj.receiveShadow=shadow;
  parent.add(obj);
  return obj;
}
export function combine(group){
  const byMaterial=new Map();
  for(const m of [...group.children]){
    if(!m.isMesh)continue;
    m.updateMatrix();
    let g=m.geometry.index?m.geometry.toNonIndexed():m.geometry.clone();
    g.applyMatrix4(m.matrix);
    if(!byMaterial.has(m.material))byMaterial.set(m.material,[]);
    byMaterial.get(m.material).push(g);
    group.remove(m);
  }
  for(const [mat,gs] of byMaterial){
    mesh(group,mergeGeometries(gs),mat,0,0,0,!mat.isMeshBasicMaterial);
    gs.forEach(g=>g.dispose());
  }
}
function ring(parent,r,t,mat,y=0,z=0,arc=tau,segments=108) {
  return mesh(parent,new T.TorusGeometry(r,t,8,segments,arc),mat,0,y,z,false);
}
let haloTex;
export function flare(group,color,x,y,z,size,opacity=.52){
  if(!haloTex){
    const c=document.createElement('canvas'); c.width=c.height=128;
    const ctx=c.getContext('2d'), g=ctx.createRadialGradient(64,64,0,64,64,64);
    for(const [k,a] of [[0,1],[.06,.8],[.18,.36],[.47,.103],[1,0]])g.addColorStop(k,'rgba(255,255,255,'+a+')');
    ctx.fillStyle=g;ctx.fillRect(0,0,128,128);
    haloTex=new T.CanvasTexture(c);
  }
  const spr=new T.Sprite(new T.SpriteMaterial({map:haloTex,color,blending:T.AdditiveBlending,depthWrite:false,opacity,transparent:true}));
  spr.scale.setScalar(size);spr.position.set(x,y,z);
  group.add(spr);return spr;
}

export async function maps(){
  const l=new T.TextureLoader();
  const [map,normalMap,roughnessMap,relief]=await Promise.all(['diff','nor_gl','rough','disp'].map(async file=>{
    const t=await l.loadAsync(globalThis.reflectorImages?.[file] ?? 'assets/'+file+'.jpg');
    t.wrapS=t.wrapT=T.RepeatWrapping;
    t.anisotropy=8;
    t.repeat.set(8,8);
    return t;
  }));
  map.colorSpace=T.SRGBColorSpace;
  return {map,normalMap,roughnessMap,relief};
}

// Soft sky occlusion around the real rock instances, independent of camera.
function footprintMap(size){
  const data=new Uint8Array(size*size).fill(255);
  const ao=new T.DataTexture(data,size,size,T.RedFormat);
  ao.minFilter=ao.magFilter=T.LinearFilter;ao.needsUpdate=true;
  function shade(x,z,r,h){
    const scale=size/(2*R),cx=x*scale+size/2,cz=z*scale+size/2;
    const radius=Math.max(.8,r*scale);
    const strength=Math.min(.87,.32+.38*h/r);
    const range=radius*2.25;
    for(let j=Math.max(0,Math.floor(cz-range));j<Math.min(size,cz+range);j++){
      for(let i=Math.max(0,Math.floor(cx-range));i<Math.min(size,cx+range);i++){
        const d2=((i+.5-cx)**2+(j+.5-cz)**2)/(radius*radius);
        const a=1-strength*Math.exp(-Math.max(0,d2-.42)*1.13);
        const k=j*size+i;
        data[k]=Math.min(data[k],Math.round(a*255));
      }
    }
  }
  return {ao,shade};
}
function geology(t,simple=false){
  const props={map:t.map,normalMap:t.normalMap,roughnessMap:t.roughnessMap};
  const groundDisc=new T.CircleGeometry(R,192).rotateX(-Math.PI/2);
  const shell=new T.SphereGeometry(R,simple?64:160,simple?24:64,0,tau,Math.PI/2,Math.PI/2);
  const p=shell.attributes.position, colors=[];
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
    const n=Math.sin(x*.81+z*.47)*Math.sin(z*.79+y*.53)*.53+Math.sin(x*.31+z*.3+y*.6)*.55+Math.sin(x*4.1+y*2.3+z)*.23;
    const f=1+n*Math.min(.035,-y*.047);
    p.setXYZ(i,x*f,y*f,z*f);
    const line=y+.53*n+Math.sin(x*.19)*.43;
    const band=.26+.13*Math.sin(line*3.3)+.09*Math.sin(line*1.5)+.10*n;
    const c=new T.Color().setScalar(band+.12);
    if(Math.abs(line+2.4)<.21 || Math.abs(line+6.3)<.12)c.setRGB(.97,.58,.29);
    colors.push(c.r,c.g,c.b);
  }
  shell.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  shell.computeVertexNormals();
  const stone=new T.IcosahedronGeometry(1,simple?1:3);
  const st=stone.attributes.position;
  const col=[];
  for(let i=0;i<st.count;i++){
    const x=st.getX(i),y=st.getY(i),z=st.getZ(i);
    const d=1+.14*Math.cos(x*4+y*2)*Math.sin(z*5+y*3)+.084*Math.sin(z*9+y*13+x*7);
    st.setXYZ(i,x*d+.16*y,Math.min(.86+.095*x-.157*z+.04*Math.sin(x*10),y*d),z*d);
    const a=.55+.37*y;
    col.push(a,a,a);
    stone.attributes.uv.setXY(i,stone.attributes.uv.getX(i)*.48,stone.attributes.uv.getY(i)*.27);
  }
  stone.setAttribute('color',new T.Float32BufferAttribute(col,3));
  stone.computeVertexNormals();
  const rim=new T.TorusGeometry(R,.105,8,160).rotateX(Math.PI/2);
  return {props,relief:t.relief,groundDisc,shell,stone,rim};
}

function landscape(scene,geo,lake,w,seed,playable) {
  const rng=random(seed);
  const root=new T.Group(); scene.add(root);
  root.position.copy(w.origin);root.quaternion.copy(w.rotation);
  root.scale.setScalar(w.scale||1);
  const crust=new T.Group();root.add(crust);
  const {props,relief,groundDisc,shell,stone,rim}=geo;
  const {ao,shade}=footprintMap(playable?512:128);
  const field=w.field;
  const surface=lake.register(w,playable,ao);
  const ground=illuminated(new T.MeshStandardMaterial({...props,metalness:.05,roughness:.81,
    normalScale:new T.Vector2(.69,.69),color:w.rock}),field,surface,relief);
  const disk=mesh(crust,groundDisc,ground);
  disk.castShadow=false;
  const under=new T.MeshStandardMaterial({...props,vertexColors:true,color:w.rock,roughness:.91});
  illuminated(under,null,surface);
  under.emissive.set(w.halo);under.emissiveIntensity=.008;
  mesh(crust,shell,under,0,-.03,0,false);
  mesh(crust,rim,basic(new T.Color(w.halo).multiplyScalar(1.55)),0,-.12,0,false);
  // Compressed strata at the cut edge.
  const rim2=mesh(crust,rim,basic(w.halo),0,-.62,0,false);rim2.scale.set(.999,.32,.999);
  const air=new T.Mesh(new T.CylinderGeometry(R+.3,R+.3,3,144,1,true),
    new T.ShaderMaterial({side:T.DoubleSide,transparent:true,depthWrite:false,blending:T.AdditiveBlending,
      uniforms:{glint:{value:new T.Color(w.halo)}},
      vertexShader:'varying float h; void main(){h=uv.y; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:'varying float h;uniform vec3 glint;void main(){gl_FragColor=vec4(glint,.42*pow(1.-h,4.));}'}));
  air.position.y=1.25;crust.add(air);
  const rockMat=new T.MeshStandardMaterial({...props,vertexColors:true,color:new T.Color(w.rock).multiplyScalar(1.55),
    roughness:.93,normalScale:new T.Vector2(1.4,1.4)});
  illuminated(rockMat,field,surface);
  const rocks=new T.InstancedMesh(stone,rockMat,playable?520:128);
  const temp=new T.Object3D();
  let k=0;
  function put(x,y,z,r,h,depth,tilt=0) {
    shade(x,z,r,h);
    temp.position.set(x,y,z);
    temp.scale.set(r,h,depth);
    temp.rotation.set((rng()-.5)*.21,rng()*tau,tilt);
    temp.updateMatrix();
    rocks.setMatrixAt(k,temp.matrix);
    rocks.setColorAt(k++,new T.Color().setScalar(.52+rng()*.66));
  }
  for(let i=0;i<82;i++){
    const a=i/82*tau,d=21+rng()*3.25;
    const r=.45+rng()*1.95;
    const h=r*(.6+Math.pow(rng(),2)*3.6)*(.45+.55*Math.sin(a*3+seed)**2);
    if(playable && (Math.abs(Math.sin(a))<.31))continue;
    put(d*Math.sin(a),.08,d*Math.cos(a),r,h,r*.73,(rng()-.5)*.5);
  }
  if(playable){
    for(const [x,z,r] of w.obstacles){
      const h=r*(1.1+rng()*1.3);
      put(x,.01,z,r,h,r*.94,.24*Math.sin(x+z));
      for(let j=0;j<7;j++){
        const a=tau*rng(),s=r*(rng()*.52+.14);
        put(x+.83*r*Math.cos(a),-.08,z+.83*r*Math.sin(a),s,s*(.68+rng()*1.6),s*.75,.4*Math.sin(a));
      }
    }
    for(let j=0;j<319;j++){
      const a=rng()*tau,d=rng()**.5*23,x=d*Math.cos(a),z=d*Math.sin(a);
      const s=.036+rng()**3*(Math.abs(x)<3?.13:.52);
      put(x,0,z,s,s*(.4+rng()*.65),s*.81);
    }
  }
  rocks.count=k;
  rocks.receiveShadow=rocks.castShadow=playable;
  root.add(rocks);
  Object.assign(w,{root,crust,disk,ground,rocks});
  if(playable){
    for(const [x,z] of w.sources)shade(x,z,.42,.8);
    shade(w.gate.x,w.gate.z,2.66,1.6);
  }
  return root;
}

// Faceted mineral growths catch grazing sky light on the cold disks.
function minerals(w,field,seed){
  const rand=random(seed+914), icy=seed===2;
  const crystal=new T.CylinderGeometry(.14,.32,1,6,3,false);
  const p=crystal.attributes.position;
  const shades=[];
  for(let i=0;i<p.count;i++){
    const t=p.getY(i)+.5;
    const width=t>.99?.06:1+.64*t;
    p.setXYZ(i,p.getX(i)*width,t,p.getZ(i)*width);
    const tint=new T.Color(icy?0x116099:0x653185).lerp(new T.Color(icy?0x9efaff:0xf5b6ff),t*t);
    shades.push(tint.r,tint.g,tint.b);
  }
  crystal.setAttribute('color',new T.Float32BufferAttribute(shades,3));
  crystal.computeVertexNormals();
  const material=illuminated(new T.MeshStandardMaterial({vertexColors:true,metalness:.43,
    emissive:icy?0x083040:0x2a1139,roughness:.19,flatShading:true}),field,w.reflection);
  const group=new T.InstancedMesh(crystal,material,w.obstacles.length*14);
  const transform=new T.Object3D();
  let index=0;
  for(const [x,z,r] of w.obstacles)for(let i=0;i<14;i++){
    const a=rand()*tau, height=(rand()**2*2.8+.65)*r*(icy?1:.74);
    const size=.35+rand()*.83;
    transform.scale.set(size,height,size);
    transform.position.set(x+Math.cos(a)*r*.92,-.12,z+Math.sin(a)*r*.92);
    transform.rotation.set(.36*Math.sin(a),0,-.36*Math.cos(a));
    transform.updateMatrix();group.setMatrixAt(index++,transform.matrix);
  }
  group.castShadow=group.receiveShadow=true;w.root.add(group);
}

function gate(w,field){
  const base=new T.Group();base.position.copy(w.gate);
  w.root.add(base);
  const dark=illuminated(standard(0x34424c,.74,.32),field,w.reflection);
  const metal=illuminated(standard(0xb8af99,.76,.27),field,w.reflection);
  const lamp=basic(new T.Color(6,2.1,.35));
  const gold=illuminated(standard(0xc27437,.61,.35),field,w.reflection);
  const y=2.43;
  ring(base,2.61,.23,dark,y);
  ring(base,2.48,.062,lamp,y,.16);
  ring(base,2.78,.046,gold,y,.13);
  ring(base,2.38,.015,lamp,y,-.11);
  for(let j=0;j<24;j++){
    const t=tau*j/24;
    const part=ring(base,2.78,.137,j%4===0?gold:metal,y,0,.218,9);part.rotation.z=t;
    const mark=mesh(base,new T.BoxGeometry(.047,j%3?.135:.38,.055),lamp,
      Math.sin(t)*2.62,y+Math.cos(t)*2.62,.235,false);
    mark.rotation.z=-t;
  }
  for(const sign of [-1,1]){
    const x=2.32*sign;
    mesh(base,new T.BoxGeometry(.58,2.1,.82),dark,x,.59,0).rotation.z=-sign*.22;
    mesh(base,new T.BoxGeometry(.3,1.45,.86),gold,x,.45,0).rotation.z=-sign*.22;
    mesh(base,new T.BoxGeometry(.064,1.26,.87),lamp,x,.44,0).rotation.z=-sign*.22;
  }
  const plate=mesh(base,new T.CylinderGeometry(2.55,2.82,.14,96),dark,0,.021,0);
  ring(base,2.27,.031,lamp,.099).rotation.x=Math.PI*.5;
  ring(base,1.98,.052,metal,.098).rotation.x=Math.PI*.5;
  combine(base);
  const glow=flare(base,0xff8030,0,y,0,10,.54);
  const band=flare(base,0xffaf59,0,y*2,.26,4,.66);band.scale.set(6,.87,1);
  const lamps=new T.Group();w.root.add(lamps);
  for(const [x,z] of w.sources.slice(2)){
    mesh(lamps,new T.CylinderGeometry(.095,.16,1.38,10),dark,x,.63,z);
    mesh(lamps,new T.CylinderGeometry(.077,.092,.53,10),lamp,x,1.3,z);
    mesh(lamps,new T.CylinderGeometry(.095,.095,.09,10),gold,x,1.61,z);
    mesh(lamps,new T.CylinderGeometry(.32,.44,.24,10),metal,x,.12,z);
    mesh(lamps,new T.CylinderGeometry(.335,.35,.079,10),lamp,x,.22,z);
    flare(lamps,0xff8834,x,1.27,z,3.5,.67);
  }
  combine(lamps);
  w.setLinked=lit=>{
    field.tint.value.setRGB(...(lit?[.06,.8,1]:[1,.33,.07]));
    lamp.color.setRGB(...(lit?[.25,5,6]:[6,2.1,.35]));
    glow.material.color.set(lit?0x3afcff:0xff8030);
    band.material.color.copy(glow.material.color);glow.material.opacity=lit?.93:.54;
  };
}
export function buildWorlds(scene,textures,lake){
  const geo=geology(textures,lake.renderer.userData.mobile),far=geology(textures,true);
  for(const [i,w] of worlds.entries()){
    const field=w.field;
    landscape(scene,geo,lake,w,i+33,true);
    w.ground.color.set([0xb8c1d2,0xd9957c,0x9dcfe2,0xb49dc9,0xf2d4ab][i]);
    if(i===2||i===3)minerals(w,field,i);
    gate(w,field);
  }
  const rng=random(3391);
  const extras=[[-48,16,-62,.54,.35,-.21],[-157,73,-188,.97,.48,.12],
    [55,76,-239,.42,.23,-.19],[136,44,-133,.91,.19,.6],[-21,41,-123,.19,.15,-.55]];
  for(let i=0;i<22;i++){
    const a=tau*rng(),d=210+rng()*155;
    const item=[60+d*Math.cos(a),-70+144*rng(),d*Math.sin(a),.35+1.1*rng(),rng()-.45,rng()-.42];
    if(item[2]<0 && Math.abs(item[0])<-item[2]*.7)continue;
    extras.push(item);
  }
  for(const i of [1,2,3]){
    const w=worlds[i];
    const at=w.localToWorld(new V(i===2?78:-66,23,-112));
    if(worlds.every(p=>p.origin.distanceTo(at)>55) &&
      extras.every(([x,y,z,scale])=>at.distanceTo(new V(x,y,z))>R*(scale+1))){
      extras.push([...at.toArray(),.73,.25,-.19]);
    }
  }
  extras.forEach(([x,y,z,scale,tx,tz],i)=>{
    const rotation=new T.Quaternion().setFromEuler(new T.Euler(tx,0,tz));
    const root=landscape(scene,far,lake,{origin:new V(x,y,z),rotation,rock:worlds[(i+2)%5].rock,
      halo:worlds[(i+2)%5].halo,scale},i+74,false);
    if(i%4===0 || i===1){
      for(const r of [34,35.4,38.2]){
        const g=new T.RingGeometry(r,r+(r===34?.77:.18),160).rotateX(Math.PI/2);
        const m=new T.MeshBasicMaterial({color:0xc7deff,side:T.DoubleSide,transparent:true,opacity:.4,depthWrite:false});
        mesh(root,g,m,0,-4,0,false).rotation.z=-.19;
      }
    }
  });
  const particles=new T.BufferGeometry();
  const data=[];
  for(let i=0;i<680;i++)data.push((rng()-.5)*60,rng()*18-2,(rng()-.5)*60);
  particles.setAttribute('position',new T.Float32BufferAttribute(data,3));
  const motes=new T.Points(particles,new T.PointsMaterial({map:haloTex,color:0xffdaad,size:.14,
    transparent:true,opacity:.9,depthWrite:false,blending:T.AdditiveBlending}));
  scene.add(motes);
  return motes;
}
