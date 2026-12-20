import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { solveArm } from '../src/lib/retarget/mediapipe-arms.ts';

function pose(z = -0.24) {
  const p = Array.from({length:33}, () => ({x:0,y:0,z:0}));
  for (const i of [0,1]) {
    const x = i ? -0.18 : 0.18;
    p[11+i] = {x,y:-0.48,z:0};
    p[13+i] = {x,y:-0.22,z:0};
    p[15+i] = {x,y:-0.28,z};
    p[19+i] = {x,y:-0.32,z:z*1.3};
  }
  return p;
}
const depth = meters => ({direction:new Vector3(0,0,1), meters});
test('单目下分开驱动两臂，前伸小臂时保留肘的位置', () => {
  const p = pose();
  p[16].z *= -1;
  const a = solveArm(p,'left',null), b = solveArm(p,'right',null);
  assert.ok(a.fore.z > .95 && a.handAim.z > .8 && b.fore.z < -.95);
  assert.ok(Math.abs(a.upper.z) < 1e-6 && a.upper.y < -.99);
  for (const v of [a.upper, a.fore, a.handAim]) assert.ok(Math.abs(v.length()-1)<1e-6);
  const translated = p.map(({x,y,z})=>({x:x+.4,y:y-.5,z:z+.7}));
  assert.ok(solveArm(translated,'left',null).fore.distanceTo(a.fore)<1e-6);
});
test('正对镜头且投影重合的直臂也能前伸', () => {
  const p = pose();
  p[13] = {...p[11], z:-.25};
  p[15] = {...p[11], z:-.50};
  const a = solveArm(p,'left',null);
  assert.ok(a.upper.z>.99 && a.fore.z>.99);
});
test('丢点、遮挡和极端值不污染另一只手', () => {
  for (const wrist of [null,{x:0,y:0,z:NaN},{x:0,y:0,z:8},{x:0,y:0,z:-.2,visibility:.1}]) {
    const p = pose();
    p[15] = wrist;
    assert.equal(solveArm(p,'left',null),null);
    assert.ok(solveArm(p,'right',null));
  }
});
test('抑制肘部反折和手掌翻转', () => {
  const p=pose();
  p[15]={x:.18,y:-.45,z:-.01};
  p[19]={x:.18,y:-.34,z:.01};
  const a=solveArm(p,'left',null);
  assert.ok(Math.abs(a.upper.angleTo(a.fore)*180/Math.PI-155)<1e-5);
  assert.equal(a.handAim,a.fore);
});
test('深度模式不读取单目 Z，零值和无效深度都不启用估算', () => {
  const p=pose();
  for (const pt of p) Object.defineProperty(pt,'z',{get(){throw Error('读取了单目 Z')}});
  p[19].y = p[15].y - .005;
  const edgeOn = solveArm(p,'left',depth(.3));
  assert.equal(edgeOn.handAim,edgeOn.fore);
  for (const meters of [0,-.4,NaN,undefined]) {
    const a=solveArm(p,'left',depth(meters));
    assert.ok([a.upper,a.fore,a.handAim].every(v=>v.z===0));
  }
});
test('实测深度沿用 60 cm 饱和标定与分段增益', () => {
  const a=solveArm(pose(),'right',depth(.6));
  assert.deepEqual(a,solveArm(pose(.2),'right',depth(1)));
  for (const [v,scale] of [[a.upper,1],[a.fore,1.15],[a.handAim,1.3]]) {
    assert.ok(Math.abs(v.z-1.5*scale/Math.hypot(1,1.5*scale))<1e-6);
  }
});

// Synthetic near-horizontal sweep. Keep a weak world Z estimate while the
// observed shoulder-to-wrist span shortens, as it does in the camera image.
function sweep(fraction, dz=.12, aspect=4/3) {
  const p=pose();
  const image=p.map(()=>({x:.5,y:.42,z:0}));
  for (const i of [0,1]) {
    const sign=i?-1:1;
    for(const [id,t] of [[11,0],[13,.52],[15,1],[19,1.14]]){
      p[id+i]={x:sign*(.18+t*.5),y:-.48,z:-t*dz};
      image[id+i]={x:.5+sign*(.1+.29*t*fraction),y:.42,z:-t*dz};
    }
  }
  return {p,view:{points:image,aspect}};
}
test('直臂平举从侧向前时，前伸幅度连续增大，两臂对称',()=>{
  for(const side of ['left','right']){
    const depths=[1,.8,.55,.3,.1].map(f=>{
      const {p,view}=sweep(f);
      const a=solveArm(p,side,null,view);
      return (a.upper.z+a.fore.z)/2;
    });
    assert.ok(depths[0]<.28 && depths.at(-1)>.88, JSON.stringify(depths));
    assert.ok(depths.slice(1).every((z,i)=>z>depths[i]));
  }
});
test('缩放图像、改变相机画幅后保持相同结果',()=>{
  const {p,view}=sweep(.43);
  const a=solveArm(p,'left',null,view);
  const points=view.points.map(v=>({...v,x:.5+(v.x-.5)*.65}));
  const b=solveArm(p,'left',null,{points,aspect:16/9});
  assert.ok(a.upper.distanceTo(b.upper)<1e-6);
});
test('转身、弯肘、垂手、反向和低置信度不强行向前',()=>{
  for(const change of [
    (p)=>{p[12].z=.32;},
    (p)=>{p[15].x=.18;},
    (_,v)=>{v[15].y=.74;},
    (_,v)=>{v[13].visibility=.1;},
    (_,v)=>{v[15].x=.45;},
    (p,v)=>{p[15].z=.12;v[15].z=.12;},
    (_,v)=>{v[15].x=NaN;},
  ]){
    const {p,view}=sweep(.25);
    change(p,view.points);
    assert.deepEqual(solveArm(p,'left',null,view),solveArm(p,'left',null));
  }
});
test('深度模式根本不访问单目平举补偿输入',()=>{
  const {p}=sweep(.1);
  const view={get points(){throw Error('读取了单目投影')}};
  assert.deepEqual(solveArm(p,'right',depth(.3),view),solveArm(p,'right',depth(.3)));
});

// A close camera can lose the wrist well before the elbow leaves the image.
function nearEdge(f, dz=.45, width=.36) {
  const {p,view}=sweep(f,dz);
  for(const v of view.points) v.x=.5+(v.x-.5)*width/.2;
  return {p,view};
}
test('侧平举出画时忽略跳动的手腕，肘也丢失时停止估计',()=>{
  for(const side of ['left','right']){
    const k=side==='left'?0:1;
    for(const z of [.05,.42,.19,.53]){
      const {p,view}=nearEdge(1,z);
      p[15+k].visibility=.08;
      const a=solveArm(p,side,null,view);
      assert.ok(a?.elbowOnly && Math.abs(a.fore.z)<.08);
      view.points[13+k].x=k?-0.01:1.01;
      assert.equal(solveArm(p,side,null,view),null);
    }
  }
});
test('出入画面边缘时保持连续，入镜不等于前伸超过 30 cm',()=>{
  const values=[];
  for(let j=100;j>=10;j--){
    const {p,view}=nearEdge(j/100);
    const a=solveArm(p,'right',null,view);
    const f=(a.fore.z+a.upper.z)/2;
    if(values.length) assert.ok(Math.abs(f-values.at(-1))<.06,'edge jump: '+j);
    values.push(f);
  }
  assert.ok(values[0]<.08 && values[40]<.66 && values.at(-1)>.92,JSON.stringify(values));
});
test('仅靠手腕深度偏大不能把明显的侧平举变成前伸',()=>{
  const {p,view}=nearEdge(1,.55,.20);
  const a=solveArm(p,'left',null,view);
  assert.ok(a.upper.z<.14 && a.fore.z<.14);
  assert.deepEqual(solveArm(p,'left',depth(.3),view),solveArm(p,'left',depth(.3)));
});
