import * as T from '../vendor/three.module.min.js';
export const UP = new T.Vector3(0,1,0);
export const R = 26, spawnZ = 12;
export const worlds = [
  // Name, local gravity (g), geographic center, tilt, heading, strata, halo, gate.
  ['Vesper', 0.72, [0,0,0], [0,0], 0, 0x8195aa, 0xffad6c, [0,-8]],
  ['Cinder', 1.18, [44,17,-91], [.28,.16], -1.02, 0xd2825d, 0xff7845, [6,-11]],
  ['Halcyon', 0.38, [132,2,-94], [-.1,.28], -2.36, 0x7bc6cd, 0x48ebef, [-8,-9]],
  ['Orison', 0.94, [163,18,7], [-.23,.14], -3.5, 0xb394b5, 0xc6a2ff, [7,-13]],
  ['Nacre', 0.51, [71,8,70], [-.3,-.14], -5.33, 0xe8dbbd, 0x9eeaff, [-4,-10]],
].map(([name,g,center,[tx,tz],yaw,rock,halo,[x,z]],i) => {
  const rotation = new T.Quaternion().setFromEuler(new T.Euler(tx,0,tz))
    .multiply(new T.Quaternion().setFromAxisAngle(UP,yaw));
  const normal = UP.clone().applyQuaternion(rotation);
  const origin = new T.Vector3(...center);
  const gate = new T.Vector3(x,0,z);
  const obstacles = [[-5,6,1.32],[6.6,3,1.8],[-9,-2,2.5],[11,-4,1.72],[-14,9,2.6],
    [13,13,2],[-17,-9,2.1],[15,-12,2.45],[-6,-16,2.2],[5,-18,1.85],[18,1,2],[-6,19,1.6]];
  if(i) {
    obstacles[0] = [i%2 ? -2 : 3, 4, 1.6];
    obstacles[1] = [i%2 ? 6 : -6, -2, 2.4];
    obstacles[2] = [i%2 ? -8 : 9,-5,2.2];
    obstacles[3] = [i%2 ? 13 : -13, 4,1.7];
    obstacles[8] = [i%2 ? -6 : 4,-16,2.2];
    obstacles[9] = [i%2 ? 1 : -10,-19,1.6];
  }
  return { name, g, origin, rotation, normal, rock, halo, gate, obstacles,
    sources: [[x-2.32,z],[x+2.32,z],[-4.4,1.3],[4.35,8]],
    localToWorld: v => v.clone().applyQuaternion(rotation).add(origin),
    gravity: normal.clone().multiplyScalar(-9.81*g) };
});

export function random(seed) {
  return () => { seed = Math.imul(seed,1664525) + 1013904223 | 0; return (seed>>>0) / 4294967296; };
}
export class Walker {
  constructor() { this.pos = new T.Vector3(); this.vel = new T.Vector3(); this.reset(); }
  reset() {
    this.pos.set(0,0,spawnZ); this.vel.set(0,0,0);
    this.heading = 0; this.grounded = true;
  }
  jump() {
    if(!this.grounded) return false;
    this.vel.y = 4.25;
    this.grounded = false;
    return true;
  }
  step(dt,world,move,run) {
    const {pos:p,vel:v} = this;
    const factor = 1-Math.exp(-(this.grounded?16:4)*dt);
    const speed = run ? 8.9 : 5.5;
    v.x += (move.x*speed-v.x)*factor;
    v.z += (move.z*speed-v.z)*factor;
    if(move.lengthSq() > .01) {
      const a = Math.atan2(-move.x,-move.z)-this.heading;
      this.heading += Math.atan2(Math.sin(a),Math.cos(a))*factor;
    }
    v.y -= 9.81*world.g*dt;
    p.addScaledVector(v,dt);
    this.grounded = p.y<=0 && Math.hypot(p.x,p.z) <= R-.12;
    if(this.grounded) p.y=v.y=0;
    for(const [x,z,r] of world.obstacles) {
      const dx=p.x-x, dz=p.z-z, d=Math.hypot(dx,dz);
      if(d>=r+.32 || p.y>r*2.25) continue;
      const nx=d ? dx/d : 1, nz=d ? dz/d : 0;
      p.x=x+nx*(r+.32); p.z=z+nz*(r+.32);
      const inward=Math.min(0,nx*v.x+nz*v.z);
      v.x-=nx*inward; v.z-=nz*inward;
    }
    return p.y > -7;
  }
}

// A guided transfer in global space. The flight thrust compensates for the
// different downs at either end. Gravity bows the curve towards each disk.
export function transfer(from,to,start,t) {
  const u = 1-t;
  const a=from.localToWorld(start), b=to.localToWorld(new T.Vector3(0,0,spawnZ));
  const liftA=from.normal.clone().multiplyScalar(46).addScaledVector(from.gravity,1.05);
  const liftB=to.normal.clone().multiplyScalar(45).addScaledVector(to.gravity,1.05);
  return a.lerp(b,t*t*(3-2*t)).addScaledVector(liftA,3*u*u*t).addScaledVector(liftB,3*t*t*u);
}
