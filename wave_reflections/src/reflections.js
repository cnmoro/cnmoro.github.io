import * as T from 'three';
import { R, UP } from './physics.js';

const V=T.Vector3;
const landingNormal=new V(0,0,-1);

// Each disk owns a camera transform, an HDR reflection and a view of the
// static scene from the sun. Reprojection lets distant disks reuse a capture
// even when the player turns the camera.
export class Reflections {
  constructor(renderer,scene){
    this.renderer=renderer;
    this.scene=scene;
    this.surfaces=[];
    this.camera=new T.PerspectiveCamera();
    this.clip=new T.Plane();
    this.frustum=new T.Frustum();
    this.boot={value:new V()};
    this.capturing={value:0};
    this.frame=0;
    this.probes=[];
  }
  resize(width,height){
    this.width=Math.ceil(width*.7);
    this.height=Math.ceil(height*.7);
    for(const s of this.surfaces)s.last=-1;
  }
  register(world,playable,ao){
    const scale=world.scale||1, radius=R*scale;
    const target=new T.WebGLRenderTarget(192,192,{
      type:T.HalfFloatType,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter
    });
    const normal=UP.clone().applyQuaternion(world.rotation);
    const s={world,playable,normal,radius,target,ao,
      bounds:new T.Sphere(world.origin,radius),
      viewProjection:new T.Matrix4(),solarProjection:new T.Matrix4(),
      boot:this.boot,capturing:this.capturing,enabled:{value:0},
      last:-1,eye:new V(),near:false};
    world.reflection=s;
    this.surfaces.push(s);
    return s;
  }
  // Render the entire static system from the light, cropped to each world.
  // Remote hemispheres can eclipse a surface, even out of camera view.
  bakeSun(sunDir){
    const r=this.renderer,scene=this.scene;
    const camera=new T.OrthographicCamera(),background=scene.background;
    const depth=new T.MeshDepthMaterial({side:T.DoubleSide,colorWrite:false});
    const skipped=[];
    scene.traverseVisible(o=>{
      if(o.isPoints||o.isSprite||o.material?.transparent)skipped.push(o);
    });
    for(const o of skipped)o.visible=false;
    scene.background=null;
    scene.overrideMaterial=depth;
    const old=r.getRenderTarget();
    r.shadowMap.autoUpdate=false;
    try{
      for(const s of this.surfaces){
        const size=r.userData.mobile?(s.playable?768:128):(s.playable?1536:256);
        const tex=new T.DepthTexture(size,size,T.UnsignedIntType);
        tex.compareFunction=T.LessEqualCompare;
        tex.minFilter=tex.magFilter=T.LinearFilter;
        s.depth=new T.WebGLRenderTarget(size,size,{depthTexture:tex,format:T.RedFormat});
        const d=s.radius*1.16;
        Object.assign(camera,{left:-d,right:d,top:d,bottom:-d,near:1,far:1150});
        camera.position.copy(s.world.origin).addScaledVector(sunDir,1000);
        camera.lookAt(s.world.origin);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        s.solarProjection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
        r.setRenderTarget(s.depth);
        r.render(scene,camera);
      }
    }finally{
      r.setRenderTarget(old);
      scene.background=background;
      scene.overrideMaterial=null;
      depth.dispose();
      for(const o of skipped)o.visible=true;
    }
  }
  // Local image-based lighting for the suit and the other glossy materials.
  // Capture before assigning any probes so the result is order independent.
  bakeSky(){
    this.capturing.value=1;
    const r=this.renderer;
    r.shadowMap.needsUpdate=true;
    for(const s of this.surfaces){
      if(!s.playable)continue;
      const target=new T.WebGLCubeRenderTarget(128,{type:T.HalfFloatType});
      const camera=new T.CubeCamera(.1,900,target);
      camera.position.copy(s.world.origin).addScaledVector(s.normal,1.7);
      s.world.root.visible=false;
      try{camera.update(r,this.scene);}
      finally{s.world.root.visible=true;}
      s.probe=target.texture;
      this.probes.push(target);
    }
    this.capturing.value=0;
    for(const s of this.surfaces)if(s.probe)this.useSky(s.world.root,s.probe);
  }
  useSky(root,probe){
    root.traverse(o=>{
      if(!o.material?.isMeshStandardMaterial)return;
      o.material.envMap=probe;
      o.material.envMapIntensity=this.scene.environmentIntensity;
    });
  }
  capture(s,cam,near){
    const m=this.camera, n=s.normal, center=s.world.origin;
    const eyeDistance=cam.position.clone().sub(center).dot(n);
    m.position.copy(cam.position).addScaledVector(n,-2*eyeDistance);
    if(near){
      // The camera can be inside the disk's bounds. Mirror its full frustum.
      const f=cam.getWorldDirection(new V()).reflect(n);
      m.up.copy(UP).applyQuaternion(cam.quaternion).reflect(n);
      m.lookAt(m.position.clone().add(f));
      m.projectionMatrix.copy(cam.projectionMatrix);
      s.target.setSize(this.width,this.height);
    }else{
      // Cover the entire remote disk. Rotation of the main camera is irrelevant.
      const d=m.position.distanceTo(center);
      const diameter=Math.min(1,s.radius/d);
      m.fov=T.MathUtils.radToDeg(2*Math.asin(Math.min(.98,diameter*1.04)));
      m.aspect=1;
      m.far=1100;
      m.near=.08;
      m.up.copy(n);
      if(eyeDistance/d>.95)m.up.copy(landingNormal).applyQuaternion(s.world.rotation);
      m.lookAt(center);
      m.updateProjectionMatrix();
      const res=(diameter>.34?640:diameter>.16?384:192)/(this.renderer.userData.mobile?2:1);
      s.target.setSize(res,res);
    }
    m.updateMatrixWorld();
    // Oblique near plane removes geometry on the underside of the mirror.
    // This is important when two planets overlap from the virtual camera.
    this.clip.setFromNormalAndCoplanarPoint(n,center).applyMatrix4(m.matrixWorldInverse);
    const a=this.clip.normal;
    const clip=new T.Vector4(a.x,a.y,a.z,this.clip.constant);
    const e=m.projectionMatrix.elements;
    const q=new T.Vector4((Math.sign(clip.x)+e[8])/e[0],(Math.sign(clip.y)+e[9])/e[5],-1,(1+e[10])/e[14]);
    const divisor=clip.dot(q);
    if(divisor<=.00001){s.enabled.value=0;return;}
    clip.multiplyScalar(2/divisor);
    e[2]=clip.x;e[6]=clip.y;e[10]=clip.z+1;e[14]=clip.w;
    m.projectionMatrixInverse.copy(m.projectionMatrix).invert();
    s.viewProjection.multiplyMatrices(m.projectionMatrix,m.matrixWorldInverse);
    s.world.crust.visible=false;
    try{
      this.renderer.setRenderTarget(s.target);
      this.renderer.render(this.scene,m);
    }finally{s.world.crust.visible=true;}
    s.last=this.frame;
    s.eye.copy(cam.position);
    s.near=near;
    s.enabled.value=1;
  }
  render(cam){
    const r=this.renderer;
    const previous=r.getRenderTarget();
    this.frame++;
    cam.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse));
    const fresh=[],cached=[];
    for(const s of this.surfaces){
      const delta=cam.position.clone().sub(s.world.origin);
      if(delta.dot(s.normal)<=.01||!this.frustum.intersectsSphere(s.bounds)){
        s.enabled.value=0;
        continue;
      }
      const d=delta.length();
      const near=d<s.radius*1.28;
      if(near||s.near!==near||s.last<0||!s.enabled.value){
        fresh.push([s,near]);
      }else{
        const age=this.frame-s.last;
        const movement=s.eye.distanceTo(cam.position)/d;
        s.priority=movement*s.radius/d*100+age*.004;
        if(movement>.0003 || age>=18)cached.push(s);
      }
    }
    cached.sort((a,b)=>b.priority-a.priority);
    // Draw the dynamic shadow map once, shared across every view this frame.
    r.shadowMap.needsUpdate=true;
    this.capturing.value=1;
    try{
      for(const [s,near] of fresh)this.capture(s,cam,near);
      for(const s of cached.slice(0,r.userData.mobile?1:2))this.capture(s,cam,false);
    }finally{
      r.setRenderTarget(previous);
      this.capturing.value=0;
    }
  }
}
