import { verifyLife, verifyExpression, verifyPort } from './verify-pre-ai.mjs';
import { verifyLoad } from './verify-load.mjs';
import { verifyPosture } from './verify-posture.mjs';
import { verifySequence } from './verify-sequence.mjs';
import { verifyCoordination, verifyDirections } from './verify-coordination.mjs';
import { verifyMotor } from './verify-mind.mjs';
import { verifyInertia } from './verify-inertia.mjs';
import { verifyBalance } from './verify-balance.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const load = name => JSON.parse(readFileSync(resolve(process.env.MATRIX_DIR || 'reports',name+'.json'), 'utf8'));
const m = load('model-matrix'), c = load('model-controls');
const ids = Object.keys(m.files);
assert.deepEqual([...ids].sort(),['A','E','G','H','R']);
let faceCount=0;
function checkRows(rows, count, key, field='pass') {
  assert.equal(rows.length, count, key+' 缺项');
  for (const row of rows) assert.ok(row[field], key+' '+JSON.stringify(row));
}
for (const npc of ids) {
  assert.equal(m.files[npc].sha256,c.files[npc].sha256,npc+' 两份报告模型不同，请重跑');
  for (const player of ids) {
    const key = npc+player;
    const row=m.pairs[key];
    assert(row && !row.error && !row.errors.length, key+' 运行失败或记录缺失');
    checkRows(row.interactions.filter(q=>q.mode!=='move'),40,key+' 双人互动');
    checkRows(row.safety,2,key+' 交接中止');
    if(npc!==player) continue;
    checkRows(row.interactions.filter(q=>q.mode==='move'),18,key+' 搬运');
    checkRows(row.reach.filter(q=>!q.rangeProbe),48,key+' 伸手');
    assert.equal(row.reach.filter(q=>q.rangeProbe).length,12);
    checkRows(row.tracking,12,key+' 追踪');
    checkRows(row.gestures,10,key+' 动作','correct');
    assert.equal(row.jointReplay,'nod',key+' 无标签关节回放');
    assert.equal(row.frozenWave,'none',key+' 锁定关节后不应该看到挥手');
    for(const side of ['left','right']){
      const model=row.geometry[side==='left'?'left':'npc'];
      const arm=row.calibration[side];
      assert.ok(Math.abs(100*arm.length-model.upper-model.forearm)<0.01);
      assert.ok(Math.abs(100*arm.palm-model.palm)<0.01);
    }
    assert.equal(row.face.length,11);
    for(const f of row.face) {
      assert.equal(f.listed,f.responded,key+' 错报可用表情 '+f.key);
      assert.equal(f.responded,m.files[npc].binds[f.key]>0,key+' 表情绑定不一致 '+f.key);
      if(f.responded) faceCount++;
      else assert.ok(row.unbound.includes(f.key),key+' 未记录缺失通道');
    }
    const control=c.pairs[key];
    assert(!control.error && !control.errors.length && control.standOff===null);
    checkRows(control.rows,12,key+' 自适应站位');
    console.log(key,'面部有响应',row.face.filter(f=>f.responded).length,'/ 11');
  }
}
for (const key of ['HH395','HH380','HH365']) {
  const test=c.pairs[key];
  assert(!test.error && !test.errors.length && test.rows.length===12);
  console.log('固定间距',test.standOff*100,'cm',test.rows.filter(r=>r.pass).length,'/ 12');
}
console.log('25 组配对通过，1090 项互动与搬运、50 项中止、240 项伸手、60 项追踪、50 项分类、10 项反向验证、60 项搬盒复测');
console.log('面部实际响应',faceCount,'/ 55。未绑定的表情仅验收正确识别缺失。');


// 校验跨体型观察结果与人为缺骨的反例，避免只打印日志而漏掉回归。
const sight=load('model-sight');
for(const a of ids) for(const b of ids){
  const pair=sight[a+b];
  assert(pair?.pass && Object.keys(pair.actions).length===10,a+b+' 视线或动作识别异常');
  for(const [expected,actual] of Object.entries(pair.actions))assert.equal(actual,expected);
}
const reduced=load('model-reduced');
for (const key of ['AA-physical','GG-physical','GG-middle','RR-little','AA-digits','RR-shoulder','AA-chest']){
  const row=reduced.pairs[key];
  assert(row && !row.error && !row.errors.length,key+' 运行异常');
  assert.equal(reduced.files[key[0]].sha256,m.files[key[0]].sha256);
  const detail=row.variant;
  const wrist=['physical','digits'].includes(detail.variant);
  const source=wrist?'wrist':['middle','little'].includes(detail.variant)?'partial':'measured';
  if(detail.variant==='physical')assert(detail.removedNodes===30 && detail.mergedWeights>0);
  for(const side of ['left','right'])assert.equal(row.calibration[side].palmSource,source);
  checkRows(row.interactions,58,key+' 缺骨互动');
  checkRows(row.safety,2,key+' 中止');
  checkRows(row.tracking,12,key+' 追踪');
  checkRows(row.reach.filter(q=>!q.rangeProbe),48,key+' 伸手');
  assert.equal(row.jointReplay,'nod');assert.equal(row.frozenWave,'none');
  assert.equal(row.gestures.length,10);
  for(const g of row.gestures){
    if(wrist && g.action==='thumbs_up'){
      assert.equal(g.reason,'partial');assert.equal(g.result,'unknown');
    }else assert(g.correct,key+' '+g.action);
  }
}
console.log('25 组视线和 250 次动作分类通过。7 组缺骨测试通过，3 次指部证据不足按预期拒识。');

verifyBalance(load('model-balance'));
verifyInertia(load('model-inertia'));
verifyMotor(load('model-mind'));
verifyCoordination(load('model-coordination'));
verifyDirections(load('model-directions'));
verifySequence(load('model-sequence'));
verifyPosture(load('model-posture'));
verifyLoad(load('model-load'));
verifyLife(load('model-life'));
verifyExpression(load('model-expression'));
verifyPort(load('model-port'));
for (const data of [m,reduced]) {
  const list=Object.values(data.pairs).flatMap(r=>[...r.interactions.filter(a=>a.mode==='move'),...r.tracking]);
  assert.equal(list.length,data===m ? 150 : 210);
  for (const row of list) {
    if (row.mode!=='move') {
      assert(row.attachmentCm<0.001 && (row.mode==='auto' || row.heldFrames>0),'手掌持球记录缺失或接触偏移');
    }
    const f=row.support;
    assert(f && f.floorCm<0.1 && f.slipCm<0.1 && f.turnDeg<0.5,JSON.stringify(row));
  }
  console.log(list.length+' 项搬运与追踪通过支撑脚位置和朝向检查');
}
