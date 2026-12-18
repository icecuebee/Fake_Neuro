// 保留线上决定与原始问句。只重新验证本地的台词检查，不再请求模型。
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {filterProposal,initiativePlan} from '../src/brain/initiative.js';
import {validatePlan} from '../src/plan/validate.js';

const root='reports/ai-01-7';
const {rows,attempts}=JSON.parse(readFileSync(root+'/live.json','utf8'));
assert.equal(attempts.length,8);
assert.deepEqual(rows.map(r=>r.id),attempts);
const replay=rows.map(r=>{
  assert.equal(r.received,200);
  assert.deepEqual(r.errors,[]);
  assert.equal(r.motion,false);
  assert.equal(r.after,r.holder);
  assert.equal(r.state.used,1);
  const {opportunity,choice}=r.state.last;
  const final=filterProposal(opportunity,r.raw,'llm');
  assert.equal(choice,r.raw.choice);
  assert.equal(final.choice,choice);
  if(choice==='wait')assert.deepEqual(r.speech,[]);
  else{
    assert.equal(r.speech.length,1);
    assert.ok(validatePlan(initiativePlan(final).plan).ok);
  }
  return {id:r.id,choice,model:r.raw.text,spoken:r.speech[0]??null,
    replay:final.text??null,replaced:!!final.corrected};
});
const summary={asked:replay.filter(r=>r.choice!=='wait').length,waited:replay.filter(r=>r.choice==='wait').length,
  before:rows.filter(r=>r.state.last.corrected).length,after:replay.filter(r=>r.replaced).length};
writeFileSync(root+'/replay.json',JSON.stringify({summary,replay},null,2)+'\n');
console.log(summary);
