import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { createBrain } from '../src/brain/index.js';
import { createCupControl } from '../src/interaction/cupControl.js';
import { readEnvironment } from '../src/perceive/environment.js';
import { behaviorContext,localChoice } from '../src/brain/behavior.js';

let count=0;
const eq=(a,b)=>{assert.deepEqual(a,b);count++;};
const cup={id:'cup-1',holder:'stand',type:'cup',point:new Vector3(1,1,1)};
const read=(extra={})=>readEnvironment({objects:[cup],eye:new Vector3(0,1,0),forward:new Vector3(0,0,1),
  occluded:()=>false,locateCup:true,...extra});
eq(read({locateCup:false}).objects.length,0);
eq(read().objects[0].holder,'stand');
eq(read({occluded:()=>true}).objects.length,0);
eq(read({forward:new Vector3(0,0,-1)}).objects.length,0);
const world=read(), input='杯子在台上';
const frame={scene:{world}};
for(const text of [input,'水杯放在台子上。','台座上有个杯子','拿一下杯子','帮我拿杯子。','你能不能帮我拿一下杯子？','你能帮我拿杯子吗？']){
  eq(localChoice(behaviorContext(text,frame),text),'pickupCup');
}
for(const text of ['杯子在台上吗？','杯子不在台上','你不能拿杯子','如果你能拿杯子吗？','杯子在台上，先别拿','我自己去拿杯子','杯子在台上，别动','杯子在台上，你等一下','你好']){
  eq(localChoice(behaviorContext(text,frame),text)==='pickupCup',false);
}

// 本地 SSE 固定回复，覆盖先出口的台词和整包动作的一致性。
const original=globalThis.fetch;
try{
  async function turn(reply,behavior,text=input,live=world.objects,scene=frame.scene){
    let early;
    globalThis.fetch=async()=>{
      const raw={turn_id:1,intent:'回应',self_check:{want_to_convey:['倾听']},
        utterance:{text:reply,behavior},timeline:[]};
      const data=JSON.stringify(raw),cut=data.indexOf(',"timeline"');
      const chunks=[data.slice(0,cut),data.slice(cut)].map(content=>
        'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('');
      return new Response(chunks+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
    };
    const brain=createBrain({persona:{},mode:'llm',llmConfig:{endpoint:'http://localhost/fixture',model:'stub'}});
    const r=await brain.think(text,{behavior:{...frame,scene,liveObjects:()=>live},onPartial:q=>early=q});
    eq(r.validation.ok,true);
    eq(early.text,r.plan.utterance.text);
    eq(early.behavior,r.behavior.chosen);
    return r;
  }
  const npcCup=[{...world.objects[0],id:'cup-9',type:'cup',holder:'npc'}];
  const scene={world:{objects:npcCup},exchange:{ready:true,allowSpeech:true}};
  eq((await turn('行吧。','nod','把杯子给我',npcCup,scene)).behavior.exchange.chosen,'transfer');
  eq((await turn('我不给。','shake','把杯子给我',npcCup,scene)).behavior.exchange.chosen==='transfer',false);
  eq((await turn('行吧。','nod','把杯子给我',[],scene)).behavior.exchange.chosen==='transfer',false);
  for(const [text,ok] of [['帮我把杯子递过来。',true],['能不能把杯子给我？',true],['不要把杯子给我。',false],['我把杯子给你',false]]){
    const brain=createBrain({persona:{},mode:'mock'});
    const result=await brain.think(text,{behavior:{scene}});
    eq(result.behavior.exchange?.chosen==='transfer',ok);
  }

  for(const [line,key] of [['我自己去拿。','none'],['好，我这就拿。','nod'],['好。','pickupCup'],['不用，我自己去拿吧。',undefined]]){
    const r=await turn(line,key);
    eq(r.behavior.pickup.target,cup.id);
    eq(r.behavior.chosen,'pickupCup');
    eq(r.plan.utterance.text,line);
  }
  for(const [line,key] of [['知道了。','none'],['我自己去拿吗？','pickupCup'],['我不想拿。','pickupCup'],
      ['我待会去拿。','pickupCup'],['如果需要，我自己去拿。','none'],['帮我拿。','none'],['我自己去拿书。','none']]){
    eq((await turn(line,key)).behavior.pickup,undefined);
  }
  for(const [text,live] of [['杯子在台上，别拿'],[input,[]],[input,[{...world.objects[0],id:'cup-2'}]],
      [input,[{...world.objects[0],holder:'player'}]],[input,[...world.objects,{...world.objects[0],id:'cup-3'}]]]){
    const r=await turn('我自己去拿。','pickupCup',text,live);
    eq(r.behavior.pickup,undefined);
    eq(r.plan.utterance.text.includes('我自己去拿'),false);
  }
}finally{globalThis.fetch=original;}

const prior=globalThis.document;
try{
  globalThis.document={getElementById:()=>({})};
  let waits=true,sees=true,starts=0;
  const scene={holder:'stand',binding:()=>({point:cup.point})};
  const lab={active:false,start(mode){eq(mode,'move');this.active=true;starts++;return true;},
    state:{phase:'pickup',count:0},stop(){this.active=false;}};
  const ctrl=createCupControl({scene,interactions:{exchange:lab},occupied:()=>waits,standVisible:()=>sees});
  function send(source='llm',ok=true){
    const pickup={source,chosen:'pickup',target:cup.id,from:'stand',to:'npc'};
    ctrl.accept({behavior:{pickup},source,validation:{ok}});ctrl.update();return pickup;
  }
  eq(send('fallback').stage,'dialogue');
  eq(send('llm',false).stage,'dialogue');
  const pending=send();
  eq(pending.stage,'queued');
  waits=false;sees=false;ctrl.update();
  eq(pending.stage,'cancelled');eq(starts,0);
  sees=true;
  const job=send();
  eq(job.stage,'running');ctrl.cancel();
  eq(job.finalHolder,'stand');eq(lab.active,false);
  const held=send();
  lab.state={phase:'lift',count:1,changes:['npc']};scene.holder='npc';ctrl.cancel();
  eq(held.finalHolder,'npc');eq(held.count,1);
}finally{
  if(prior)globalThis.document=prior;
  else delete globalThis.document;
}
console.log(count+' 项通过');
