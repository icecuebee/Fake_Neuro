import { sampleModels } from './sample-models.mjs';
import assert from 'node:assert/strict';
process.env.MATRIX_DIR??='reports/ai-01-7-1';
const rows=await sampleModels('pickup',async ({id})=>{
  const n=window.__npc;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  n.stage.renderer.setSize(160,160,false);
  // 保留默认转头、待机、注意力和玩家站位。
  n.intentScene.set('stand');
  await wait(450);
  const start=n.intentScene.pose.position;
  const player=[n.body.pos.x,n.body.pos.z];
  if(id!=='E'){
    n.brain.setLLMConfig({endpoint:location.origin+'/fixture/v1',model:'fixture',stream:false});
    n.brain.setMode('llm');
  }
  const input='杯子在台上';
  await n.send(input);
  const initial=n.behavior?.context.scene.world.objects[0];
  const job=()=>n.behavior?.pickup;
  const end=performance.now()+60000;
  let lift=0,early=false;
  while(['queued','running'].includes(job()?.stage) && performance.now()<end){
    const pos=n.intentScene.pose.position;
    if(n.intentScene.holder==='stand' && pos.some((v,i)=>v!==start[i]))early=true;
    lift=Math.max(lift,pos[1]-start[1]);
    await wait(40);
  }
  const row={id,input,initial,stage:n.behavior?.stage,source:n.behavior?.source,requested:n.behavior?.requested,chosen:n.behavior?.chosen,
    job:job(),holder:n.intentScene.holder,final:n.environment.objects[0],early,lift,player,after:[n.body.pos.x,n.body.pos.z],
    status:document.getElementById('cup-status').textContent};
  console.log('probe',JSON.stringify(row));
  return [row];
},{},async p=>{
  p.on('pageerror',e=>console.error(e.message));
  p.on('console',m=>{if(m.text().startsWith('probe'))console.log(m.text());});
  await p.route('**/fixture/v1/chat/completions',r=>{
    const behavior=['G','R'].includes(new URL(p.url()).searchParams.get('pair')[0])?'none':'pickupCup';
    const reply={turn_id:1,intent:'取杯',self_check:{want_to_convey:['取杯']},
      utterance:{text:'我自己去拿。',behavior},timeline:[]};
    return r.fulfill({json:{choices:[{message:{content:JSON.stringify(reply)}}]}});
  });
});
for(const r of rows){
  assert.equal(r.job?.stage,'completed',JSON.stringify(r));
  assert.equal(r.stage,'completed');
  assert.deepEqual(r.job.history,['pickup','close','lift','carry','done']);
  assert.deepEqual(r.job.changes,['npc']);
  assert.equal(r.job.count,1);
  assert.equal(r.holder,'npc');
  assert.equal(r.final.id,r.initial.id);
  assert.equal(r.early,false);
  assert.ok(r.lift>0.05);
  assert.deepEqual(r.player,r.after);
}
