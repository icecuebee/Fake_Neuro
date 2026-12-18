import assert from 'node:assert/strict';
import { sampleModels } from './sample-models.mjs';

const results = await sampleModels('roleplay',async ({id})=>{
  const n = window.__npc;
  n.setIdle(false);
  n.setRecall(false);
  n.setAttentionGate(false);
  n.rig.setHeadTurn(false);
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function move(z,visible) {
    n.body.teleport(0,z);
    for(let i=0;i<100;i++) {
      await wait(70);
      const e=n.perception.entities.find(e=>e.id==='player_1');
      if(visible ? e?.visibility==='clear' : e && !e.seen) return;
    }
    throw Error('玩家位置未稳定 '+id);
  }
  const rows=[];
  async function send(input,text,expected) {
    const start=n.recorder.entries.length;
    await n.send(input);
    const records=n.recorder.entries.slice(start);
    const rec=records.find(r=>r.source==='mock');
    const g=rec?.fusion?.gesture;
    rows.push({id,input,text,expected,actual:g?.sequence??[],spoken:rec?.player_text,
      sources:records.map(r=>r.source),offsets:g?.offsets,reason:g?.reason,
      meaning:rec?.fusion?.meaning,segments:g?.segments?.map(x=>[x.sem,x.frames,x.conf])});
  }
  await move(1.6,true);
  await send('（轻轻点头）好啊。','好啊。',['nod']);
  await send('好啊。(缓慢地摇了摇头)','好啊。',['shake']);
  await send('（先点头，再摇头）我再想想','我再想想',['nod','shake']);
  await send('我觉得……（低头思考）还是算了吧。（轻轻摇头）','我觉得……还是算了吧。',['look_down','shake']);
  await send('（用力挥手）你好','你好',['wave']);
  await move(-1.6,false);
  await send('（挥手）你好','你好',[]);
  return rows;
});
const failures=results.filter(r=>r.spoken!==r.text || r.sources.join()!=='mock' || r.actual.join()!==r.expected.join());
for (const row of failures) console.error(JSON.stringify(row));
assert.equal(failures.length,0);
console.log(results.length+' 项通过');
