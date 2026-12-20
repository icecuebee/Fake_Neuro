import assert from 'node:assert/strict';

// 毫米、度。除了任务是否完成，还检查腕、髋、躯干与支撑脚的实际位置。
export function verifyCoordination(rows) {
  const levels=['standard','chest','waist','thigh','knee','floor'];
  const samples=[[30,'cup','right'],[60,'cup','left'],[30,'box','left'],[60,'box','right'],[30,'ball','right']];
  assert.equal(rows.length,5*levels.length*samples.length);
  for(const id of ['G','R','A','H','E']) for(const [hz,prop,side] of samples){
    const byLevel=levels.map(level=>{
      const row=rows.find(r=>r.id===id && r.level===level && r.hz===hz && r.prop===prop && r.side===side);
      assert(row,[id,hz,prop,side,level].join(' '));
      const why=JSON.stringify(row);
      assert(row.phase==='done' && row.phases.includes('close') && row.phases.includes('place'),why);
      assert(!row.limited && !row.protected && row.error<1 && row.landing<1 && row.gap<10,why);
      assert(row.slip<1 && row.floor<1 && row.speed<400 && row.speed>250,why);
      return row;
    });
    const [standard,chest,waist,thigh,knee,floor]=byLevel;
    const label=[id,hz,prop,side].join(' ');
    assert(chest.hip<10 && Math.abs(chest.tilt)<4,label+' 胸前不应深蹲');
    assert(waist.arm>chest.arm+70 && waist.tilt>8,label+' 腰部先放低手');
    assert(thigh.hip>waist.hip && thigh.tilt>waist.tilt,label+' 大腿高度');
    assert(knee.hip>thigh.hip && knee.tilt>thigh.tilt,label+' 膝盖高度');
    assert(floor.hip>knee.hip && floor.tilt>knee.tilt && floor.tilt<92,label+' 地面');
    assert(Math.abs(standard.height-850)<1,label+' 固定高度');
    if(id==='G') assert(standard.hip<10 && standard.tilt<5,label+' 近肩高');
    if(id==='R') assert(standard.arm>280 && standard.tilt>24 && standard.hip<300,label+' 低处取物');
  }
  console.log('全身分配通过，五款模型各六种高度，杯、盒、球共 150 项');
}

export function verifyDirections(rows) {
  assert.equal(rows.length,25);
  for(const id of ['A','G','H','R','E'])for(const tag of ['down','side','high','far','behind']){
    const r=rows.find(s=>s.id===id && s.tag===tag);
    const why=JSON.stringify(r) ?? id+tag;
    assert(r?.settled && r.peak<1 && r.contact>=20 && r.end<1,why);
    if(tag==='down')assert(r.travel===0 && r.hip>30 && r.lean>15,why);
    if(tag==='high')assert(r.hip<10 && r.lean<3,why);
    if(tag==='far')assert(r.travel>500,why);
    if(tag==='side')assert(r.yaw>45,why);
    if(tag==='behind')assert(r.yaw>70 && r.travel>250,why);
  }
  console.log('五模型方向与归位检查通过，共 25 项');
}
