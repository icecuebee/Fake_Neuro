import assert from 'node:assert/strict';
import { Box3 } from 'three';
import { PROPS, describeProp, grips, makeProp, socialGrip } from '../src/play/grasp.js';

let count=0;
function check(condition,name) { assert.ok(condition,name); count++; }
for (const type of Object.keys(PROPS)) for (const scale of [0.85,1,1.15]) {
  for (const side of ['left','right']) for (const giver of ['npc','player']) {
    const p=describeProp(type,scale,giver,side);
    const a=grips(p,giver,true), b=grips(p,giver==='npc'?'player':'npc',true);
    check(a.length===p.hands && b.length===p.hands,'双人用手数');
    check(a.every(c=>Math.abs(c.normal.dot(c.along))<1e-6 && c.grip>0 && c.grip<1),'掌面与屈指');
    check(a.every(c=>b.every(d=>c.offset.distanceTo(d.offset)>0.058)),'双方抓点间距');
    const mesh=makeProp(p), box=new Box3().setFromObject(mesh).expandByScalar(0.002);
    check(a.concat(b).every(c=>box.containsPoint(c.offset)),'抓点在外形边界内');
    if(type==='cup') check(a[0].kind==='杯把' && b[0].kind==='杯身','杯把归递出方');
    if(type==='box') check(a.length===2 && a[0].side!==a[1].side &&
      Math.abs(a[0].offset.distanceTo(a[1].offset)-p.width)<1e-6,'按宽度分开双手');
    if(type==='ball') check(a[0].normal.dot(b[0].normal)===-1,'球体分侧交接');
    mesh.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
  }
}
for(const kind of ['shake','five']) for (const side of ['left','right']) {
  const a=socialGrip(kind,'npc',side), b=socialGrip(kind,'player',side);
  check(a.normal.dot(b.normal)===-1,'掌面相对');
  check(a.along.dot(b.along)===(kind==='five'?1:-1),'指向约束');
}
for(const scale of [-1,0,1.4,Infinity,NaN]) check(!describeProp('box',scale),'非法尺寸');
check(!describeProp('other',1),'未知物体');
console.log(count+' 项通过');
