import assert from 'node:assert/strict';
import {sampleModels} from './sample-models.mjs';
process.env.MATRIX_DIR='reports/ai-01-9';
const errors=[];
const rows=await sampleModels('waiting',async ({id})=>{
  const n=window.__npc, pause=ms=>new Promise(r=>setTimeout(r,ms));
  const button=key=>document.getElementById(key);
  n.stage.renderer.render=()=>{};
  const until=async(test,limit=15000)=>{
    const end=performance.now()+limit;
    while(!test() && performance.now()<end)await pause(50);
  };
  button('intent-face').click();
  n.intentScene.set('npc');
  await until(()=>n.perception.entities[0]?.visibility==='clear');
  await pause(420);
  const snap=()=>({id:n.intentScene.id,holder:n.intentScene.holder,z:n.body.pos.z,
    palm:n.rig.readPalm('right').point.toArray(),wait:n.waiting,stage:n.cupJob?.stage});
  const row={id,rest:snap()};
  await n.send('（伸手）给我吧。');
  await until(()=>n.cupJob?.stage==='waiting' && n.waiting?.weight===1);
  row.before=snap();
  await n.send('等一下，我还没准备好。');
  row.pause=snap();
  await n.send('你今天过得怎么样？');
  row.chat=snap();
  row.reply=n.brain.memoryState.turns.at(-1)?.herText;
  button('held-join').click();
  await until(()=>!n.cupJob,85000);
  row.after=snap();row.count=n.brain.memoryStore.cupHistory.snapshot().completed;
  row.detail=button('cup-status').textContent;
  console.log('waiting',JSON.stringify(row));
  return [row];
},{},async p=>{
  p.on('console',m=>{if(m.text().startsWith('waiting'))console.log(m.text());});
  p.on('pageerror',e=>errors.push(e.message));
});
assert.deepEqual(errors,[]);
for(const r of rows){
  assert.equal(r.before.wait?.kind,'give');
  assert.ok(r.before.palm[2]>r.rest.palm[2]+0.10);
  for(const phase of [r.pause,r.chat]){
    assert.equal(phase.wait?.id,r.before.wait.id);
    assert.equal(phase.stage,'waiting');
    assert.equal(phase.holder,'npc');
    assert.equal(phase.z,r.rest.z);
    assert.ok(phase.palm[2]>r.rest.palm[2]+0.08);
  }
  assert.ok(r.pause.wait.paused && r.reply);
  assert.equal(r.after.wait,null);
  assert.equal(r.after.id,r.rest.id);
  assert.equal(r.after.holder,'player');
  assert.equal(r.count,1);
}
