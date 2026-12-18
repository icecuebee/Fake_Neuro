// 以已记录的骨骼感知与模型原始输出复核本地选择，不调用网络，也不模拟接触成功。
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {assessHand,resolveHand,guardSpeech} from '../src/brain/handIntent.js';
import {cupContext,decideCup} from '../src/brain/cupDecision.js';

const dir='reports/ai-01-5/';
const {rows,attempts}=JSON.parse(readFileSync(dir+'live.json','utf8'));
assert.equal(attempts.length,8);
assert.deepEqual(attempts,rows.map(r=>r.id));
const replay=rows.map(r=>{
  assert.deepEqual(r.http,[200]);
  assert.deepEqual(r.errors,[]);
  assert.equal(r.source,'llm');
  assert.equal(r.valid,true);
  assert.equal(r.requests.length,1);
  assert.deepEqual(r.observed,['reach_out']);
  const g={reason:r.reason,sequence:r.observed,certainty:'observed',seenRatio:r.world.hand.seen/r.world.hand.frames,conf:1};
  const h=assessHand(r.text,g,r.context,r.world,r.history);
  const u=resolveHand(h,'llm',r.modelReading);
  const c=cupContext(r.text,h,{exchange:{ready:true}});
  const x=decideCup(c,u,'llm',r.modelExchange,r.prior,r.modelReply);
  const reply=guardSpeech(r.modelReply,{exchange:x,understanding:u});
  if(r.exchange.stage==='completed'){
    assert.equal(r.exchange.count,1);
    assert.deepEqual(r.exchange.changes,[r.after]);
    assert.notEqual(r.holder,r.after);
    assert.ok(r.exchange.history.indexOf('secure')<r.exchange.history.indexOf('release'));
  }else assert.equal(r.after,r.holder);
  if(r.id==='offer')assert.equal(x.chosen,'transfer');
  else assert.equal(x.chosen,r.exchange.chosen);
  return {id:r.id,raw:r.modelExchange,modelReply:r.modelReply,live:r.exchange.chosen,
    liveStage:r.exchange.stage,replay:x.chosen,reply,holderBefore:r.holder,holderAfter:r.after};
});
writeFileSync(dir+'replay.json',JSON.stringify(replay,null,2)+'\n');
console.table(replay.map(({id,raw,live,liveStage,replay})=>({id,raw,live,liveStage,replay})));
