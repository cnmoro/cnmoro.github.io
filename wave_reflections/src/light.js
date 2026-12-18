import * as T from 'three';
import { R } from './physics.js';

export const sunDir=new T.Vector3(-.328,.193,-1).normalize();
const skyShader=`
varying vec3 direction;
uniform vec3 sun;
float hash(vec3 p){
  p=fract(p*vec3(.1031,.11369,.13787));
  p+=dot(p,p.yzx+19.19);
  return fract((p.x+p.y)*p.z);
}
float noise(vec3 p){
  vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float fbm(vec3 p){
  float n=0.,f=.53;
  for(int i=0;i<8;i++){n+=f*noise(p);p=p.yzx*2.03+vec3(1.4,17.,9.2);f*=.498;}
  return n;
}
float stars(vec3 p,float prob){
  vec3 id=floor(p);
  vec3 off=vec3(hash(id+4.),hash(id+42.),hash(id+47.))*.65+.175;
  vec3 q=fract(p)-off;
  return step(prob,hash(id))*exp(-dot(q,q)*19.)*(.2+pow(hash(id+5.),6.)*4.);
}
void main(){
  vec3 d=normalize(direction);
  float s=length(d-sun);
  float h=abs(d.y+.085);
  float c=fbm(d*4.+15.7);
  float n=fbm(d*vec3(4.,10.,4.)+c*2.);
  float dust=fbm(d*18.+n*5.);
  float milky=abs(d.y-.44*d.x-.43+.34*(c-.5));
  float arm=exp(-5.*milky);
  vec3 col=mix(vec3(.002,.004,.016),vec3(.019,.094,.19),arm*c);
  col+=vec3(.12,.19,.38)*arm*pow(1.42*dust,4.);
  col+=vec3(.24,.13,.25)*exp(-milky*12.)*smoothstep(.4,.72,n);
  col+=(stars(d*182.,.973)+.4*stars(d*361.,.966))*vec3(.74,.88,1.05)*smoothstep(.02,.38,h)*(.45+arm);
  float haze=exp(-h*6.25);
  vec3 horizon=mix(vec3(.18,.40,.64),vec3(1.42,.43,.21),exp(-s*s*1.64));
  col+=horizon*haze*(.72+n);
  col+=vec3(.32,.24,.32)*exp(-10.*abs(h-.19))*smoothstep(.39,.76,n);
  col+=vec3(1.,.5,.19)*(.016/(.009+s*s)+.47*exp(-6.*s));
  col+=vec3(1.,.73,.4)*20.*(1.-smoothstep(.032,.035,s));
  gl_FragColor=vec4(col,1.);
}`;
export function illuminate(renderer,scene) {
  const sky=new T.Scene();
  const dome=new T.Mesh(new T.SphereGeometry(5,32,16),new T.ShaderMaterial({
    vertexShader:'varying vec3 direction;void main(){direction=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:skyShader,uniforms:{sun:{value:sunDir}},side:T.BackSide
  }));
  sky.add(dome);
  const env=new T.WebGLCubeRenderTarget(renderer.userData.mobile?512:1024,{type:T.HalfFloatType,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter});
  new T.CubeCamera(.1,10,env).update(renderer,sky);
  dome.geometry.dispose(); dome.material.dispose();
  scene.environment=scene.background=env.texture;
  scene.environmentIntensity=.78;
  scene.fog=new T.FogExp2(0x889cc0,.00335);
  const sun=new T.DirectionalLight(0xffebce,4.9);
  sun.castShadow=true;
  sun.shadow.mapSize.setScalar(renderer.userData.mobile?1024:2048);
  Object.assign(sun.shadow.camera,{left:-30,right:30,top:30,bottom:-30,near:1,far:160});
  sun.shadow.normalBias=.018;
  sun.shadow.bias=-.00008;
  sun.shadow.radius=2;
  scene.add(sun,sun.target,new T.HemisphereLight(0xc4e2ff,0x434553,.12));
  return p=>{sun.position.copy(p).addScaledVector(sunDir,72);sun.target.position.copy(p);};
}

// The same field drives irradiance and the optional signed debug overlay.
// Filtering is on energy and phase current. Filtering signed amplitudes would
// cancel the light itself and averaging a stationary wave in time keeps fringes.
const sampleField=`
vec3 fp=(toLocal*vec4(fWorld,1.)).xyz;
if(dot(fp.xz,fp.xz)<${R*R}. && abs(fp.y)<6.){
  vec2 tc=fp.xz/${R*2}.+.5;
  vec4 power=texture2D(irradianceField,tc);
  vec2 energy=max(power.rg,vec2(0.));
  vec3 N=(toLocal*vec4(inverseTransformDirection(normal,viewMatrix),0.)).xyz;
  vec3 V=normalize((toLocal*vec4(cameraPosition-fWorld,0.)).xyz);
  vec3 L=normalize(vec3(power.b,.18*(energy.x+energy.y)+.00001,power.a));
  float cosine=max(0.,dot(N,L));
  float spec=pow(max(0.,dot(N,normalize(L+V))),mix(85.,8.,roughnessFactor));
  vec3 incoming=lampTint*min(1.65,energy.x*30.)+vec3(.04,.74,1.)*min(2.4,energy.y*23.);
  vec3 response=diffuseColor.rgb*(.16+.84*cosine)+(.065+.17*metalnessFactor)*spec*cosine;
  outgoingLight+=incoming*response*exp(-abs(fp.y)*1.12);
  if(inspection>.5){
    vec4 u=texture2D(waves,tc);
    vec3 spectrum=vec3(.14,.65,1.)*max(0.,-u.x)+vec3(1.,.32,.04)*max(0.,u.x)+vec3(.18,1.,.67)*abs(u.z);
    outgoingLight=mix(outgoingLight,.033*diffuseColor.rgb+spectrum*9.,.93*exp(-abs(fp.y)*1.1));
  }
}
`;
const wet=`
float occlusion=texture2D(groundAO,groundUV).r;
vec3 footOffset=fWorld-boot;
float contact=1.-.83*exp(-5.5*dot(footOffset,footOffset));
if(mirrorEnabled>.5 && capturePass<.5 && fPlane.w>.0 && inspection<.5){
  vec2 uvBase=vMapUv;
  float height=texture2D(relief,uvBase).r;
  float patchiness=texture2D(relief,uvBase*.27+.33).r;
  // Broader pools near the open rim give a clear view of the horizon in
  // reflection. The relief maps break up their edges on the dry interior.
  float shore=smoothstep(.58,.86,length(groundUV-.5)*2.+.32*(.46-patchiness));
  float puddle=smoothstep(.465,.615,1.-(.58*height+.42*patchiness)+shore*.19);
  vec2 offset=texture2D(normalMap,uvBase).rg-.5;
  vec2 planeUV=fPlane.xy/fPlane.w*.5+.5;
  vec2 margin=min(planeUV,1.-planeUV);
  float inBounds=smoothstep(.002,.026,min(margin.x,margin.y));
  float grazing=1.-clamp(dot(normalize(vViewPosition),normalize(vNormal)),0.,1.);
  vec2 distortion=offset*vec2(.011,.046)*mix(1.,.32,puddle);
  vec3 image=texture2D(mirrorImage,clamp(planeUV+distortion,.001,.999),mix(1.7,.05,puddle)).rgb;
  float fresnel=.033+.967*pow(grazing,5.);
  float gloss=(.045+.88*puddle)*fresnel;
  outgoingLight=mix(outgoingLight,image,inBounds*gloss*occlusion);
}
outgoingLight*=contact*mix(.68,1.,occlusion);
`;
const solar=`
uniform highp sampler2DShadow solarDepth;
uniform mat4 solarMatrix;
uniform float pixelSize;
float solarVisibility(vec3 p,vec3 n){
  vec3 c=(solarMatrix*vec4(p+n*pixelSize*1.08,1.)).xyz*.5+.5;
  if(any(lessThan(c,vec3(0.)))||any(greaterThan(c,vec3(1.))))return 1.;
  c.z-=.000018;
  vec2 h=.54/vec2(textureSize(solarDepth,0));
  return .25*(texture(solarDepth,c+vec3(h,0.))+
              texture(solarDepth,c+vec3(-h,0.))+
              texture(solarDepth,c+vec3(h.x,-h.y,0.))+
              texture(solarDepth,c+vec3(-h.x,h.y,0.)));
}
`;

// All static surfaces consult the global sun visibility bake. The normal
// directional shadow map handles moving geometry around the player.
export function illuminated(mat,field,surface=null,relief=null) {
  const ground=!!relief;
  mat.customProgramCacheKey=()=>['lighting',!!field,!!surface,ground].join('-');
  mat.onBeforeCompile=shader=>{
    const u=shader.uniforms;
    if(field)Object.assign(u,{waves:field.view,toLocal:field.local,inspection:field.mode,
      irradianceField:field.light,lampTint:field.tint});
    else u.inspection={value:0};
    if(surface){
      u.solarDepth={value:surface.depth.depthTexture};
      u.solarMatrix={value:surface.solarProjection};
      u.pixelSize={value:2.32*surface.radius/surface.depth.width};
    }
    if(ground)Object.assign(u,{
      boot:surface.boot, mirrorImage:{value:surface.target.texture},
      mirrorVP:{value:surface.viewProjection},relief:{value:relief},
      capturePass:surface.capturing,mirrorEnabled:surface.enabled,groundAO:{value:surface.ao}
    });
    const vars='varying vec3 fWorld;\n'+(ground?'varying vec4 fPlane; varying vec2 groundUV;\n':'');
    shader.vertexShader=vars+'uniform mat4 mirrorVP;\n'+shader.vertexShader.replace('#include <project_vertex>',`
      #include <project_vertex>
      vec4 fw=vec4(transformed,1.);
      #ifdef USE_INSTANCING
        fw=instanceMatrix*fw;
      #endif
      fWorld=(modelMatrix*fw).xyz;
      ${ground?'fPlane=mirrorVP*vec4(fWorld,1.);groundUV=position.xz/'+(2*R)+'.+.5;':''}
    `);
    let fs=shader.fragmentShader;
    if(surface){
      const lights=T.ShaderChunk.lights_fragment_begin.replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        `getDirectionalLightInfo( directionalLight, directLight );
         directLight.color*=solarVisibility(fWorld,inverseTransformDirection(nonPerturbedNormal,viewMatrix));`
      );
      fs=fs.replace('#include <lights_fragment_begin>',lights);
    }
    if(ground){
      fs=fs.replace('#include <aomap_fragment>',`
        #include <aomap_fragment>
        float ambientAccess=texture2D(groundAO,groundUV).r;
        reflectedLight.indirectDiffuse*=ambientAccess;
        reflectedLight.indirectSpecular*=ambientAccess;
      `);
    }
    shader.fragmentShader=vars+(surface?solar:'')+`
      uniform vec3 boot,lampTint;
      uniform mat4 toLocal;
      uniform sampler2D waves,irradianceField,mirrorImage,relief,groundAO;
      uniform float inspection,capturePass,mirrorEnabled;
    `+fs.replace('#include <opaque_fragment>',(field?sampleField:'')+(ground?wet:'')+'\n#include <opaque_fragment>');
  };
  return mat;
}
