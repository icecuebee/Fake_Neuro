import assert from 'node:assert/strict';
import { behaviorContext, resolveChoice, localChoice } from '../src/brain/behavior.js';
import { createBehaviorPlayer } from '../src/interaction/behaviorPlayer.js';
import { createMotor } from '../src/play/motor.js';
import { createBrain } from '../src/brain/index.js';
import { validatePlan } from '../src/plan/validate.js';
import { compileNpcPlan } from '../src/compile/motion.js';
import { sampleCompiled } from '../src/compile/compile.js';
import { createLeadIn } from '../src/play/leadIn.js';

let count=0;
const check = (ok,msg) => { assert.ok(ok,msg); count++; };
const scene = {tier:'clear', seen:true, distance:1.3, arm:0.6, palm:true, canTrack:true};
const gesture = {sem:'shake', reason:'ok', certainty:'observed', conf:0.9, seenRatio:1};
const mood = {state:'caring',intensity:0.8};
const frame = {scene,mood,last:'nod/dialogue'};
const ask = (text, change={}, g=null, mind=mood) =>
  behaviorContext(text,{scene:{...scene,...change},mood:mind},{...scene,...change},g);
const follow = '请跟着我的右手';
const choice = (ctx,key='followHand')=>resolveChoice(ctx,key,'llm');
check(choice(ask(follow)).chosen==='followHand','明确邀请且有视野');
for(const ctx of [ask('你好'),ask(follow,{tier:'partial'}),ask(follow,{palm:false}),
  ask(follow,{distance:3}),ask(follow,{distance:0.3}),ask(follow,{canTrack:false}),
  ask(follow,{},gesture),ask(follow,{},null,{state:'guarded',intensity:0.9}),
  ask('别跟着我的手'),ask('别动')]) check(choice(ctx).chosen==='none','没有跟手条件');
check(choice(ask('你不需要跟随我的手')).chosen==='none','否定邀请');
check(choice(ask('你好'),'give').chosen==='none','不能调起双人试演');
check(resolveChoice(ask('你好'),undefined,'llm').source==='legacy','旧格式可辨认');
const offline=createBrain({persona:{},mode:'mock'});
const guarded={state:'guarded',intensity:0.8};
const calmReply=await offline.think('请伸手',{presence:scene,behavior:frame});
const guardedReply=await offline.think('请伸手',{presence:scene,behavior:{...frame,mood:guarded}});
check(calmReply.behavior.chosen==='offerHand' && guardedReply.behavior.chosen==='none','同一句邀请受原心态影响');
check(guardedReply.behavior.source==='mock' && !guardedReply.plan.timeline.length,'离线选择写入计划');
check(!ask('好',{}, {...gesture,conf:0.2}).signs.length,'模糊动作不作证据');
check(choice(ask('别动'),'wave').chosen==='none','语言边界');
check(choice(ask('好'),'constructor').chosen==='none','非法意图');
check(localChoice(ask('嗯'),'嗯')==='none','无前文');
check(localChoice(behaviorContext('嗯',frame,scene,null,{herText:'出发吗？'}),'嗯')==='nod','接上文');
const motor=createMotor();
motor.observe({...mood,to:'guarded',pivotSec:1},0.9);
check(motor.mood.state==='caring','不读取未来');
motor.observe({...mood,to:'guarded',pivotSec:1},1.2);
check(motor.mood.state==='guarded','转折后');
const raw={turn_id:1,intent:'听着',self_check:{want_to_convey:['听着']},
  utterance:{text:'我在听。',mind:mood,behavior:'none'},timeline:[{sem:'wave',t0:0}],
  body:[{at:0.3,head:{tilt:0.4}}]};
const still=validatePlan(raw).plan;
check(!still.body && !still.timeline.length,'不动覆盖旧动作');
const sample=sampleCompiled(compileNpcPlan(still),480);
check(!sample.bones.spine && !sample.bones.head,'不动抑制心理姿势');
check(Object.keys(sample.expressions).length,'保留表情');
let starts=0;
const lead=createLeadIn({prepare:plan=>plan,start:()=>starts++},1,()=>800);
lead.begin('我在听。',{},0,mood,'none');
lead.accept(raw.body);
check(!starts,'早播不偷跑');
const named=validatePlan(raw,{behavior:'wave'}).plan;
lead.finish(named);
check(starts===1 && named.timeline.length===1 && named.timeline[0].sem==='wave' && named.timeline[0].t0===0.8,'迟到仍能挥手');
let busy=true,live=scene,submitted=0,cancels=0,now=0;
const motion={active:true,state:{id:1},submit(cmd){submitted++;return {ok:cmd.action==='followHand',id:1};},cancel(){cancels++;}};
const player=createBehaviorPlayer({motion,scene:()=>live,occupied:()=>busy,display:()=>{},now:()=>now});
player.accept(choice(ask(follow)),1000);
check(!submitted && player.last.stage==='queued','先说完');
busy=false;
player.update();player.update();
check(submitted===1 && player.last.stage==='running','只提交一次');
live={...scene,palm:false};player.update();
check(cancels===1 && player.last.stage==='cancelled','运行时目标消失');
live=scene;busy=true;
player.accept(choice(ask(follow)),1000);
now=9999;player.update();
check(submitted===1 && !player.active,'过时不执行');

const original=globalThis.fetch;
try {
  let request,early;
  globalThis.fetch=async (url,opts)=>{
    request=JSON.parse(opts.body);
    const data=JSON.stringify(raw);
    const cut=data.indexOf(',"timeline"');
    const chunks=[data.slice(0,cut),data.slice(cut)].map(content=>
      'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('');
    return new Response(chunks+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  };
  const brain=createBrain({persona:{},mode:'llm',llmConfig:{endpoint:'http://localhost/fixture',model:'stub'}});
  brain.memoryStore.pushTurn({playerText:'聊聊设计',herText:'你喜欢哪个方案？'});
  const result=await brain.think('我还没想好',{behavior:frame,presence:scene,gesture,onPartial:p=>early=p});
  const prompt=request.messages.map(m=>m.content).join(' ');
  for(const term of ['caring','behavior','摇头','聊聊设计','我还没想好','玩家右手可见']) check(prompt.includes(term),term);
  check(early?.behavior==='none' && result.behavior.chosen==='none' && result.utteranceLocked,'流式决定一致');
  const n=brain.memoryState.turns.length;
  await brain.think('旧消息',{behavior:frame,presence:scene,isCurrent:()=>false});
  check(brain.memoryState.turns.length===n,'过期结果不写记忆');
} finally {globalThis.fetch=original;}
console.log(count+' 项通过');
