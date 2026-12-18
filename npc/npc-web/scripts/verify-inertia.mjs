import assert from 'node:assert/strict';

// 位置为毫米，速度为毫米/秒，maxChange 是相邻两帧速度向量差的模。
export function verifyInertia(rows) {
  assert.equal(rows.length,40);
  for (const id of ['G','R','A','H','E']) for (const hz of [30,60]) {
    const cases=rows.filter(r=>r.id===id && r.hz===hz);
    assert.equal(cases.length,4,id+' '+hz);
    const {cup,box,reverse,reach}=Object.fromEntries(cases.map(r=>[r.mode,r]));
    for (const r of [cup,box]) {
      const reason=JSON.stringify(r);
      assert(r.phase==='done' && r.dist>390 && r.dist<410,reason);
      assert(r.first<20 && r.stop<15 && r.maxSpeed>250 && r.maxSpeed<=340,reason);
      assert(r.objectChange*hz<3400 && r.maxChange*hz<3400,reason);
    }
    assert(box.duration>cup.duration && box.maxSpeed<cup.maxSpeed && box.maxChange<cup.maxChange);
    assert(reverse.settled && reverse.first<40 && reverse.maxSpeed<=530.01 && reverse.direction>0.9 &&
      reverse.maxChange*hz<11000 && reverse.braking*hz<6500,JSON.stringify(reverse));
    assert(reach.outcome==='reached' && reach.hold<1 && reach.end<0.1 &&
      reach.prep>0.2 && reach.prep<6 && reach.rebound>0.2 && reach.rebound<=reach.tail && reach.tail<12,JSON.stringify(reach));
  }
  console.log('加减速、惯性及收势通过，五款模型在 30 和 60 帧下共 40 组');
}
