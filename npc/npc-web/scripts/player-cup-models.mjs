import {sampleModels} from './sample-models.mjs';
import assert from 'node:assert/strict';
process.env.MATRIX_DIR??='reports/ai-01-8';
const errors=[];
const rows=await sampleModels('player-cup',async({id})=>{
  const n=window.__npc, wait=t=>new Promise(r=>setTimeout(r,t));
  n.stage.renderer.render=()=>{}; // 仅测真实模型骨架和物体状态，跳过光栅化。
  n.intentScene.set('player');
  await wait(550);
  const snap=()=>({id:n.intentScene.id,holder:n.intentScene.holder,position:n.intentScene.pose.position});
  const row={id,start:snap()};
  await n.send('（放下杯子）');
  row.table=snap();
  await wait(1200);
  await n.send('（拿起杯子）');
  row.taken=snap();
  await wait(1350);
  await n.send('（递杯）给你。');
  row.offered={...snap(),held:!!n.playerGesture.held,seen:n.lastGestureContext?.sequence,
    choice:n.behavior?.exchange?.chosen,hand:n.behavior?.context.scene.world.hand};
  const until=performance.now()+60000;
  let min=row.offered.position[1];
  while(['queued','running','waiting','approach'].includes(n.behavior?.exchange?.stage) && performance.now()<until){
    if(n.intentScene.holder==='player')min=Math.min(min,n.intentScene.pose.position[1]);
    await wait(50);
  }
  row.done={...snap(),stage:n.behavior?.exchange?.stage,changes:n.behavior?.exchange?.changes,
    minHeightBeforeTransfer:min,held:!!n.playerGesture.held};
  console.log('test',id,row.table.holder,row.taken.holder,row.offered.choice,row.done.stage,min);
  return [row];
},{},async p=>{
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.text().startsWith('test'))console.log(m.text());});
});
assert.deepEqual(errors,[]);
for(const r of rows){
  assert.equal(r.table.holder,'stand');
  assert.equal(r.taken.holder,'player');
  assert.equal(r.offered.held,true);
  assert.deepEqual(r.offered.seen,['reach_out']);
  assert.ok(r.done.minHeightBeforeTransfer>=r.offered.position[1]-0.04);
  assert.equal(r.done.holder,'npc');
  assert.equal(r.done.held,false);
  assert.equal(r.done.stage,'completed');
  assert.deepEqual(r.done.changes,['npc']);
  assert.ok([r.table,r.taken,r.offered,r.done].every(x=>x.id===r.start.id));
}
