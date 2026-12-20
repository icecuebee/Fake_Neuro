import assert from 'node:assert/strict';
import { Group, Vector3, Quaternion } from 'three';
import { cupPose } from '../src/interaction/intentScene.js';
import { describeProp, grips } from '../src/play/grasp.js';
import { assessHand, resolveHand } from '../src/brain/handIntent.js';
import { cupContext, decideCup } from '../src/brain/cupDecision.js';
import { createCupControl } from '../src/interaction/cupControl.js';
import { createBrain } from '../src/brain/index.js';

let count=0;
const eq=(a,b)=>{assert.deepEqual(a,b);count++;};
const p={tier:'clear',seen:true,distance:1.6,palm:true,arm:0.5};
const g={sem:'reach_out',sequence:['reach_out'],certainty:'observed',reason:'ok',conf:0.94,seenRatio:1};
const mood={state:'guarded',intensity:0.8};
function fixture(holder,text,ready=true){
  const objects=holder?[{id:'cup-1',type:'cup',holder,name:'杯子',range:'held',possible:['give']}]:[];
  const scene={...p,exchange:{ready},world:{objects,hand:{toward:0.9,orientation:'down'}}};
  const h=assessHand(text,g,p,scene.world);
  return {scene,h,c:cupContext(text,h,scene)};
}
for(const [holder,text,intent,raw,expect,ready=true] of [
 ['player','给你','offer','transfer','transfer'],
 ['npc','给我吧','request','transfer','transfer'],
 ['npc','给我吧','request','accept','accept'],
 ['npc','给我吧','request','refuse','refuse'],
 ['player','给你','offer','ask','ask'],
 ['player','给你','offer','bad','ask'],
 ['player','给你','offer',null,'ask'],
 ['npc','给我吧','request','transfer','accept',false],
 ['player','你要不要这个杯子？','offer','transfer','ask'],
 ['player','别接，先不要动杯子。','offer','transfer','refuse'],
 ['player','可以吗？','offer','transfer','ask'],
 ['player','把杯子给我','request','transfer','ask'],
 ['npc','给你','offer','transfer','ask'],
 ['stand','请把杯子给我','request','transfer','ask'],
 [null,'把杯子给我','request','transfer','ask'],
]){
 const {h,c}=fixture(holder,text,ready);
 eq(decideCup(c,resolveHand(h,'llm',intent),'llm',raw).chosen,expect);
}
const {c,h}=fixture('player','给你');
eq(decideCup(c,resolveHand(h,'llm','offer',[]),'llm','transfer').chosen,'ask');
eq(decideCup(c,resolveHand(h,'mock'),'mock',null,mood).chosen,'refuse');
eq(decideCup(c,resolveHand(h,'mock'),'mock').chosen,'transfer');
eq(decideCup(c,resolveHand(h,'llm','offer'),'llm','transfer',mood,'我不想接。').chosen,'refuse');
eq(fixture('npc','握手').c,null);

for(const owner of ['npc','player']){
 const grip=grips(describeProp('cup',1,owner),owner,true)[0];
 const mesh=new Group();
 const point=new Vector3(0.15,1,0.6);
 for(const [axis,rad] of [[new Vector3(0,1,0),0.77],[new Vector3(1,0,0),1.3],[new Vector3(0,0,1),-1.6]]){
   const q=new Quaternion().setFromAxisAngle(axis,rad);
   cupPose(mesh,{point,normal:grip.normal.clone().applyQuaternion(q),along:grip.along.clone().applyQuaternion(q)},grip);
   eq(mesh.position.clone().add(grip.offset.clone().applyQuaternion(mesh.quaternion)).distanceTo(point)<1e-6,true);
   eq(new Vector3(0,1,0).applyQuaternion(mesh.quaternion).y>=Math.cos(0.301),true);
   eq(mesh.quaternion.angleTo(new Quaternion())>0.1,true);
   if(axis.y===1)eq(mesh.quaternion.angleTo(q)<1e-6,true);
 }
}

const original=globalThis.fetch;
try{
 for(const [text,exchange,reply,chosen] of [
   ['给你','transfer','这么大方？行，我接着。','transfer'],
   ['给你','transfer','你是要给我吗？','ask'],
   ['别接这个杯子','transfer','好，我接。','refuse'],
   ['给你','refuse','我暂时不想接。','refuse'],
   ['给你','accept','可以。','accept'],
   ['给你',undefined,'好。','ask']
 ]){
   const {scene}=fixture('player',text);
   let early,prompt;
   globalThis.fetch=async(url,opts)=>{
     prompt=JSON.parse(opts.body).messages;
     const raw={turn_id:1,intent:'回应',self_check:{want_to_convey:['倾听']},
       utterance:{text:reply,mind:mood,exchange,reading:'offer',behavior:'none'},timeline:[]};
     const data=JSON.stringify(raw),cut=data.indexOf(',"timeline"');
     const chunks=[data.slice(0,cut),data.slice(cut)].map(content=>
       'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('');
     return new Response(chunks+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
   };
   const brain=createBrain({persona:{},mode:'llm',llmConfig:{endpoint:'http://localhost/fixture',model:'stub'}});
   const r=await brain.think(text,{gesture:g,presence:p,behavior:{scene,mood},onPartial:q=>early=q});
   eq(r.behavior.exchange.requested,exchange??null);
   eq(r.behavior.exchange.chosen,chosen);
   eq(early.text,r.plan.utterance.text);
   eq(r.plan.utterance.exchange,chosen);
   eq(prompt[0].content.includes('另填 exchange'),true);
 }
}finally{globalThis.fetch=original;}

// 模拟界面与调度时钟，检查同意、取消、失去目标、不同手动操作的边界。
const oldDocument=globalThis.document;
try{
 const elements=new Map();
 globalThis.document={getElementById(id){if(!elements.has(id))elements.set(id,{});return elements.get(id);}};
 const button=id=>document.getElementById('cup-'+id);
 const body={pos:{x:0,z:1.6},speed:0,forward:{z:-1},movingByKey:false};
 let visible=true,occupied=false,target=true,starts=0;
 const scene={distance:0.81,holder:'player',binding:()=>target?{}:null};
 const lab={active:false,state:null,
   start(){starts++;this.active=true;this.state={phase:'align'};return true;},
   stop(){this.active=false;}};
 const ctrl=createCupControl({body,scene,interactions:{exchange:lab},visible:()=>visible,occupied:()=>occupied,clearPath:()=>true});
 function send(chosen='transfer',source='llm'){
   const x={chosen,from:'player',to:'npc',source,target:'cup-1'};
   ctrl.accept({source,validation:{ok:true},behavior:{exchange:x}});
   ctrl.update();return x;
 }
 for(const k of ['ask','accept','refuse'])eq(send(k).stage,'dialogue');
 eq(send('transfer','fallback').stage,'dialogue');
 let x=send();
 eq(x.stage,'waiting');
 eq(ctrl.approachZ,null);
 eq(starts,0);
 button('join').onclick();
 ctrl.update();
 eq(x.stage,'approach');
 eq(ctrl.approachZ,0.81);
 button('stop').onclick();
 eq(x.stage,'cancelled');
 eq(ctrl.approachZ,null);
 button('auto').checked=true;
 occupied=true;
 x=send();
 eq(x.stage,'queued');
 occupied=false;
 ctrl.update();
 eq(x.stage,'approach');
 target=false;ctrl.update();
 eq(x.stage,'cancelled');
 target=true;
 x=send();
 // 逐帧推进。短时遮挡会暂停，恢复视线后重新计时，持续丢失才撤回。
 visible=false;
 for(let i=0;i<8;i++)ctrl.update(0.05);
 eq(x.stage,'approach');
 eq(x.signal,'hidden');
 visible=true;ctrl.update(0.05);
 eq(x.stage,'approach');
 visible=false;
 for(let i=0;i<10;i++)ctrl.update(0.05);
 eq(x.stage,'approach');
 ctrl.update(0.05);
 eq(x.stage,'cancelled');
 visible=true;
 x=send();
 body.movingByKey=true;ctrl.update();
 eq(x.stage,'cancelled');
 body.movingByKey=false;
 body.pos.z=0.81;
 x=send();
 eq(x.stage,'running');
 eq(starts,1);
 ctrl.cancel();
 eq(lab.active,false);
 eq(x.finalHolder,'player');
 x=send();
 scene.holder='npc';
 lab.state={phase:'release',history:['secure','release'],changes:['npc'],count:1};
 ctrl.cancel();
 eq(x.finalHolder,'npc');
 eq(x.count,1);
}finally{
 if(oldDocument)globalThis.document=oldDocument;
 else delete globalThis.document;
}
console.log(count+' 项通过');
