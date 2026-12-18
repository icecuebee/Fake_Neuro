import assert from 'node:assert/strict';

export function verifyBalance(rows) {
  assert.equal(rows.length,50);
  for (const id of ['A','E','G','H','R']) for (const hz of [30,60]) {
    for (const mode of ['turn','carry','squat','reach','blocked']) {
      const r=rows.find(s=>s.id===id && s.hz===hz && s.mode===mode);
      const msg=JSON.stringify(r) || id+' '+mode+' '+hz+' 缺少记录';
      // 单位毫米，角度为度。阈值保留身材、骨骼映射及离地采样带来的微小偏差。
      assert(r && r.floor<1 && r.slip<1 && r.plantedDeg<0.5 && r.end<1,msg);
      assert(r.shift>4 && r.lower>=0,msg);
      if (mode==='carry') assert(r.steps>=4 && r.lift>20 && r.travel>300 && r.supportBias>5 && r.centerBias>0,msg);
      if (mode==='turn') assert(r.steps>=2 && r.turnDeg>55,msg);
      if (mode==='blocked') assert(r.travel===0,msg);
      if (mode==='squat') assert(r.lower>150 && !r.steps && r.torsoDeg>2 && r.shoulderDrift<6,msg);
      if (mode==='reach') assert(!r.steps && r.reached,msg);
    }
  }
  console.log('五模型站姿通过，30 / 60 帧各 25 组，含原地转向、搬运路径、屈膝、伸手及阻挡');
}
