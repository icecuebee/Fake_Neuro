import assert from 'node:assert/strict';

// 时间用毫秒，位置用毫米，物品峰值速度用毫米/秒，握持时食指近节转角用度。
export function verifyMotor(rows) {
  assert.equal(rows.length,50);
  for(const id of ['G','R','A','H','E']) for(const hz of [30,60]) {
    const cases=rows.filter(row=>row.id===id && row.hz===hz);
    assert.equal(cases.length,5,id+' '+hz);
    for(const r of cases) {
      const reason=JSON.stringify(r);
      assert(r.outcome==='reached' && r.arrival>0 && r.finish<4000 &&
        r.hold<1 && r.end<0.1 && r.foot<1 && r.tail<15,reason);
      assert(r.phase==='done' && r.landing<1 && r.gap<10 && r.grip>0 && r.peak>200,reason);
      assert(r.transfer==='done' && r.held>0 && r.offset<0.01 && r.ballLanding<1,reason);
      assert(r.box==='done' && r.spread<38,reason);
      assert.deepEqual(r.owners,['npc','player'],reason);
    }
    const {calm:c,excited:e,nervous:n,tired:t,hesitant:h}=Object.fromEntries(cases.map(r=>[r.state,r]));
    const tag=id+' '+hz+' Hz ';
    assert(e.arrival<c.arrival && e.peak>c.peak && e.carry<c.carry && e.tail>c.tail,tag+'兴奋');
    assert(n.arrival>c.arrival && n.grip>c.grip+3 && n.shift<c.shift && n.tail<c.tail,tag+'紧张');
    assert(t.finish>c.finish && t.peak<c.peak && t.carry>c.carry && t.shift>1.2*c.shift,tag+'疲惫');
    assert(h.backtrack>c.backtrack+5 && h.arrival>c.arrival,tag+'犹豫');
  }
  console.log('五款模型的心态对照通过，共 50 组，每组包含伸手、搬杯、取球和递盒');
}
