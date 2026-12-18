import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { assessHand, resolveHand, handCue, worldPrompt, handPrompt } from '../src/brain/handIntent.js';
import { behaviorContext } from '../src/brain/behavior.js';
import { readEnvironment } from '../src/perceive/environment.js';
import { createBrain } from '../src/brain/index.js';

let count=0;
function eq(value,expected){assert.deepEqual(value,expected);count++;}
const p={tier:'clear',seen:true,distance:1.5,palm:true,arm:0.5};
const g={sem:'reach_out',sequence:['reach_out'],certainty:'observed',reason:'ok',conf:0.91,seenRatio:0.9};
const hand={toward:0.75,orientation:'side'};
const obj={type:'cup',id:'c',point:new Vector3(0,1,0.44),holder:'player',extra:'不送给模型'};
function read(change={},opts={}){
  return readEnvironment({objects:[{...obj,...change}],eye:new Vector3(0,1,0),forward:new Vector3(0,0,1),
    shoulder:new Vector3(0,1,0),armLength:0.5,palmSeen:true,occluded:()=>false,...opts});
}
const player={...read(),hand},npc={...read({holder:'npc'}),hand},empty={objects:[],hand};
eq(read({holder:'free'}).objects[0].possible,['track']);
eq(player.objects[0].range,'within_arm');
eq(player.objects[0].possible,['receive']);
eq(npc.objects[0].possible,['give','put_down']);
eq(read({holder:'stand',point:new Vector3(0,1,1)}).objects[0].range,'outside_arm');
eq(read({holder:'stand'},{palmSeen:false}).objects[0].possible,['pick_up']);
eq(read({point:new Vector3(0,1,-1)}).objects,[]);
eq(read({type:'unknown'}).objects,[]);
eq(read({},{palmSeen:false}).objects,[]);
eq(read({},{occluded:()=>true}).objects,[]);
eq(read({holder:'npc'},{occluded:()=>true}).objects.length,1);
eq(worldPrompt(player).includes('不送给模型'),false);
const sense=(text,world=empty,herText='')=>assessHand(text,g,p,world,{herText});
for(const [text,world,key,prior] of [
  ['要不要握个手？',empty,'handshake'],['帮我拿一下杯子',npc,'request'],
  ['先别握手',empty,'stop'],['帮我看看',empty,'uncertain'],
  ['你好',empty,'handshake'],['拉我一把',empty,'help'],['给我吧',npc,'request'],['给你',player,'offer'],
  ['好啊',empty,'handshake','握个手吗？'],['好啊',npc,'request','我递给你吗？'],
  ['别过来',npc,'stop'],['不用拉我',empty,'stop'],['给你',npc,'uncertain'],['给我',player,'uncertain'],
  ['给我球',npc,'uncertain'],['',player,'uncertain'],['给我',empty,'uncertain'],
  ['可以吗？',empty,'uncertain'],['可以吗？',player,'uncertain'],['可以吗？',npc,'uncertain'],
  ['握手',player,'uncertain'],['递给我',{...npc,objects:[...npc.objects,...npc.objects]},'uncertain'],
  ['给我',{...npc,hand:{toward:-0.1}},'uncertain']
])eq(resolveHand(sense(text,world,prior),'mock').chosen,key);
for(const patch of [{ambiguous:true},{certainty:'glimpsed'},{conf:0.1},{seenRatio:0.1},{sequence:['point_forward']}])
  eq(assessHand('你好',{...g,...patch},p,npc),null);
eq(assessHand('给我',g,{...p,seen:false},npc),null);
eq(assessHand('给我',g,p,{objects:npc.objects}),null);
eq(resolveHand(sense('可以吗？',player),'llm','uncertain').clarification,'你是想把杯子递给我吗？');
eq(resolveHand(sense('可以吗？',npc),'llm','uncertain').clarification,'你想要我手里的杯子吗？');
eq(resolveHand(sense('可以吗？',npc),'llm','uncertain',[]).clarification,null);
eq(resolveHand(sense('可以吗？',empty),'llm','uncertain').clarification,null);
const ask=sense('给我',npc);
eq(resolveHand(ask,'llm','request').target,'c');
eq(resolveHand(ask,'llm','request',[]).chosen,'uncertain');
eq(resolveHand(ask,'llm','request',player.objects).target,null);
eq(resolveHand(ask,'llm','__proto__').chosen,'uncertain');
eq(resolveHand(ask,'llm','offer').chosen,'uncertain');
eq(resolveHand(sense('别碰我'),'llm','handshake').chosen,'stop');
eq(handPrompt(ask),handPrompt(sense('你好',npc)));
eq(handCue(resolveHand(sense('你好'),'mock'),{state:'guarded',intensity:0.8}).line.includes('聊聊'),true);
const frame={scene:{...p,world:npc}};
const ctx=behaviorContext('握手',frame,p,g,null,null,sense('握手',npc));
eq(ctx.allow.includes('offerHand'),false);
eq(ctx.allow.includes('express'),false);

// 走真实的流式解析和播报锁定，只替换网络响应。
const original=globalThis.fetch;
try{
  for(const [text,reading,world,chosen,live] of [
    ['给我','request',npc,'request'],['给我','request',npc,'uncertain',[]],
    ['给我','request',empty,'uncertain'],['别碰我','offer',player,'stop'],
    ['你好','handshake',empty,'handshake'],['可以吗？','uncertain',player,'uncertain']
  ]){
    let early,prompt;
    globalThis.fetch=async (url,opts)=>{
      prompt=JSON.parse(opts.body).messages;
      const raw={turn_id:1,intent:'回应',self_check:{want_to_convey:['倾听']},
        utterance:{text:'我听见了。',mind:{state:'caring',intensity:0.6},reading,behavior:'offerHand'},timeline:[]};
      const data=JSON.stringify(raw),cut=data.indexOf(',"timeline"');
      const chunks=[data.slice(0,cut),data.slice(cut)].map(content=>
        'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('');
      return new Response(chunks+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
    };
    const brain=createBrain({persona:{},mode:'llm',llmConfig:{endpoint:'http://localhost/fixture',model:'stub'}});
    const r=await brain.think(text,{gesture:g,presence:p,behavior:{scene:{...p,world},liveObjects:()=>live},onPartial:q=>early=q});
    eq(r.behavior.understanding.requested,reading);
    eq(r.behavior.understanding.chosen,chosen);
    eq(early.behavior,'none');
    eq(early.text,r.plan.utterance.text);
    eq(r.plan.utterance.reading,chosen);
    eq(early.text==='我听见了。',reading===chosen && !r.behavior.understanding.clarification);
    eq(prompt[1].content.includes('伸出右手'),true);
  }
}finally{globalThis.fetch=original;}
console.log(count+' 项通过');
