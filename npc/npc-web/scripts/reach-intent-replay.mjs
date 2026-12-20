// 离线回放实测的观测、原始分类和对白。跳过骨骼识别、网络和生成，专测本地裁决。
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {assessHand,resolveHand,guardSpeech} from '../src/brain/handIntent.js';

const dir='reports/ai-01-4/';
const {rows,attempts}=JSON.parse(readFileSync(dir+'live.json','utf8'));
assert.equal(rows.length,12);
assert.deepEqual(rows.map(r=>r.id),attempts);
const results=rows.map(r=>{
  assert.deepEqual(r.http,[200]);
  assert.deepEqual(r.errors,[]);
  assert.equal(r.valid,true);
  assert.ok(!['offerHand','followHand','express'].includes(r.chosen));
  assert.equal(r.source,'llm');
  assert.ok(!r.requests[0].user.includes('（伸手）'));
  // 实测存档没有全套原始关节。根据已通过门控的动作序列和掌面可见帧复原入口。
  const g={reason:r.reason,sequence:r.observed,certainty:r.world.hand?'observed':null,
    seenRatio:r.world.hand?r.world.hand.seen/r.world.hand.frames:0,conf:r.world.hand?1:0};
  const h=assessHand(r.text,g,r.context,r.world,r.history);
  const u=h?resolveHand(h,'llm',r.modelReading):null;
  const reply=guardSpeech(r.modelReply,{understanding:u});
  if(r.location==='back'){
    assert.deepEqual(r.observed,[]);
    assert.equal(u,null);
    assert.deepEqual(r.world.objects,[]);
    assert.equal(r.modelReading,null);
  }else{
    assert.deepEqual(r.observed,['reach_out']);
    assert.equal(u.requested,r.modelReading);
    assert.equal(u.chosen,r.reading.chosen);
  }
  const options=r.expect.split('|');
  assert.ok(options.includes(u?.chosen??'unseen'));
  if(r.id==='neutral-p')assert.equal(reply,'你是想把杯子递给我吗？');
  else if(r.id==='neutral-n')assert.equal(reply,'你想要我手里的杯子吗？');
  else assert.equal(reply,r.reply);
  return {id:r.id,expected:options,raw:r.modelReading,rawReply:r.modelReply,
    matches:options.includes(r.modelReading??'unseen'),liveReply:r.reply,
    replay:u,replayedReply:reply};
});
const summary={rows:rows.length,rawWithinExpected:results.filter(r=>r.matches).length,
  corrected:results.filter(r=>r.replay?.reason).map(r=>r.id),
  changedAfterReplay:results.filter(r=>r.replayedReply!==r.liveReply).map(r=>r.id)};
console.log(summary);
writeFileSync(dir+'replay.json',JSON.stringify({summary,results},null,2)+'\n');
