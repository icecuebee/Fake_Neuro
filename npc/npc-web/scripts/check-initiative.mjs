import assert from 'node:assert/strict';
import { createInitiative } from '../src/interaction/initiative.js';
import { needsFromSpeech, opportunity, propose, initiativePlan, proposalMessages } from '../src/brain/initiative.js';
import { createCupHistory } from '../src/brain/cupAgency.js';
import { createBrain } from '../src/brain/index.js';
import { validatePlan } from '../src/plan/validate.js';

let count=0;
function eq(a,b){assert.deepEqual(a,b);count++;}
const cup={type:'cup',id:'cup-1',holder:'player',name:'杯子',possible:['receive'],range:'outside_arm'};
const history=createCupHistory().snapshot();
const v={ready:true,busy:false,clear:true,objects:[cup],history,distance:1.6};
const g={sem:'reach_out',sequence:['reach_out'],certainty:'observed',reason:'ok',conf:0.98,seenRatio:1};
const p={seen:true,tier:'clear',distance:1.6};
const world={objects:[cup],hand:{toward:0.9,orientation:'side'}};
const ask=opportunity(v,90);
const mock=o=>propose({mode:'mock'},o);
eq(ask.options,['borrow']);
eq(opportunity(v,65),null);
eq(opportunity(v,90,'help').options,['help','borrow']);
eq(opportunity(v,10,'share'),null);
for(const patch of [{clear:false},{ready:false},{objects:[]},{objects:[cup,cup]},
  {objects:[{...cup,holder:'stand'}]},{objects:[{...cup,type:'ball'}]},
  {history:{...history,pressure:1}},{history:{...history,limits:{offer:'closed'}}}]){
  eq(opportunity({...v,...patch},90),null);
}
for(const [s,expected] of [['我渴了','share'],['我有点口渴','share'],['我想喝水。','share'],
 ['拿不动了','help'],['我都腾不出手。','help'],['我不渴。',null],['我没事了。',null],
 ['我不用帮忙。',null],['你渴吗？',null]])eq(needsFromSpeech(s),expected);
const other={...v,objects:[{...cup,holder:'npc'}]};
eq(opportunity(other,90),null);
eq((await mock(opportunity(other,95,'share'))).choice,'wait');
eq((await mock(opportunity(other,30,'share'))).choice,'share');
eq((await mock({...ask,mood:{state:'guarded',intensity:0.8}})).choice,'wait');
for(const o of [ask,opportunity(v,20,'help'),opportunity(other,20,'share')]){
 const answer=await mock(o);
 const built=initiativePlan(answer);
 const out=validatePlan(built.plan);
 eq(out.ok,true);eq(out.plan.timeline.length,1);
 eq(out.plan.timeline[0].sem,answer.gesture);
 eq(built.text.endsWith('？'),true);
}
for(const raw of [{choice:'transfer'}, {choice:'unknown'}, {choice:'share'}, {choice:'wait'}, {}]){
 const result=await propose({mode:'llm',llm:{request:async()=>({content:JSON.stringify(raw)})}},ask);
 eq(result.choice,'wait');
}
const suspicious=await propose({mode:'llm',llm:{request:async()=>({content:JSON.stringify({choice:'borrow',text:'我已经拿到了。',gesture:'offerHand'})})}},ask);
eq(suspicious.corrected,true);
eq(suspicious.gesture,'hand_chest');
eq(proposalMessages({},ask).length,2);

function setup(decide=mock,online=false){
 let t=0,view={...v},calls=0,played=[];
 const agent=createInitiative({now:()=>t,observe:()=>view,choose:(o,signal)=>{calls++;return decide(o,signal);},
   speak:d=>{played.push(d);return true;}});
 agent.enable(true,online);
 agent.setThirst(90);
 return {agent,played,get calls(){return calls;},set(patch){view={...view,...patch};},
   async run(seconds){for(let i=0;i<seconds*4;i++){t+=0.25;agent.update();await Promise.resolve();}}
 };
}
{
 const s=setup();
 s.set({busy:true});await s.run(5);eq(s.calls,0);
 s.set({busy:false});await s.run(2);eq(s.calls,0);
 await s.run(2);eq(s.played.length,1);
 eq(s.agent.snapshot().pending.kind,'borrow');
 await s.run(40);eq(s.agent.snapshot().pending,null);
 await s.run(120);eq(s.calls,1);
 eq(s.agent.respond('好',g,p,world),null);
}
{
 const s=setup();
 s.agent.setThirst(69);
 s.set({hidden:true,busy:true});await s.run(10);eq(s.agent.snapshot().thirst,69);
 s.set({hidden:false,busy:false});await s.run(8);eq(s.calls,1);
 eq(s.agent.respond('好',null,p,world),{verbal:true});
 const invitation=s.agent.respond('好。',g,p,world);
 eq(invitation.confirmed,true);eq(invitation.direction,'offer');
 eq(s.agent.respond('好',g,p,world),null);
 const brain=createBrain({mode:'mock',persona:{}});
 const scene={...p,world,exchange:{ready:true}};
 const result=await brain.think('好。',{gesture:g,presence:p,behavior:{scene,invitation}});
 eq(result.behavior.exchange.chosen,'transfer');
 const r=await brain.think('好。',{gesture:g,presence:p,behavior:{scene,invitation:{...invitation,target:'other'}}});
 eq(r.behavior.exchange?.chosen==='transfer',false);
}
for(const [text,gesture] of [['不用了',null],['不行。',null],['', {...g,sequence:['shake']}],['好', {...g,sequence:['shake','reach_out']}]]){
 const s=setup();
 await s.run(4);
 eq(s.agent.respond(text,gesture,p,world)?.declined,true);
 s.agent.enable(false);s.agent.enable(true);
 s.agent.setThirst(100);
 await s.run(120);
 eq(s.calls,1);eq(s.agent.snapshot().blocked,true);
 s.agent.reset();eq(s.agent.snapshot().blocked,false);
}
for(const patch of [{objects:[]},{objects:[{...cup,id:'other'}]},{objects:[{...cup,holder:'npc'}]},
 {busy:true},{clear:false}]){
 let emit;
 const s=setup(()=>new Promise(r=>emit=r));
 await s.run(4);eq(s.calls,1);
 s.set(patch);
 emit(await mock(ask));
 await s.run(1);
 eq(s.played.length,0);
}
{
 const s=setup(()=>Promise.reject(Error('offline')),true);
 await s.run(10);eq(s.calls,1);eq(s.played.length,0);
 await s.run(120);eq(s.calls,1);
}
{
 const s=setup();await s.run(4);
 eq(s.agent.respond('好',g,p,{...world,objects:[{...cup,id:'other'}]}),null);
 eq(s.agent.snapshot().pending,null);
}
{
 const s=setup();await s.run(4);
 eq(s.agent.respond('好',{...g,certainty:'glimpsed'},p,world),null);
}
{
 const s=setup();s.agent.enable(false);
 await s.run(50);eq(s.calls,0);
}
{
 const s=setup();await s.run(4);
 const shake={sem:'shake',reason:'ok',conf:0.95,frames:25,gate:{seen:true,visibility:'clear'}};
 for(const patch of [{sem:'nod'},{ambiguous:true},{frames:1},{conf:0.1},{gate:{seen:true,visibility:'peripheral'}}]){
   s.agent.observeReaction({...shake,...patch});
   eq(s.agent.snapshot().blocked,false);
 }
 s.agent.observeReaction(shake);
 eq(s.agent.snapshot().blocked,true);
 eq(s.agent.snapshot().pending,null);
}
{
 const s=setup();s.set(other);
 s.agent.setThirst(20);
 s.agent.respond('我有点渴',null,p,world);
 await s.run(4);
 eq(s.agent.snapshot().pending.kind,'share');
 const shared={...world,objects:other.objects};
 const invitation=s.agent.respond('好。',g,p,shared);
 eq(invitation.direction,'request');
 const brain=createBrain({mode:'mock',persona:{}});
 const result=await brain.think('好。',{gesture:g,presence:p,
   behavior:{scene:{...p,world:shared,exchange:{ready:true}},invitation}});
 eq(result.behavior.exchange.chosen,'transfer');
 eq(result.behavior.exchange.to,'player');
}
{
 const s=setup();s.agent.setThirst(20);
 s.agent.respond('我腾不开手。',null,p,world);await s.run(4);
 eq(s.agent.snapshot().pending.kind,'help');
 s.agent.respond('不，谢谢。',null,p,world);
 eq(s.agent.snapshot().blocked,true);
}
{
 const s=setup();
 await s.run(4);
 const reply=s.agent.respond('好。',g,p,{...world,hand:{toward:0.18}});
 eq(reply,null);
}
console.log(count+' 项通过');
