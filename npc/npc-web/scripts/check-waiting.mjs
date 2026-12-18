import assert from 'node:assert/strict';
import { createBehaviorPlayer } from '../src/interaction/behaviorPlayer.js';
import { createBrain } from '../src/brain/index.js';
import { createNpcWait } from '../src/interaction/npcWait.js';
import { createSustainedPose } from '../src/interaction/sustainedPose.js';
import { waitSignal,decideWaiting } from '../src/brain/waiting.js';

let count=0;
const eq=(x,y)=>{assert.deepEqual(x,y);count++;};
for(const t of ['等一下','稍等','等等','等我一下','先别递','别收回去','不要收回','先别动','保持住','还没准备好'])eq(waitSignal(t),'pause');
for(const t of ['不要','不用了，谢谢','不，谢谢。','别等了','不接','别再问','拿走吧，算了','收回吧','我不愿意','等一下，还是算了'])eq(waitSignal(t),'stop');
for(const t of ['别急','不用客气','你今天好吗','我不想上班','要不要聊天？','不要紧'])eq(waitSignal(t),'neutral');
eq(waitSignal('等一下',['shake']),'stop');
eq(waitSignal('好',['lean_back']),'stop');
eq(waitSignal('',['nod']),'engaged');
eq(waitSignal('我准备好了。'),'ready');
const pose=createSustainedPose();
const face={head:[{axis:'up',deg:5,w:1}]};
eq(pose.mix(face),face);
pose.extend();
const mixed=pose.mix({...face,rightHand:[{axis:'up',deg:180,w:1}]});
eq(mixed.head,face.head);
eq(mixed.rightHand.some(c=>c.deg===180),false);
eq(!!mixed.rightUpperArm,true);
eq(pose.mix(face,0),face);
pose.clear();eq(pose.mix(face),face);

let t=0;
const ends=[];
const w=createNpcWait({now:()=>t,onEnd:x=>ends.push(x.reason)});
const v={clear:true,id:'cup-1',holder:'npc',distance:1.6};
w.start('hand','hand');
w.mix(face,0.6);
eq(w.snapshot().weight,1);
const first=w.snapshot();
t=8;w.respond('pause');
eq(w.snapshot().paused,true);
eq(w.snapshot().remaining>first.remaining-8,true);
w.respond('ready');
eq(w.snapshot().paused,false);
w.respond('engaged');
eq(w.snapshot().id,first.id);
w.respond('stop');w.respond('stop');
eq(ends.length,1);eq(w.snapshot(),null);
eq(w.mix(face,0.6),face);
w.start('give','transfer',v.id);
w.decide({id:first.id,action:'withdraw'});
eq(w.snapshot().kind,'give');
t+=0.1;w.inspect({...v,clear:false});
t+=0.5;w.inspect(v);
eq(w.snapshot().kind,'give');
w.inspect({...v,clear:false});t+=1.2;w.inspect({...v,clear:false});
eq(w.snapshot(),null);
w.start('give','transfer',v.id);w.inspect({...v,id:'cup-2'});
eq(w.snapshot(),null);
w.start('give','transfer',v.id);w.inspect({...v,holder:'player'});
eq(w.snapshot(),null);
w.start('hand','hand');w.inspect({...v,distance:3});
eq(w.snapshot(),null);
w.start('receive','initiative',v.id,{state:'guarded',intensity:0.8});
eq(w.snapshot().remaining<first.remaining,true);
t+=8;w.inspect({...v,holder:'player'});eq(w.snapshot(),null);
w.start('give','transfer',v.id);
for(let i=0;i<7;i++){t+=4;w.respond('pause');}
eq(w.snapshot().remaining<=2,true);
t+=3;w.inspect(v);eq(w.snapshot(),null);
w.start('hand','hand');w.decide({id:w.snapshot().id,action:'withdraw'});
eq(w.snapshot(),null);
const conflict={exchange:{chosen:'transfer',stage:'queued'}};
decideWaiting(conflict,first,'llm','withdraw','好');
eq(conflict.exchange.chosen,'refuse');
eq(conflict.exchange.stage,'dialogue');

{
  const scene={tier:'peripheral',seen:true,distance:1.6,arm:0.54};
  let now=0,speaking=true,submitted=0;
  const bp=createBehaviorPlayer({scene:()=>scene,occupied:()=>speaking,now:()=>now,display:()=>{},
    motion:{submit(){submitted++;return {ok:true,id:1};}}});
  const choice=()=>({source:'mock',chosen:'offerHand',context:{signs:[]}});
  bp.accept(choice(),2000);
  now=1800;bp.update();eq(bp.last.stage,'queued');
  speaking=false;bp.update();now+=400;bp.update();eq(submitted,0);
  scene.tier='clear';bp.update();eq(submitted,1);
  const decline=createBehaviorPlayer({scene:()=>scene,occupied:()=>false,now:()=>now,display:()=>{},motion:{}});
  scene.tier='partial';decline.accept(choice(),2000);now+=1200;decline.update();eq(decline.last.stage,'cancelled');
  scene.distance=3;decline.accept(choice(),2000);eq(decline.last.stage,'cancelled');
}
const original=globalThis.fetch;
try{
  for(const [signal,action,line,expected] of [
    ['pause','wait','我等你。','wait'],['neutral','withdraw','好了。','withdraw'],
    ['neutral','wait','我先把手收回来。','withdraw'],['stop','wait','我等你。','withdraw'],
    ['neutral','garbage','好。','wait'],['engaged',undefined,'嗯。','wait']]){
    let early,prompt;
    globalThis.fetch=async(url,options)=>{
      prompt=JSON.parse(options.body).messages[0].content;
      const raw={turn_id:1,intent:'回应',self_check:{want_to_convey:['耐心']},
        utterance:{text:line,behavior:'none',waitAction:action},timeline:[]};
      const data=JSON.stringify(raw),cut=data.indexOf(',"timeline"');
      const parts=[data.slice(0,cut),data.slice(cut)].map(content=>
        'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('');
      return new Response(parts+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
    };
    const brain=createBrain({persona:{},mode:'llm',llmConfig:{endpoint:'http://localhost/fixture',model:'stub'}});
    const r=await brain.think('嗯',{behavior:{scene:{},waiting:{...first,signal}},onPartial:q=>early=q});
    eq(r.validation.ok,true);eq(prompt.includes('waitAction'),true);
    eq(r.behavior.waiting.action,expected);eq(r.behavior.waiting.id,first.id);
    eq(early.text,r.plan.utterance.text);
    eq(r.behavior.waiting.source,['withdraw','wait'].includes(action)?'llm':'local');
    if(expected==='withdraw')eq(early.text.includes('收回'),true);
  }
}finally{globalThis.fetch=original;}
console.log(count+' 项通过');
