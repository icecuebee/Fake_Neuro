import assert from 'node:assert/strict';
import { appraisal, continueMind } from '../src/brain/continuity.js';
import { behaviorContext, behaviorPrompt } from '../src/brain/behavior.js';
import { createBrain } from '../src/brain/index.js';
import { createPlayer } from '../src/play/player.js';
import { createMotor } from '../src/play/motor.js';
import { createBehaviorPlayer } from '../src/interaction/behaviorPlayer.js';
import { compileNpcPlan } from '../src/compile/motion.js';
import { MIND_NAMES } from '../src/plan/mind.js';

let count=0;
const eq=(a,b)=>{assert.deepEqual(a,b);count++;};
const mood={state:'guarded',intensity:0.85};
const eager={state:'eager',intensity:0.7};
const presence={tier:'clear',distance:1.4,seen:true};
const scene={...presence,arm:0.58,palm:true,canTrack:true};
const observed={sem:'shake',reason:'ok',certainty:'observed',conf:0.92,seenRatio:1};
const conflict={meaning:'言语和动作不一致，需要确认'};
const make=(text,g=null,vis=presence,cue=null)=>behaviorContext(text,{scene,mood},vis,g,null,cue);
const ack=make('好啊。');
eq(ack.signal,'ack');
eq(make('好啊。',observed,presence,conflict).signal,'conflict');
eq(make('好啊。',observed,{tier:'absent',seen:false}).signal,'ack');
eq(make('好啊。',{...observed,ambiguous:true}).signs,[]);
eq(appraisal('别碰我',[],null,false),'boundary');
eq(appraisal('对不起，我解释一下。',[],null,false),'disclosure');
eq(appraisal('这个地方很安静',[],null,false),'conversation');
const p=continueMind(ack,eager,'走吧');
eq(p.mind,{state:'guarded',intensity:0.66});
eq(p.proposed,eager);
eq(continueMind(ack,{state:'happy'},'走吧').mind,mood);
eq(continueMind(ack,undefined,'走吧').rule,'restore');
eq(continueMind(ack,{...mood,to:'eager',pivot:'走'},'走吧').mind.to,undefined);
eq(continueMind(make('抱歉，误会解开了'),eager,'走吧').mind,eager);
eq(continueMind(make('好啊。',observed,presence,conflict),{state:'hesitant'},'要再想想吗？').mind.state,'hesitant');
eq(continueMind(make('不要靠近'),{state:'firm'},'好').mind.state,'firm');
eq(continueMind({...ack,mood:null},eager,'好').mind,eager);
for(const state of Object.keys(MIND_NAMES)){
  const c={...ack,mood:{state,intensity:0.9}};
  eq(behaviorPrompt(c).includes('undefined'),false);
  eq(continueMind(c,null,'嗯').mind.state,state);
}
const motor=createMotor();
const actor=createPlayer({motor});
const brain=createBrain({mode:'llm',persona:{},llmConfig:{endpoint:'http://localhost/fixture',model:'fixture'}});
const original=globalThis.fetch;
let proposed=mood;
try {
  globalThis.fetch=async(url,opts)=>{
    const payload=JSON.parse(opts.body);
    const raw={turn_id:1,intent:'接话',self_check:{want_to_convey:['回应']},
      utterance:{text:'我想想，还是一起去吧。',behavior:'none',mind:proposed},timeline:[]};
    const content=JSON.stringify(raw);
    if(!payload.stream) return Response.json({choices:[{message:{content}}]});
    const split=content.indexOf(',"timeline"');
    const s=[content.slice(0,split),content.slice(split)].map(text=>'data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n').join('');
    return new Response(s+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  };
  async function turn(text,mind,stream=true){
    proposed=mind;
    let early;
    const reply=await brain.think(text,{behavior:{scene,mood:motor.mood},presence,stream,onPartial:line=>early=line});
    eq(reply.source,'llm');
    if(stream) eq(reply.plan.utterance.mind,early.mind);
    const compiled=compileNpcPlan(reply.plan);
    actor.play(compiled);
    return {reply,compiled};
  }
  await turn('你在想什么？',mood);
  eq(motor.mood.state,'guarded');
  const seq=[];
  for(const text of ['好。','知道了','嗯','行']){
    await turn(text,eager);
    seq.push([motor.mood.state,motor.mood.intensity]);
  }
  eq(seq,[['guarded',0.66],['guarded',0.51],['guarded',0.4],['eager',0.7]]);
  console.log('连续四句，模型每次都建议期待',seq);
  const invalid=await turn('嗯。',{state:'bad'},false);
  eq(motor.mood.state,'eager');
  eq(invalid.reply.behavior.continuity.rule,'restore');
  const pivot={...mood,to:'eager',pivot:'还是'};
  const change=await turn('其实是我误会你了。',pivot);
  actor.sample(0.02); actor.stop();
  eq(motor.mood.state,'guarded');
  actor.play(change.compiled,{startAtMs:change.compiled.motion.mind.pivotSec*1000+100});
  eq(motor.mood.state,'eager');
  const refusal=await turn('别碰我。',mood,false);
  eq(motor.mood.state,'guarded');
  eq(refusal.reply.behavior.continuity.rule,'respond');
  const player=createBehaviorPlayer({motion:{submit(){throw Error('戒备时不可伸手');}},
    scene:()=>scene,occupied:()=>false,display:()=>{}});
  player.accept({...refusal.reply.behavior,chosen:'offerHand'},600);
  eq(player.last.stage,'cancelled');
} finally { globalThis.fetch=original; }
console.log(count+' 项通过');
