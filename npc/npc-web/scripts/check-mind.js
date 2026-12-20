import assert from 'node:assert/strict';
import { validatePlan } from '../src/plan/validate.js';
import { compileNpcPlan } from '../src/compile/motion.js';
import { sampleCompiled } from '../src/compile/compile.js';
import { createPlanStreamReader } from '../src/brain/streamParse.js';
import { createMotor, motorProfile, neutralMotor } from '../src/play/motor.js';
import { createPlayer } from '../src/play/player.js';
import { createLeadIn } from '../src/play/leadIn.js';
import { createDirector } from '../src/play/director.js';
import { createArbiter } from '../src/play/arbiter.js';
import { MIND_NAMES } from '../src/plan/mind.js';
import { compilePlayerGesture } from '../src/compile/playerGesture.js';
import { phrasePoses } from '../src/brain/phrasePoses.js';

let count = 0;
function check(value, label) { assert.ok(value, label); count++; }
const text = '我再想想，还是答应你吧。';
const change = { state:'hesitant', intensity:0.85, to:'firm', pivot:'还是' };
const raw = (mind, other = {}) => ({
  turn_id: 1, intent:'回答邀请', self_check:{want_to_convey:['认真']},
  utterance:{text,mind}, timeline:[], ...other,
});
const build = (mind, other, opts) => compileNpcPlan(validatePlan(raw(mind, other)).plan, opts);
const axis = (c, ms, bone, name) => (sampleCompiled(c, ms).bones[bone] ?? [])
  .filter(k => k.axis === name).reduce((v,k) => v + k.w*k.deg,0);
const spine = (c,ms) => axis(c,ms,'spine','right');
const v = validatePlan(raw({...change,intensity:4,pivot:'不存在'}));
check(v.ok && v.plan.utterance.mind.intensity === 1 && !v.plan.utterance.mind.to, '越界强度和错误转折降级');
check(!validatePlan(raw({state:'constructor'})).plan.utterance.mind,'拒绝未知状态');
check(!validatePlan(raw({state:'eager',rightUpperArm:90})).plan.utterance.mind.rightUpperArm,'只保留规定字段');
check(!build(undefined).motion.mind && !compilePlayerGesture('wave',1).motion.mind,'旧计划和玩家动作无心理层');
const body = phrasePoses(text,{energy:0.7});
const original = build(undefined,{body});
assert.deepEqual(build({...change,intensity:0},{body}), original);
const turn = build(change);
const point = turn.motion.grid[text.indexOf('还是')];
check(turn.motion.mind.pivotSec === point / 1000,'用台词网格定位转折词');
check(spine(turn,point-200) > 0 && spine(turn,point+500) < 0,'同一句从后收转向前倾');
check(axis(turn,point-200,'head','up') < -5 && Math.abs(axis(turn,point+500,'head','up')) < 3,'偏头后回正');
check(!sampleCompiled(turn,point).bones.leftUpperArm,'没有手势意图时不抬手');
const single = {body:[{at:0.8,left:{lift:0.45,fold:0.28,open:0.5}}]};
const lift = c => c.motion.body.find(b => b.bone==='leftUpperArm').keys[1].curves[0].aim.elev;
const expected = build({state:'eager',intensity:1},single);
const quiet = build({state:'guarded',intensity:1},single);
const baselineArm = build(undefined, single);
check(lift(expected)>lift(baselineArm) && lift(baselineArm)>lift(quiet),'相同手势的展开随心态变化');
check(!expected.motion.body.some(t=>t.bone.startsWith('right')),'不带动对侧');
check(Math.abs(spine(build({state:'eager'}, {}, {distance:0.6}),800)) < Math.abs(spine(build({state:'eager'}),800)), '近距离收小前倾');
check(Object.keys(sampleCompiled(turn,500).expressions).length>0,'无表情计划时有轻微神态');
const explicit = build(change,{expression:[{emotion:'happy',intensity:0.4,t0:0,dur:2}]});
check(!explicit.motion.mind.fallbackFace && sampleCompiled(explicit,500).expressions.happy>0,'保留明确表情');
const reader = createPlanStreamReader();
const events = [...JSON.stringify(raw(change))].map(char=>reader.push(char)).filter(Boolean);
check(events[0].mind?.pivot === '还是' && !events[0].json, '整包到达前读到心态');
const player = createPlayer();
let now = 100;
const lead = createLeadIn(createDirector({player,arbiter:createArbiter(),occupied:()=>true}),1.6,()=>now);
lead.begin(text,{},now,events[0].mind);
check(lead.current.motion.mind.pivotSec === point/1000, '流式开口时使用同一心态');
now+=450;
lead.accept(body.slice(0,1));
now+=190;
const final = lead.finish(validatePlan(raw(change,{body})).plan);
check(final.startAtMs===640 && player.state.last===null && final.compiled.motion.mind.pivotSec===point/1000,'接管保留起点和转折词');
for(const state of Object.keys(MIND_NAMES)) {
  const c=build({state,intensity:1},{body});
  for(const fps of [24,60,120]){
    const actor=createPlayer();
    actor.play(c);
    let frame, finite=true;
    for(let i=0;i<fps*6;i++){
      frame=actor.sample(1/fps);
      for(const curves of Object.values(frame.gestureBones)) for(const row of curves)
        finite &&= (row.aim?Object.values(row.aim):[row.deg]).every(Number.isFinite);
    }
    check(finite && !actor.playing && !Object.keys(frame.gestureBones).length, state+' 回到站姿 '+fps);
  }
}
const motor=createMotor(), live=createPlayer({motor});
const params=(state,intensity=1)=>motorProfile({state,intensity});
assert.deepEqual(params('tired',0),neutralMotor);
assert.deepEqual(params('calm'),neutralMotor);
live.play(turn);
live.sample(0.05);
const before=motor.snapshot();
check(before.withdraw>0.7 && before.reach<1,'起手采用当前心态');
live.stop();
assert.deepEqual(motor.snapshot(),before);
live.play(turn,{startAtMs:point});
const midway=motor.snapshot();
live.sample(0.4);
const after=motor.snapshot();
check(before.reach<midway.reach && midway.reach<after.reach && after.reach>1,'跟随台词转折连续变化');
for(let i=0;i<300;i++)live.sample(1/30);
check(!live.playing && motor.snapshot().reach===after.reach,'播放完成保留实际结束时的心态');
motor.preview('tired',1);
check(motor.snapshot().reach<before.reach && after.reach>1,'手动对照不改已开始的任务');
motor.preview('',0);
assert.deepEqual(motor.snapshot(),after);
for(const source of ['reflex','replay']) {
  live.play(original,{source});live.sample(0.05);
  check(motor.snapshot().reach===after.reach,'保留最近对白 '+source);
}
live.play(original);
assert.deepEqual(motor.snapshot(),neutralMotor);
live.play(turn);
live.stop({reset:true});
assert.deepEqual(motor.snapshot(),neutralMotor);
check(params('excited').reach>params('excited',0.5).reach && params('excited',0.5).reach>1,'强度连续调节');
check(params('nervous').curl>params('nervous',0.5).curl && params('tired').brace>1,'合指和身体配重');
console.log(count+' 项通过');
