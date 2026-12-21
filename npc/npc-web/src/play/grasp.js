import * as THREE from 'three';
import { PALM_DEPTH } from '../avatar/bodyProfile.js';

export const vec = (x=0,y=0,z=0) => new THREE.Vector3(x,y,z);
const up = vec(0,1,0);
import {PROPS} from './objectCatalog.js';
export {PROPS};

export function describeProp(type, scale, giver = 'npc', side = 'right', dimensions={}) {
  if (!Object.hasOwn(PROPS,type) || !Number.isFinite(scale) || scale < 0.8 || scale > 1.2) return null;
  const p={...PROPS[type],...dimensions};
  if(![p.width,p.height,p.depth,...(type==='cup'?[p.handle]:[])].every(n=>Number.isFinite(n)&&n>0))return null;
  const handleSign = (side === 'right' ? -1 : 1) * (giver === 'npc' ? 1 : -1);
  const width = p.width*scale;
  return { type, name:p.name, scale, width, height:p.height*scale, depth:p.depth*scale,
    handleX: (p.handle ?? 0)*handleSign*scale, hands:width>0.16 ? 2 : 1, side };
}

// 按物体中心、宽度和抓握部位分配接触点。双方从各自一侧靠近，盒子的两组手前后错开。
export function grips(prop, actor, shared = false) {
  const dir = actor === 'npc' ? 1 : -1;
  return (prop.hands === 2 ? ['left','right'] : [prop.side]).map(side=>{
    const sign = dir * (side === 'right' ? -1 : 1);
    const handle = prop.type === 'cup' && prop.handleX*sign>0;
    const radius = handle ? Math.abs(prop.handleX)+0.007*prop.scale : prop.width/2;
    const depth = shared ? prop.depth * (prop.hands===2 ? 0.30 : 0.16) : 0;
    const grip = prop.hands===2 ? 0.17 : handle ? 0.94 : THREE.MathUtils.clamp(1.28-prop.width*7,0.42,0.91);
    return { side, shape:prop.type, width:prop.width, kind:prop.hands===2 ? '侧托' : handle ? '杯把' : prop.type==='cup' ? '杯身' : '包握',
      offset:vec(sign*radius,0,-dir*depth), normal:vec(-sign,0,0), along:vec(0,0,dir), grip };
  });
}

export function socialGrip(kind, actor, side) {
  const dir = actor === 'npc' ? 1 : -1;
  const shake = kind==='shake';
  return { side, offset:vec(), normal:shake ? vec((side==='right'?1:-1)*dir,0,0) : vec(0,0,dir),
    along:shake ? vec(0,0,dir) : up.clone(), grip:shake ? 0.60 : 0 };
}

export function measureGrips(rig, contacts, center) {
  const actual = contacts.map(c=>rig.readPalm(c.side));
  if (actual.some(p=>!p)) return null;
  const estimates = contacts.map((c,i)=>actual[i].point.clone().sub(c.offset));
  const estimate = estimates.reduce((p,e)=>p.add(e),vec()).divideScalar(contacts.length);
  const gap = Math.max(...estimates.map(p=>p.distanceTo(center)));
  const alignment = Math.min(...contacts.map((c,i)=>actual[i].normal.dot(c.normal)));
  const spread = Math.max(...estimates.map(p=>p.distanceTo(estimate)));
  return { actual, estimate, gap, alignment, spread };
}

// 抓点是掌面，IK 控制的是腕骨。预测站位与实际伸手必须使用同一个偏移。
export function wristOffset(contact, palm, separation = 0) {
  return contact.offset.clone().addScaledVector(contact.normal, -PALM_DEPTH - separation)
    .addScaledVector(contact.along, -palm);
}

export function driveGrips(rig, contacts, center, closed, separation=0, profile) {
  for (const c of contacts) {
    const palm = rig.arms[c.side]?.palm;
    if (!palm) return false;
    const wrist = center.clone().add(wristOffset(c, palm, separation));
    if (!rig.reach.track(c.side,wrist,'natural',closed*c.grip,c,profile)) return false;
  }
  return true;
}

export function makeProp(prop) {
  const group=new THREE.Group();
  group.name='prop-'+prop.type;
  function part(geometry,color,x=0,y=0,z=0) {
    const m=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color,roughness:0.55,side:THREE.DoubleSide}));
    m.position.set(x,y,z); m.castShadow=true; m.receiveShadow=true;
    group.add(m); return m;
  }
  const {width:w,height:h,depth:d}=prop, r=w/2;
  if (prop.type==='cup') {
    const clay=0xfad18a;
    part(new THREE.CylinderGeometry(r,r*0.89,h,40,1,true),clay);
    part(new THREE.CylinderGeometry(r*0.94,r*0.94,0.005,40),0x995436,0,h*0.30).name='liquid';
    part(new THREE.CylinderGeometry(r*0.9,r*0.9,0.005,40),clay,0,-h/2+0.002);
    part(new THREE.TorusGeometry(r,0.003,9,44),0xfff4dd,0,h/2).rotation.x=Math.PI/2;
    const sign=Math.sign(prop.handleX);
    const path = new THREE.CatmullRomCurve3([vec(0.042,0.041),vec(0.086,0.036),vec(0.097,0),
      vec(0.084,-0.036),vec(0.039,-0.04)].map(p=>p.multiply(vec(sign*Math.abs(prop.handleX)/PROPS.cup.handle,prop.height/PROPS.cup.height,1))));
    part(new THREE.TubeGeometry(path,32,0.009*prop.scale,10,false),clay);
  } else if (prop.type==='tool') {
    const cap=.012*prop.scale;
    part(new THREE.CylinderGeometry(r,r,h-2*cap,40),prop.tint??0xf39a32);
    for(const sign of [-1,1])
      part(new THREE.CylinderGeometry(r,r,cap,40),0x334451,0,sign*(h-cap)/2);
    part(new THREE.CylinderGeometry(r*.7,r*.7,cap/2,40),0xe7f4ff,0,h/2+.001).name='indicator';
  } else if (prop.type==='box') {
    part(new THREE.BoxGeometry(w,h,d),0xca8653);
    part(new THREE.BoxGeometry(w+0.003,h*0.15,d+0.003),0xf0af70,0,0.425*h);
    part(new THREE.BoxGeometry(w*0.15,h+0.002,d+0.005),0xffd994);
  } else part(new THREE.SphereGeometry(r,32,20),0xff9039);
  return group;
}

export function makeStand(center,prop) {
  const stand=new THREE.Group();
  const y=center.y-prop.height/2;
  const mat=new THREE.MeshStandardMaterial({color:0x387b81});
  const radius=prop.hands===2 ? 0.135 : 0.085;
  for (const [r,height,cy] of [[radius,0.022,y-0.011],[0.023,y-0.022,(y-0.022)/2],[0.09,0.019,0.01]]) {
    const mesh=new THREE.Mesh(new THREE.CylinderGeometry(r,r,height,32),mat);
    mesh.position.set(center.x,cy,center.z);mesh.receiveShadow=true;stand.add(mesh);
  }
  return stand;
}
