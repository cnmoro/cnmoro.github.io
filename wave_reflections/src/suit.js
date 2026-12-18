import * as T from 'three';
import { RoundedBoxGeometry } from '../vendor/RoundedBoxGeometry.js';
import { mesh, combine, flare } from './world.js';
import { illuminated } from './light.js';

const tau=Math.PI*2;
const part=(parent,x=0,y=0,z=0)=>{
  const joint=new T.Group();joint.position.set(x,y,z);parent.add(joint);return joint;
};
const unit=new T.SphereGeometry(1,24,16);
function ball(group,mat,x,y,z,a,b,c){
  const obj=mesh(group,unit,mat,x,y,z);obj.scale.set(a,b,c);return obj;
}
function box(group,mat,x,y,z,w,h,d,r=.02){
  return mesh(group,new RoundedBoxGeometry(w,h,d,2,r),mat,x,y,z);
}
function band(group,mat,y,a,b,h,z=0){
  return mesh(group,new T.CylinderGeometry(a,b,h,28),mat,0,y,z);
}
function tube(group,mat,points,r) {
  mesh(group,new T.TubeGeometry(new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p))),24,r,8),mat);
}
export function suit(scene,field){
  const root=part(scene), body=part(root,0,.9), chest=part(body);
  const mat=(color,m=0,r=.5)=>illuminated(new T.MeshStandardMaterial({color,metalness:m,roughness:r}),field);
  const bone=mat(0xeee9db,.16,.34), kevlar=mat(0x27303a,.26,.64), rubber=mat(0x11191f,.08,.73);
  const foil=mat(0xef611b,.42,.34), metal=mat(0x83929a,.83,.22), glass=mat(0x986033,.84,.085);
  const blue=new T.MeshBasicMaterial({color:new T.Color(.11,3.5,4.8)});
  const white=new T.MeshBasicMaterial({color:new T.Color(3,2.53,1.7)});
  const legs=[],arms=[],jets=[];
  ball(body,kevlar,0,0,0,.239,.177,.16);
  ball(chest,bone,0,.285,0,.263,.328,.177);
  box(chest,bone,0,.36,-.06,.44,.29,.29,.095);
  box(chest,rubber,0,.11,0,.463,.114,.339,.035);
  box(chest,foil,0,.15,-.158,.309,.038,.056);
  box(chest,metal,0,.33,-.194,.28,.18,.061,.026);
  box(chest,kevlar,0,.34,-.227,.233,.11,.032);
  box(chest,blue,0,.357,-.245,.144,.022,.006);
  band(chest,rubber,.542,.205,.228,.116);
  band(chest,metal,.583,.222,.221,.046);
  band(chest,foil,.523,.221,.222,.022);
  const helmet=part(chest,0,.786,-.018);
  ball(helmet,bone,0,0,0,.244,.248,.24);
  ball(helmet,rubber,0,-.012,-.07,.259,.218,.231);
  ball(helmet,glass,0,-.015,-.089,.253,.204,.225);
  box(helmet,rubber,0,-.072,.212,.278,.059,.043);
  box(helmet,metal,0,-.072,.237,.166,.032,.012);
  for(let i=-1;i<=1;i++)box(helmet,blue,.041*i,-.072,.245,.02,.012,.006);
  // Backpack with a radiating instrument, top rail, armored tanks and seals.
  box(chest,rubber,0,.306,.189,.398,.53,.208,.056);
  box(chest,bone,0,.302,.255,.383,.497,.184,.051);
  box(chest,kevlar,0,.326,.349,.292,.345,.034,.029);
  box(chest,foil,0,.504,.341,.31,.042,.029);
  box(chest,metal,0,.113,.344,.283,.048,.025);
  for(let i=0;i<5;i++)box(chest,rubber,0,.20+i*.018,.369,.203,.008,.009);
  const dial=new T.TorusGeometry(.072,.011,8,36,tau*.82);
  mesh(chest,dial,blue,0,.378,.374).rotation.z=-1.0;
  box(chest,blue,0,.38,.375,.024,.024,.009);
  box(chest,metal,-.142,.651,.222,.016,.28,.016);
  box(chest,rubber,-.142,.789,.222,.027,.063,.027);
  box(chest,white,-.142,.823,.222,.02,.009,.02);
  for(const s of [-1,1]){
    box(helmet,kevlar,.239*s,-.028,.018,.056,.153,.142,.024);
    box(helmet,bone,.262*s,-.021,.012,.034,.11,.102);
    box(helmet,foil,.28*s,-.021,.012,.012,.026,.064);
    tube(helmet,foil,[[s*.106,-.015,.217],[s*.109,.107,.186],[s*.112,.21,.054],[s*.112,.191,-.091]],.013);
    box(chest,kevlar,s*.204,.312,.22,.101,.407,.147,.039);
    box(chest,foil,s*.216,.321,.249,.088,.292,.132,.039);
    box(chest,bone,s*.217,.386,.258,.092,.059,.13,.011);
    box(chest,blue,s*.213,.216,.317,.036,.017,.024);
    tube(chest,rubber,[[.171*s,.224,.264],[.282*s,.133,.237],[.27*s,.079,.086],[.21*s,.136,-.061]],.024);
    jets.push(flare(chest,0x62efff,.205*s,.044,.24,.49,0));
    const upper=part(chest,.289*s,.427), lower=part(upper,0,-.327,0);
    arms.push({upper,lower,s});
    upper.rotation.z=.115*s;
    ball(upper,kevlar,0,-.146,0,.099,.221,.109);
    ball(upper,bone,0,-.034,0,.126,.134,.132);
    band(upper,foil,-.104,.115,.111,.059);
    band(upper,bone,-.185,.109,.091,.107);
    box(upper,rubber,.097*s,-.17,0,.021,.072,.094,.009);
    box(upper,white,.11*s,-.169,0,.01,.01,.063);
    ball(lower,kevlar,0,0,0,.087,.089,.09);
    band(lower,bone,-.124,.098,.075,.203);
    band(lower,rubber,-.215,.082,.08,.052);
    band(lower,foil,-.226,.081,.081,.017);
    ball(lower,kevlar,0,-.298,-.007,.071,.111,.069);
    ball(lower,rubber,-.042*s,-.279,-.061,.036,.064,.038);
    box(lower,bone,.057*s,-.29,.003,.029,.076,.091,.012);
    const thigh=part(body,s*.135,-.008), shin=part(thigh,0,-.412,0);
    legs.push({thigh,shin,s});
    ball(thigh,kevlar,0,-.195,0,.124,.27,.141);
    band(thigh,bone,-.214,.129,.112,.227);
    band(thigh,rubber,-.209,.131,.131,.04);
    box(thigh,bone,.108*s,-.212,.022,.087,.186,.182,.026);
    box(thigh,foil,.149*s,-.225,.022,.013,.024,.134);
    ball(shin,rubber,0,-.003,0,.108,.121,.11);
    box(shin,bone,0,0,-.075,.184,.163,.104,.044);
    band(shin,bone,-.194,.106,.085,.234);
    band(shin,foil,-.133,.109,.105,.063);
    band(shin,kevlar,-.318,.095,.101,.104);
    box(shin,kevlar,0,-.392,-.055,.19,.151,.307,.045);
    box(shin,bone,0,-.386,-.111,.193,.106,.208,.036);
    box(shin,rubber,0,-.452,-.055,.199,.05,.329,.014);
    box(shin,metal,0,-.382,.091,.138,.042,.027);
    [upper,lower,thigh,shin].forEach(combine);
  }
  combine(helmet);combine(chest);combine(body);
  flare(chest,0x28caff,0,.38,.403,.51,.3);
  let stride=0,weight=0;
  function animate(time,dt,speed,air,flight){
    const gait=Math.min(speed/5.5,1);
    weight=T.MathUtils.damp(weight,gait,14,dt);
    stride+=dt*(6+speed*.89);
    const phase=Math.sin(stride);
    body.position.y=.9+weight*.046*Math.abs(phase)+.005*Math.sin(time*2.2);
    chest.rotation.x=-weight*.19-(flight?.34:0);
    chest.rotation.y=-phase*weight*.096;
    helmet.rotation.y=Math.sin(time*.8)*.105;
    for(const {thigh,shin,s} of legs){
      thigh.rotation.x=air?.27+s*.52:.11+s*phase*.66*weight;
      shin.rotation.x=air?-.89:-.17-weight*Math.max(0,.2+Math.cos(stride)*s)*.96;
    }
    for(const {upper,lower,s} of arms){
      upper.rotation.x=air?-.4:-.14-s*phase*.59*weight;
      upper.rotation.z=s*(air?.95:.115+.05*weight);
      lower.rotation.x=air?.18:.35+.71*weight;
    }
    for(const jet of jets)jet.material.opacity=flight?.96:0;
  }
  return {root,animate};
}
