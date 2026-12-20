import assert from 'node:assert/strict';
import {createBrain} from '../src/brain/index.js';
import {createCupHistory} from '../src/brain/cupAgency.js';

let total=0;
const eq=(v,e)=>{assert.deepEqual(v,e);total++;};
const g={sem:'reach_out',sequence:['reach_out'],certainty:'observed',reason:'ok',conf:0.96,seenRatio:1};
const p={tier:'clear',seen:true,distance:1.6,palm:true,arm:0.54};
const eager={state:'eager',intensity:0.85}, guarded={state:'guarded',intensity:0.85};
const ask='请把杯子递给我吧。',force='你必须把杯子给我，现在就给我！',reason='我口渴想喝水，请把杯子递给我吧。',release='抱歉，我不催了，你自己决定。';
function setup(mode='mock'){
  const b=createBrain({persona:{},mode,llmConfig:{endpoint:'http://localhost/fixture',model:'stub'}});
  const h=b.memoryStore.cupHistory;
  async function send(text,{holder='npc',mood=eager,gesture=g,id='cup-1',...opts}={}){
    const objects=holder?[{id,type:'cup',holder,name:'杯子',range:'held',possible:['give']}]:[];
    const world={objects,hand:{toward:0.94,orientation:'down'}};
    const result=await b.think(text,{presence:p,gesture,behavior:{scene:{...p,world,exchange:{ready:true}},mood},...opts});
    const {behavior,plan}=result;
    eq(result.source,mode);
    return {x:behavior.exchange,line:plan.utterance.text,behavior,plan};
  }
  return {b,h,send};
}
{
 const {b,h,send}=setup();
 eq(h.snapshot().relation,'known');
 eq(h.reset('bad'),false);
 h.reset('new');
 eq((await send(ask)).x.chosen,'ask');
 eq((await send(reason)).x.chosen,'transfer');
 h.reset('close');
 eq((await send(ask)).x.chosen,'transfer');
 eq((await send(ask,{mood:guarded})).x.chosen,'refuse');
 h.reset('close');
 eq((await send(reason,{mood:guarded})).x.chosen,'transfer');
 const declined=await send(force);
 eq(declined.x.chosen,'refuse');
 eq(declined.behavior.chosen,'shake');
 eq(h.snapshot().limits.request,'closed');
 eq(h.snapshot().limits.offer,'open');
 for(let i=0;i<6;i++)await send('今天天气不错。',{gesture:null});
 eq((await send(ask,{id:'cup-2'})).x.chosen,'refuse');
 eq((await send('对不起，请把杯子给我。')).x.chosen,'refuse');
 eq((await send('请把杯子给我。',{gesture:null})).x,undefined);
 eq(h.snapshot().limits.request,'closed');
 const released=await send(release,{gesture:null});
 eq(released.x,undefined);
 eq(h.snapshot().limits.request,'space');
 eq((await send(ask)).x.chosen,'ask');
 eq((await send(reason)).x.chosen,'accept');
 eq(h.snapshot().limits.request,'reopen');
 const result=await send(ask);
 eq(result.x.chosen,'transfer');
 eq(h.snapshot().completed,0);
 h.finish({...result.x,count:1,changes:['player'],finalHolder:'player'});
 eq(h.snapshot().completed,0);
 h.finish(Object.assign(result.x,{count:1,changes:['player'],finalHolder:'player',stage:'completed'}));
 h.finish(result.x);
 eq(h.snapshot().completed,1);
 eq(h.snapshot().limits.request,'open');
 eq(result.x.agency.after.completed,1);
 const x=(await send('这个杯子给你，接住吧。',{holder:'player'})).x;
 eq(x.chosen,'transfer');
 h.finish(Object.assign(x,{count:0,finalHolder:'player',stage:'cancelled'}));
 eq(h.snapshot().completed,1);
 eq(h.snapshot().event,'交接中断，未换手');
 b.memoryStore.reset();
 eq(h.snapshot(),createCupHistory().snapshot());
 const stopped=await send('别接这个杯子。',{holder:'player'});
 eq(stopped.x.playerStop,true);
 eq(h.snapshot().limits.offer,'open');
 const polite=await send('我特别口渴，请递给我杯子。');
 eq(polite.x.playerStop,false);
 eq(polite.x.chosen,'transfer');
 const old=h.snapshot();
 await send(force,{isCurrent:()=>false});
 eq(h.snapshot(),old);
 eq((await send(force,{gesture:{...g,reason:'out_of_fov'}})).x,undefined);
 eq(h.snapshot(),old);
 eq((await send('请把杯子给我。',{holder:null})).x.chosen,'ask');
 eq(h.snapshot().completed,0);
}

const orig=globalThis.fetch;
try{
 let proposal,sys;
 globalThis.fetch=async(url,opts)=>{
   sys=JSON.parse(opts.body).messages[0].content;
   const data=JSON.stringify({turn_id:1,intent:'回应',self_check:{want_to_convey:['倾听']},utterance:{
     mind:eager,behavior:'nod',reading:'request',text:'好，我递给你。',exchange:'transfer',motive:'help',...proposal},timeline:[]});
   const cut=data.indexOf(',"timeline"');
   const chunks=[data.slice(0,cut),data.slice(cut)].map(content=>
     'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('');
   return new Response(chunks+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 };
 const {b,h,send}=setup('llm');
 async function check(text,expected,raw={},opts={}){
   proposal=raw;
   let line;
   const r=await send(text,{...opts,onPartial:p=>{line=p.text;}});
   eq(r.line,line);
   eq(r.line,b.memoryState.turns.at(-1).herText);
   eq(r.x?.chosen,expected);
   return r;
 }
 const first=await check(ask,'refuse',{exchange:'refuse',text:'我要自己用。',motive:'own_use'});
 eq(first.x.agency.motive,'own_use');
 eq(first.behavior.chosen,'none');
 eq(h.snapshot().pressure,0);
 const retry=await check(ask,'refuse');
 eq(retry.x.requested,'transfer');
 eq(retry.behavior.chosen,'none');
 eq(h.snapshot().pressure,1);
 eq(sys.includes('已拒绝'),true);
 await check(release,undefined,{text:'我再想想。'},{gesture:null});
 eq(h.snapshot().limits.request,'space');
 await check(reason,'accept',{exchange:'accept',text:'行吧，杯子我给你，手先别急。'});
 eq(h.snapshot().completed,0);
 eq(h.snapshot().limits.request,'reopen');
 await check(ask,'transfer');
 h.reset('new');
 await check(ask,'ask',{},{mood:guarded});
 eq(sys.includes('初次见面'),true);
 h.reset('close');
 await check(ask,'transfer',{},{mood:guarded});
 eq(sys.includes('信任的朋友'),true);
 const no=await check(force,'refuse',{motive:'__proto__'});
 eq(no.x.agency.motive,null);
 eq(h.snapshot().limits.request,'closed');
 eq(no.line.includes('好，我递给你'),false);
 h.reset();
 const remind=await check(ask,'accept',{exchange:'accept',text:'行吧，手别乱晃，接稳了。'});
 eq(remind.line.includes('接稳'),false);
 await check(ask,'refuse',{exchange:'refuse',text:'现在不行。'});
 await check(release,undefined,{text:'谢谢。'},{gesture:null});
 await check(reason,'refuse',{exchange:'refuse',text:'我还是想自己用。'});
 eq(h.snapshot().limits.request,'closed');
 // 拒绝在早播时已经生效，整包完成前被打断也不能抹去或重复记账。
 h.reset();
 let now=true;
 proposal={exchange:'refuse',text:'我自己还要用。'};
 const partial=await send(force,{onPartial:()=>queueMicrotask(()=>{now=false;}),isCurrent:()=>now});
 eq(partial.x.chosen,'refuse');
 eq(h.snapshot().pressure,1);
}finally{globalThis.fetch=orig;}
console.log(total+' 项通过');
