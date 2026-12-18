import * as T from 'three';
import { R } from './physics.js';

export const SIZE = 384;
const span = R*2;
const vertexShader = `
varying vec2 st;
void main(){st=uv; gl_Position=vec4(position.xy,0.,1.);}`;

// The red/green and blue/alpha pairs are two independent complex fields.
// A fixed-zero boundary on rock footprints reflects the signed amplitude.
// The disk edge instead has a graded sponge to approximate an open boundary.
const stepShader = `
varying vec2 st;
uniform sampler2D now, before, domainMap;
uniform vec2 carrier,shifted,probe,point;
void main(){
  ivec2 i=ivec2(gl_FragCoord.xy);
  vec4 map=texelFetch(domainMap,i,0);
  if(map.a<.5){gl_FragColor=vec4(0.);return;}
  vec4 u=texelFetch(now,i,0);
  vec4 lap=texelFetchOffset(now,i,0,ivec2(1,0))+texelFetchOffset(now,i,0,ivec2(-1,0))
          +texelFetchOffset(now,i,0,ivec2(0,1))+texelFetchOffset(now,i,0,ivec2(0,-1))-4.*u;
  float loss=.0018+.28*map.g;
  vec4 next=(2.*u-(1.-loss)*texelFetch(before,i,0)+.4489*lap)/(1.+loss);
  vec2 q=gl_FragCoord.xy-point;
  next+=vec4(map.r*carrier+map.b*shifted,exp(-.31*dot(q,q))*probe);
  gl_FragColor=next;
}`;

// Reference renderer. Estimate incoming 2D radiance by tracing uniformly
// stratified directions. Each ray hits its nearest disk and can reflect twice.
// All sources have radius 0.24 m. No BVH is built for this small scene.
const rayShader = `
varying vec2 st;
uniform vec3 rocks[12];
uniform vec2 sources[4];
uniform sampler2D domainMap;
uniform int samples;
uniform float seed;
float hit(vec2 p, vec2 d, vec2 center, float r) {
  vec2 delta=center-p;
  float proj=dot(delta,d), h=r*r-dot(delta,delta)+proj*proj;
  if(h<0. || proj<=0.)return 1e3;
  return max(.0001,proj-sqrt(h));
}
float trace(vec2 p,vec2 d) {
  float weight=1.;
  for(int bounce=0;bounce<=2;bounce++) {
    float t=1e3;
    int idx=-1;
    for(int j=0;j<12;j++){
      float h=hit(p,d,rocks[j].xy,rocks[j].z);
      if(h<t){idx=j;t=h;}
    }
    float lamp=1e3;
    for(int j=0;j<4;j++)lamp=min(lamp,hit(p,d,sources[j],.24));
    if(lamp<t)return weight*exp(-.04*lamp);
    if(idx<0)break;
    p+=d*t;
    vec2 n=normalize(p-rocks[idx].xy);
    d=reflect(d,n);
    p+=n*.001;
    weight*=.9*exp(-.04*t);
  }
  return 0.;
}
void main(){
  if(texture2D(domainMap,st).a<.5){gl_FragColor=vec4(0.);return;}
  vec2 p=(st-.5)*${span}.;
  float energy=0.;
  float jitter=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))+seed));
  float a=6.2831853/float(samples);
  vec2 d=vec2(cos(jitter*a),sin(jitter*a));
  mat2 rot=mat2(cos(a),sin(a),-sin(a),cos(a));
  for(int i=0;i<samples;i++){energy+=trace(p,d);d=rot*d;}
  gl_FragColor=vec4(sqrt(energy/float(samples)*.14),0.,0.,0.);
}`;

// Integrate *power*, never the signed fields, over a finite aperture. Collapse
// each 4x4 block to lamp power, probe power, and the two components of phase
// current. The unfiltered complex samples stay available to the receiver.
const meterShader = `
uniform sampler2D rawField;
void main(){
  ivec2 i=ivec2(gl_FragCoord.xy)*4;
  vec2 energy=vec2(0.), flux=vec2(0.);
  for(int y=0;y<4;y++)for(int x=0;x<4;x++){
    ivec2 p=i+ivec2(x,y);
    vec4 u=texelFetch(rawField,p,0);
    energy+=vec2(dot(u.xy,u.xy),dot(u.zw,u.zw));
    vec4 q=vec4(-u.y,u.x,-u.w,u.z);
    if(x<3)flux.x+=dot(q,texelFetchOffset(rawField,p,0,ivec2(1,0)));
    if(y<3)flux.y+=dot(q,texelFetchOffset(rawField,p,0,ivec2(0,1)));
  }
  gl_FragColor=vec4(energy/16.,flux/12.);
}`;

// A normalized, separable Gaussian. Width follows wavelength, so increasing
// the lab slider doesn't bring back bright fringes in normal lighting.
const integrateShader = `
uniform sampler2D aperture;
uniform vec2 direction;
varying vec2 st;
void main(){
  vec4 s=texture2D(aperture,st);
  float total=1.;
  for(int i=1;i<=9;i++){
    float k=float(i), weight=exp(-.5*k*k/9.);
    vec2 d=direction*k;
    s+=weight*(texture2D(aperture,st+d)+texture2D(aperture,st-d));
    total+=2.*weight;
  }
  gl_FragColor=s/total;
}`;

export class Field {
  constructor(renderer) {
    this.r=renderer;
    this.camera=new T.Camera();
    this.uniforms={
      now:{value:null}, before:{value:null}, domainMap:{value:null},
      shifted:{value:new T.Vector2()},point:{value:new T.Vector2(-100,-100)}, carrier:{value:new T.Vector2()},
      probe:{value:new T.Vector2()}, sources:{value:[]}, rocks:{value:[]},
      samples:{value:64},seed:{value:0}
    };
    this.view={value:null};
    this.local={value:new T.Matrix4()};
    const shader=fragmentShader=>new T.ShaderMaterial({vertexShader,fragmentShader,uniforms:this.uniforms,depthTest:false,depthWrite:false});
    this.wave=shader(stepShader);
    this.rays=shader(rayShader);
    this.uniforms.rawField=this.view;
    this.uniforms.aperture={value:null};
    this.uniforms.direction={value:new T.Vector2()};
    this.meter=shader(meterShader);
    this.integrate=shader(integrateShader);
    this.filtered=Array.from({length:2},()=>new T.WebGLRenderTarget(SIZE/4,SIZE/4,{
      depthBuffer:false,type:T.HalfFloatType,minFilter:T.LinearFilter,magFilter:T.LinearFilter
    }));
    this.light={value:this.filtered[0].texture};
    this.tint={value:new T.Color(1,.33,.07)};
    this.quad=new T.Mesh(new T.PlaneGeometry(2,2),this.wave);
    this.quad.frustumCulled=false;
    this.buffers=Array.from({length:4},()=>new T.WebGLRenderTarget(SIZE,SIZE,{
      depthBuffer:false,type:T.HalfFloatType,minFilter:T.LinearFilter,magFilter:T.LinearFilter
    }));
    this.index=0;
    this.period=12;
    this.phaseLag=0;
    this.phase=0;
    this.pulseAge=Infinity;
    this.mode={value:0};
  }
  bind(world) {
    this.world=world;
    this.local.value.compose(world.origin,world.rotation,new T.Vector3(1,1,1)).invert();
    const u=this.uniforms;
    u.rocks.value=world.obstacles.map(o=>new T.Vector3(...o));
    u.sources.value=world.sources.map(o=>new T.Vector2(...o));
    const map=new Uint8Array(SIZE*SIZE*4);
    for(let j=1;j<SIZE-1;j++) for(let i=1;i<SIZE-1;i++){
      const x=(i+.5-SIZE/2)*span/SIZE, z=(j+.5-SIZE/2)*span/SIZE;
      const radius=Math.hypot(x,z);
      if(radius>=R || world.obstacles.some(([a,b,r])=>(x-a)**2+(z-b)**2<r*r))continue;
      const id=(j*SIZE+i)*4;
      for(const [a,b] of world.sources){
        const weight=Math.exp(-.31*((x-a)**2+(z-b)**2)*(SIZE/span)**2);
        map[id+(a>world.gate.x && b===world.gate.z ? 2 : 0)]+=Math.round(weight*255);
      }
      map[id+1]=Math.round(Math.max(0,(radius-R+3)/3)**2*255);
      map[id+3]=255;
    }
    u.domainMap.value?.dispose();
    u.domainMap.value=new T.DataTexture(map,SIZE,SIZE);
    u.domainMap.value.needsUpdate=true;
    this.reset();
  }
  reset(){
    const r=this.r, old=r.getRenderTarget();
    const color=r.getClearColor(new T.Color()), alpha=r.getClearAlpha();
    r.setClearColor(0,0);
    for(const b of this.buffers){r.setRenderTarget(b);r.clear();}
    r.setClearColor(color,alpha);
    r.setRenderTarget(old);
    this.view.value=this.buffers[this.index].texture;
    this.pulseAge=Infinity;
    this.phase=0;
  }
  pulse(pos){
    this.uniforms.point.value.set(pos.x,pos.z).multiplyScalar(SIZE/span).addScalar(SIZE/2);
    this.pulseAge=0;
  }
  advance(count=3){
    const u=this.uniforms, r=this.r, old=r.getRenderTarget();
    this.quad.material=this.wave;
    for(let s=0;s<count;s++){
      this.phase=(this.phase+2*Math.PI*.67/this.period)%(2*Math.PI);
      const amp=this.pulseAge<50 ? .33*Math.sin(Math.PI*this.pulseAge/50)**2 : 0;
      u.carrier.value.set(Math.cos(this.phase),Math.sin(this.phase)).multiplyScalar(.078);
      u.shifted.value.set(Math.cos(this.phase+this.phaseLag),Math.sin(this.phase+this.phaseLag)).multiplyScalar(.078);
      u.probe.value.set(Math.cos(this.phase),Math.sin(this.phase)).multiplyScalar(amp);
      this.pulseAge++;
      u.now.value=this.buffers[this.index].texture;
      u.before.value=this.buffers[(this.index+2)%3].texture;
      this.index=(this.index+1)%3;
      const target=this.buffers[this.index];
      r.setRenderTarget(target);
      r.render(this.quad,this.camera);
      this.view.value=target.texture;
    }
    r.setRenderTarget(old);
  }
  resolve() {
    const r=this.r, old=r.getRenderTarget(), u=this.uniforms;
    const [a,b]=this.filtered;
    const delta=Math.max(.76,this.period/14)/(SIZE/4);
    this.quad.material=this.meter;
    r.setRenderTarget(a);
    r.render(this.quad,this.camera);
    this.quad.material=this.integrate;
    u.aperture.value=a.texture;
    u.direction.value.set(delta,0);
    r.setRenderTarget(b);
    r.render(this.quad,this.camera);
    u.aperture.value=b.texture;
    u.direction.value.set(0,delta);
    r.setRenderTarget(a);
    r.render(this.quad,this.camera);
    r.setRenderTarget(old);
  }
  trace(samples) {
    const r=this.r, old=r.getRenderTarget();
    this.quad.material=this.rays;
    this.uniforms.samples.value=samples;
    this.uniforms.seed.value=(this.uniforms.seed.value+.61803399)%1;
    r.setRenderTarget(this.buffers[3]);
    r.render(this.quad,this.camera);
    this.view.value=this.buffers[3].texture;
    r.setRenderTarget(old);
  }
  // Transmit only the differential phase across the two receiver strips.
  // Conjugating the first phasor removes the common carrier phase. The next
  // world's emitter pair can reproduce this lag without a second simulation.
  receiverLag(x,z) {
    const pixels=new Uint16Array(7*3*4);
    this.r.readRenderTargetPixels(this.buffers[this.index],
      Math.floor((x/span+.5)*SIZE)-3,Math.floor((z/span+.5)*SIZE)-1,7,3,pixels);
    let re=0,im=0;
    const f=T.DataUtils.fromHalfFloat;
    for(let row=0;row<3;row++){
      const l=row*28+2,r=l+24;
      const a=f(pixels[l]),b=f(pixels[l+1]),c=f(pixels[r]),d=f(pixels[r+1]);
      re+=a*c+b*d;im+=a*d-b*c;
    }
    return Math.hypot(re,im)>1e-8?Math.atan2(im,re):0;
  }
  read(x,z,channel=2){
    const pixels=new Uint16Array(4*3*3);
    this.r.readRenderTargetPixels(this.buffers[this.index],
      Math.floor((x/span+.5)*SIZE)-1,Math.floor((z/span+.5)*SIZE)-1,3,3,pixels);
    let e=0;
    for(let i=channel;i<pixels.length;i+=4) e+=T.DataUtils.fromHalfFloat(pixels[i])**2+T.DataUtils.fromHalfFloat(pixels[i+1])**2;
    return e/9;
  }
}

// WebGL timestamp queries. Keep the query batches short, wait outside the
// measured region and reject disjoint samples. Fallback fences via readPixels.
export function timing(renderer) {
  const gl=renderer.getContext(), ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const gpu=gl.getExtension('WEBGL_debug_renderer_info');
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const fence=()=>gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
  async function time(fn,count){
    if(!ext){
      fence();const start=performance.now();
      for(let i=0;i<count;i++) fn();
      fence();return (performance.now()-start)/count;
    }
    const q=gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT,q);
    for(let i=0;i<count;i++) fn();
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    gl.flush();
    for(let i=0;i<180;i++) {
      await frame();
      if(gl.getParameter(ext.GPU_DISJOINT_EXT))break;
      if(gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE)){
        const ms=gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6/count;
        gl.deleteQuery(q);return ms;
      }
    }
    gl.deleteQuery(q);
    throw Error('GPU timing unavailable. Try again in the foreground.');
  }
  return { time,frame,ext,gpu,gl };
}

export async function benchmark(field, draw, progress) {
  const {time,frame,ext,gpu,gl}=timing(field.r);
  const tests={
    propagation: [()=>field.advance(3),16],
    wave: [()=>{field.advance(3);field.resolve();},12],
    rays1:[()=>{field.trace(1);field.resolve();},12],
    rays8:[()=>{field.trace(8);field.resolve();},5],
    rays64:[()=>{field.trace(64);field.resolve();},1],
    frameWave:[()=>{field.advance(3);draw();},1],
    frameRays:[()=>{field.trace(64);draw();},1]
  };
  const result={device:gpu?gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),
    timer:ext?'GPU timer':'CPU + readback',resolution:[gl.drawingBufferWidth,gl.drawingBufferHeight],grid:SIZE,world:field.world.name};
  const raw={};
  for(const [name,[fn]] of Object.entries(tests)){fn();raw[name]=[];}
  await frame();
  for(let round=0;round<9;round++){
    progress(round);
    const order=Object.keys(tests);
    if(round%2)order.reverse();
    for(const name of order) raw[name].push(await time(...tests[name]));
  }
  for(const [k,a] of Object.entries(raw))result[k]=[...a].sort((a,b)=>a-b)[4];
  result.firstCrossing=await time(()=>{field.reset();field.advance(Math.ceil(SIZE/.67));},1);
  result.speedup=result.rays64/result.wave;
  result.frameSpeedup=result.frameRays/result.frameWave;
  result.samplesMs=raw;
  return result;
}
