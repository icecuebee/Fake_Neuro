import assert from 'node:assert/strict';
import { sampleModels } from './sample-models.mjs';

// 真实浏览器与 VRM，固定模型返回，保证冲突输出与目标丢失可重复。
const rows = await sampleModels('behavior', async ({id}) => {
  const n = window.__npc;
  const wait = ms => new Promise(r => setTimeout(r,ms));
  const until = async test => {
    const end = performance.now()+15000;
    while (!test() && performance.now()<end) await wait(100);
  };
  n.body.teleport(0,1.6);
  await until(() => n.perception.entities.find(e=>e.id==='player_1')?.visibility==='clear');
  n.brain.setLLMConfig({endpoint:location.origin+'/fixture/v1', model:'fixture',stream:false});
  n.brain.setMode('llm');
  const out = [];
  for (const [input, chosen] of [['先听我说','none'],['给我打个招呼','wave'],['别动','none'],['请伸手','offerHand'],['请伸手示意','offerHand'],['请跟着我的右手','followHand']]) {
    const stay=input.endsWith('示意');
    if (stay) n.body.teleport(0,1.6);
    if (chosen==='offerHand') await until(()=>n.perception.entities[0]?.visibility==='clear' && n.perception.entities[0].distance<1.8);
    await n.send(input);
    const {source,chosen:actual,context,stage} = n.behavior;
    const row = {id,source,chosen,actual,stage,tier:context.scene.tier,prior:context.mood?.state,
      tokens:n.self().tokens, label:document.getElementById('behavior-status').textContent};
    if (chosen==='offerHand') {
      row.stay=stay;
      if (!stay) n.body.teleport(0,3.6);
      await until(()=>!['queued','running'].includes(n.behavior.stage));
      row.detail=n.behavior.detail;
      row.outcome=n.motion.state?.reason;
      row.errorMm=n.motion.state?.gapMm;
      row.final=n.behavior.stage;
      row.started=n.motion.events.filter(e=>e.phase==='start').length;
    }
    if (chosen==='followHand') {
      await until(()=>n.behavior.stage!=='queued');
      row.engaged=n.motion.active && n.motion.state.action==='followHand';
      n.body.teleport(0,3.6);
      await until(()=>n.behavior.stage!=='running');
      row.final=n.behavior.stage;
      row.detail=n.behavior.detail;
    }
    row.logged=n.recorder.entries.filter(e=>e.behavior).at(-1)?.behavior?.stage;
    out.push(row);
  }
  return out;
}, {}, async page => {
  page.on('pageerror', e=>console.error(e.message));
  await page.route('**/fixture/v1/chat/completions', route => {
    const {messages} = route.request().postDataJSON();
    const user = messages.at(-1).content;
    const behavior = user.includes('跟着我的右手') ? 'followHand' : user.includes('先听我说') ? 'none' : user.includes('请伸手') ? 'offerHand' : 'wave';
    const content = JSON.stringify({turn_id:1,intent:'回应',self_check:{want_to_convey:['回应']},
      utterance:{text:'嗯，我知道啦。',mind:{state:'caring',intensity:0.7},behavior},
      timeline:[{sem:'nod',t0:0}],body:[{at:0.4,head:{tilt:0.4}}]});
    return route.fulfill({json:{choices:[{message:{content}}]}});
  });
});
for (const row of rows) {
  assert.equal(row.logged,row.final??row.stage);
  assert.equal(row.source,'llm',JSON.stringify(row));
  assert.equal(row.actual,row.chosen,JSON.stringify(row));
  if (row.chosen==='followHand') {
    assert.equal(row.engaged,true,JSON.stringify(row));
    assert.equal(row.final,'cancelled',JSON.stringify(row));
  }
  if (row.chosen==='offerHand') {
    assert.equal(row.final,row.stay?'completed':'cancelled',JSON.stringify(row));
    assert.equal(row.started,row.stay?1:0);
  }
  if (row.chosen==='none') assert.deepEqual(row.tokens,[]);
  if (row.chosen==='wave') {
    assert.equal(row.prior,'caring');
    assert.ok(row.tokens.includes('wave') && !row.tokens.includes('nod'));
  }
}
console.log(rows.length+' 项通过');
