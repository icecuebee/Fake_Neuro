// 以每轮记录的实际前置状态重放本地裁决，避免把修订后的对白当成模型真正听过的上文。
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createCupHistory} from '../src/brain/cupAgency.js';
import {assessHand,resolveHand,guardSpeech} from '../src/brain/handIntent.js';
import {cupContext,decideCup} from '../src/brain/cupDecision.js';
const dir='reports/ai-01-6/';
const {rows,attempts}=JSON.parse(readFileSync(dir+'live.json','utf8'));
assert.equal(attempts.length,12);
assert.deepEqual(attempts,rows.map(r=>r.id));
const results=[];
for(const row of rows){
  assert.deepEqual(row.http,[200]);
  assert.deepEqual(row.errors,[]);
  assert.equal(row.holder,'npc');
  assert.equal(row.after.completed,0);
  const item={id:row.id,raw:row.modelChoice,source:row.source,live:row.decision?.chosen??null,liveReply:row.reply};
  results.push(item);
  if(!row.hand){
    assert.equal(row.after.limits.request,'space');
    continue;
  }
  const hand=row.world.hand;
  assert.deepEqual(row.gesture,['reach_out']);
  const g={reason:'ok',sequence:row.gesture,certainty:'observed',seenRatio:hand.seen/hand.frames,conf:1};
  const h=assessHand(row.text,g,{tier:'clear',seen:true},row.world);
  const context=cupContext(row.text,h,{exchange:{ready:true}});
  const memory=createCupHistory();
  memory.reset(row.relation);
  if(row.id.startsWith('history-')){
    for(const prior of rows.filter(r=>r.id.startsWith('history-'))){
      if(prior.id===row.id)break;
      if(prior.source!=='llm')continue;
      memory.record(prior.decision?.agency??memory.assess(prior.text,null,prior.prior),prior.decision);
    }
  }
  assert.deepEqual(memory.snapshot(),row.before);
  context.agency=memory.assess(row.text,context,row.prior);
  const u=resolveHand(h,row.source,row.modelReading);
  const decision=decideCup(context,u,row.source,row.modelChoice,row.prior,row.modelReply??'',row.modelMotive);
  item.replay=decision.chosen;
  item.replayReply=guardSpeech(row.modelReply,{exchange:decision,understanding:u});
  if(['history-1','history-2','history-3'].includes(row.id))assert.equal(item.replay,'refuse');
  if(row.id==='history-5')assert.equal(item.replay,'accept');
  if(row.id==='history-6')assert.equal(item.replay,'refuse');
}
const summary={attempts:attempts.length,valid:rows.filter(r=>r.valid&&r.source==='llm').length,
  changes:results.filter(r=>r.replay && r.live!==r.replay).map(r=>r.id)};
writeFileSync(dir+'replay.json',JSON.stringify({summary,results},null,2)+'\n');
console.log(summary);
