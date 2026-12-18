import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { protectTorso } from '../src/play/reachCoordination.js';
import { solveElbow } from '../src/play/armReach.js';

let passed = 0;
function check(ok, message) { assert.ok(ok, message); passed++; }
const v = (x,y,z) => new Vector3(x,y,z);
const forward = v(0,0,1), shoulder = v(2,1,-3);
const pole = v(-0.45,-1,0);
const near = (a,b) => Math.abs(a - b) < 1e-8;

for (const scale of [0.65, 1, 1.4]) {
  const a = 0.2536 * scale, b = 0.2266 * scale;
  for (const [offset, limited] of [
    [v(0,0,0.3),false], [v(0,0,0.42),false], [v(-0.15,0,0.32),false],
    [v(0,0,0.6),true], [v(0,0,0),true], [pole.clone().normalize().multiplyScalar(0.3),false],
  ]) {
    const target = shoulder.clone().addScaledVector(offset,scale);
    const { elbow, wrist, limited: clipped } = solveElbow(shoulder,target,a,b,pole,forward);
    check(near(elbow.distanceTo(shoulder),a), '上臂骨长');
    check(near(wrist.distanceTo(elbow),b), '前臂骨长');
    check(limited === clipped, '可达范围');
    check(limited ? wrist.distanceTo(target) > 0.01 : wrist.distanceTo(target) < 1e-8, '目标距离');
    const bend = elbow.clone().sub(shoulder).angleTo(wrist.clone().sub(elbow)) * 180 / Math.PI;
    check(bend >= 9.999 && bend <= 138.001, '屈肘范围');
  }
}
const target = shoulder.clone().addScaledVector(forward,0.3);
const right = solveElbow(shoulder,target,0.25,0.22,pole,forward);
const left = solveElbow(shoulder,target,0.25,0.22,v(0.45,-1,0),forward);
check(right.elbow.y < shoulder.y && right.elbow.x < shoulder.x, '右肘偏向下外侧');
check(near(left.elbow.x + right.elbow.x, 2*shoulder.x) && near(left.elbow.y,right.elbow.y), '左右镜像');
check(!solveElbow(shoulder,target,0,0.24,pole,forward), '骨长退化');
check(!solveElbow(shoulder,v(NaN,0,0),0.25,0.22,pole,forward), '目标非法');
// 躯干轴平移或倾斜时仍保留同样的净空，传入的原始目标不能被改写。
for (const tilt of [0, 0.25]) {
  const hips = v(1, 0.9, -2), axis = v(0, 1, tilt).normalize();
  const neck = hips.clone().addScaledVector(axis, 0.4);
  const center = hips.clone().lerp(neck, 0.5);
  const point = center.clone().addScaledVector(forward, 0.04);
  const original = point.clone();
  const safe = protectTorso(point,hips,neck,forward,0.135);
  const delta = safe.clone().sub(center);
  check(near(delta.addScaledVector(axis,-delta.dot(axis)).length(),0.135), '躯干净空');
  check(point.equals(original), '保留原始目标');
  check(safe.z > point.z, '朝身前让开');
  const outside = center.clone().add(v(0.21,0,0));
  check(protectTorso(outside,hips,neck,forward,0.135) === outside, '侧方安全目标不偏移');
  const far = center.clone().add(v(0,0,0.28));
  check(protectTorso(far,hips,neck,forward,0.135) === far, '远处目标不偏移');
}
console.log(passed + ' 项通过');
