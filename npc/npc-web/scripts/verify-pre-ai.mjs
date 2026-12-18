import assert from 'node:assert/strict';

export function verifyLife(rows){
  for(const id of "GRAHE")assert.equal(rows.filter(r=>r.id===id).length,2,id);
  assert.equal(rows.length,10);
  for(const r of rows){
    const why=JSON.stringify(r);
    assert(r.max-r.min>0.3 && r.asymmetry>0.12 && r.peak>0.95 && r.focus<0.02,why);
    assert(r.phase==='done' && r.gap<1 && r.restored>1 && r.reset<0.001,why);
    assert(r.head!=null && (r.eye!=null&&r.eye<r.head),why);
  }
  console.log('五模型待机、注视、抓取和恢复通过');
}

export function verifyExpression(rows){
  for(const id of "GRAHE")assert.equal(rows.filter(r=>r.id===id).length,6,id);
  assert.equal(rows.length,30);
  for(const r of rows)assert(r.at===rows[0].at&&r.outcome==='reached'&&r.gap<0.001&&r.end<0.001,JSON.stringify(r));
  for(const id of 'GRAHE'){
    const p=Object.fromEntries(rows.filter(r=>r.id===id).map(r=>[r.state,r]));
    assert(p.excited.out>p.calm.out+0.05 && p.nervous.up>p.calm.up+0.05,id);
    assert(p.tired.lift<p.nervous.lift && p.guarded.up>p.calm.up+0.05,id);
  }
  console.log('五款模型相同节拍的六种表现通过');
}

export function verifyPort(rows){
  for(const id of "GRAHE")assert.equal(rows.filter(r=>r.id===id).length,15,id);
  assert.equal(rows.length,75);
  for(const r of rows){
    const why=JSON.stringify(r);
    assert(r.ended,why);
    if(r.expected==='ok'){
      assert.equal(r.status,'completed',why);
      if(['give','receive','highFive','shake'].includes(r.action))assert(r.events.includes('wait'),why);
      if(r.action==='transferBall')assert.equal(r.holder,'stand',why);
      if(r.action==='give')assert.equal(r.holder,'player',why);
      if(r.action==='receive')assert.equal(r.holder,'npc',why);
      if(r.action==='move')assert.deepEqual(r.owners,['stand','npc'],why);
    }else{
      assert.equal(r.reason,r.expected,why);
      assert.equal(r.status,['interrupted','cancelled'].includes(r.expected)?'cancelled':'failed',why);
    }
  }
  console.log('75 组指令、交接、不可达、拒绝、中断、遮挡与等待超时检查通过');
}
