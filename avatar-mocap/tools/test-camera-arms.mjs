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
