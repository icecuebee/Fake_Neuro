import assert from 'node:assert/strict';
import {createBrain} from '../src/brain/index.js';
import {toPlayerLine} from '../src/link/inbox.js';
import {createCupControl} from '../src/interaction/cupControl.js';

let calls=0;
globalThis.fetch=async (url,{signal})=>{
  calls++;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('unexpected delay')),1000);
    signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});
  });
};
const config={mode:'llm',persona:{},llmConfig:{endpoint:'http://localhost/test',model:'fixture'}};
let pickup;
for(const holder of ['npc','stand','player']){
  const world={objects:[{id:'cup-2',type:'cup',holder,possible:['pick_up']}]};
  const line=toPlayerLine({version:1,kind:'voice',actions:[],utterance:'杯子给我。'});
  const result=await createBrain(config).think(line.text,{localCommands:true,
    behavior:{scene:{world,exchange:{ready:true,allowSpeech:true,holder}}}});
  assert.equal(calls,0);
  assert.equal(result.validation.ok,true);
  if(holder==='npc')assert.equal(result.behavior.exchange.chosen,'transfer');
  if(holder==='stand'){pickup=result;assert.ok(result.behavior.pickup.passAfter);}
  if(holder==='player')assert.match(result.plan.utterance.text,/已经在你手上/);
  console.log(holder,result.latencyMs,result.plan.utterance.text);
}
const timeout=await createBrain(config).think('今天天气怎么样？',{requestBudgetMs:80});
assert.equal(timeout.failure,'timeout');
assert.ok(timeout.latencyMs<800);
globalThis.document={getElementById:()=>({checked:true})};
const scene={id:'cup-2',holder:'stand',binding:()=>({})};
const lab={active:false,stop(){this.active=false;},start(mode){this.active=true;this.mode=mode;return true;}};
const control=createCupControl({scene,body:{movingByKey:false,speed:0},interactions:{exchange:lab},
  navigation:{begin(){},issue(){},movementIssue(){},step(){return {};},finish(){}},
  clearPath:()=>true,visible:()=>true,occupied:()=>false,standVisible:()=>true});
control.accept(pickup);control.update(.016);
assert.equal(lab.mode,'move');
lab.state={phase:'done',elapsed:2,count:1};
scene.holder='npc';control.update(.016);control.update(.016);
assert.equal(lab.mode,'take');
scene.holder='player';control.update(.016);
assert.ok(!control.active);
console.log('Local chain and timeout OK');
