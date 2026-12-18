// This optional renderer is imported only when a full 3D comparison is requested.
import * as T from 'three';
import { WebGLPathTracer, CubeToEquirectGenerator } from '../vendor/trace.js';
import { timing } from './field.js';

// The reference needs world-space, static triangles and PBR materials.
// Expand each instance with its per-instance color, sharing geometry where possible.
function snapshot(renderer,scene) {
  scene.updateMatrixWorld(true);
  const copy=new T.Scene(), emitters=new Map(), pbr=new Map();
  copy.environment=copy.background=new CubeToEquirectGenerator(renderer).generate(scene.environment,2048,1024);
  copy.environmentIntensity=scene.environmentIntensity;
  scene.traverseVisible(obj=>{
    if(obj.isDirectionalLight){
      const light=obj.clone();
      copy.add(light,light.target);
    }
    if(!obj.isMesh||obj.material.isShaderMaterial)return;
    let mat=obj.material;
    // The tracer sees the actual surrounding triangles. A local raster
    // environment capture would duplicate them and isn't a 2D material map.
    if(mat.envMap){
      if(!pbr.has(mat)){
        const clone=mat.clone();
        clone.envMap=null;
        pbr.set(mat,clone);
      }
      mat=pbr.get(mat);
    }
    if(mat.isMeshBasicMaterial){
      if(!emitters.has(mat))emitters.set(mat,new T.MeshStandardMaterial({
        color:0x181818,emissive:mat.color,side:mat.side,transparent:mat.transparent,opacity:mat.opacity
      }));
      mat=emitters.get(mat);
    }
    if(obj.isInstancedMesh){
      const m=new T.Matrix4(),color=new T.Color();
      const buckets=new Map();
      for(let i=0;i<obj.count;i++){
        obj.getMatrixAt(i,m);
        if(obj.instanceColor)obj.getColorAt(i,color);
        else color.setScalar(1);
        // The stone instances have scalar brightness variation.
        const level=Math.round(color.r*64);
        if(!buckets.has(level)){
          const g=obj.geometry.clone(), c=g.attributes.color;
          for(let j=0;j<c.count;j++)c.setXYZ(j,c.getX(j)*level/64,c.getY(j)*level/64,c.getZ(j)*level/64);
          buckets.set(level,g);
        }
        const stone=new T.Mesh(buckets.get(level),mat);
        stone.matrixAutoUpdate=false;
        stone.matrix.multiplyMatrices(obj.matrixWorld,m);
        copy.add(stone);
      }
    }else{
      const frozen=new T.Mesh(obj.geometry,mat);
      frozen.matrixAutoUpdate=false;
      frozen.matrix.copy(obj.matrixWorld);
      copy.add(frozen);
    }
  });
  return copy;
}
export async function compare(renderer,scene,camera,field,draw,progress){
  const {time,frame,gl,ext,gpu}=timing(renderer);
  const pt=new WebGLPathTracer(renderer);
  // Avoid racing multiple speculative asynchronous programs while defines change.
  // Compile the final variant once during the untimed warm-up.
  for(const pass of [pt._pathTracer,pt._lowResPathTracer]){
    pass.material.removeEventListener('recompilation',pass._compileFunction);
  }
  let copy;
  try {
    progress('Preparing the triangle geometry…');
    await frame();
    const t=performance.now();
    copy=snapshot(renderer,scene);
    pt.tiles.set(1,1);
    pt.bounces=3;
    pt.renderDelay=pt.fadeDuration=0;
    pt.minSamples=1;
    pt.rasterizeScene=false;
    pt.textureSize.set(2048,2048);
    pt._generator.bvhOptions.maxLeafTris=5;
    const {geometry}=pt.setScene(copy,camera);
    const triangles=geometry.index.count/3;
    const buildMs=performance.now()-t;
    const renderPath=()=>{
      const s=pt.samples;
      pt.renderSample();
      if(pt.samples!==s+1)throw Error('The path tracer skipped a sample. Try again.');
    };
    const renderGame=()=>{field.advance(3);draw();};
    progress('Compiling the 3D path tracer…');
    for(let i=0;i<600 && pt.samples<2;i++){
      await frame();
      pt.renderSample();
    }
    if(pt.samples<2)throw Error('Path-tracing shader did not start.');
    const game=[], path=[];
    for(let i=0;i<9;i++){
      progress('Tracing the scene · '+(i+1)+' / 9');
      // Each group renders one new sample per pixel, including the display pass.
      if(i%2===0)game.push(await time(renderGame,1));
      path.push(await time(renderPath,1));
      if(i%2===1)game.push(await time(renderGame,1));
    }
    // Preserve the accumulated reference for visual inspection before restoring play.
    renderPath();
    const preview=renderer.domElement.toDataURL('image/jpeg',.94);
    const median=a=>[...a].sort((a,b)=>a-b)[4];
    const gameMs=median(game),pathMs=median(path);
    if(!(gameMs>0&&pathMs>0))throw Error('Insufficient timer precision.');
    return {preview,measurement:{
      world:field.world.name,triangles,buildMs,samples:pt.samples,bounces:pt.bounces,
      device:gpu?gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),
      timer:ext?'GPU timer':'CPU + readback',resolution:[gl.drawingBufferWidth,gl.drawingBufferHeight],
      gameMs,pathMs,speedup:pathMs/gameMs,samplesMs:{game,path}
    }};
  }finally{
    // Release the BVH and render textures immediately, including repeated runs.
    const material=pt._pathTracer.material;
    for(const {value} of Object.values(material.uniforms))value?.dispose?.();
    material.dispose();
    pt._lowResPathTracer.dispose();
    pt.dispose();
    copy?.environment?.dispose();
    draw();
  }
}
