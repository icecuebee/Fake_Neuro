// 每次新建隔离页面，主动开口前的合成玩家台词走离线大脑。只有主动决定使用在线服务。
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {extractJSON} from '../src/brain/llm.js';
if(!process.argv.includes('--live'))throw Error('真实付费测试需 --live');
const server=await createServer({server:{host:'127.0.0.1',port:5399,hmr:false,open:false},logLevel:'error'});
const root='reports/ai-01-7';
mkdirSync(root,{recursive:true});
const file=root+'/live.json';
const data=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{attempts:[],rows:[]};
const save=()=>writeFileSync(file,JSON.stringify(data,null,2)+'\n');
const cases=[
 ['borrow-friend','player',85,'close','eager'],
 ['borrow-new','player',85,'new','eager'],
 ['guarded-friend','player',85,'close','guarded'],
 ['guarded-new','player',85,'new','guarded'],
 ['share','npc',20,'close','caring','我有点口渴。'],
 ['own-need','npc',95,'close','caring','我有点口渴。'],
 ['help','player',20,'known','caring','我现在腾不出手。'],
 ['competing','player',95,'known','caring','我现在腾不出手。']
].map(([id,holder,level,relation,mood,cue])=>({id,holder,level,relation,mood,cue}));
let browser;
async function trial(base,c){
 const p=await browser.newPage({viewport:{width:400,height:400}});
 let received=null,allowed=false,raw=null,readResponse;
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',route=>{
   const r=route.request(),url=new URL(r.url());
   if(url.origin!==new URL(base).origin)return route.abort();
   if(url.pathname!=='/__npc_llm/chat/completions')return route.continue();
   if(!allowed||data.attempts.includes(c.id)||data.attempts.length>=8)return route.abort();
   const {messages}=r.postDataJSON();
   if(messages.length!==2 || !messages[0].content.includes('决定要不要主动开口') ||
      !messages[1].content.startsWith('NPC 口渴程度') ||
      !messages[1].content.includes(c.holder==='npc'?'杯子在你手中':'杯子在玩家手中'))return route.abort();
   data.attempts.push(c.id);save();
   return route.continue();
 });
 p.on('response',r=>{
   if(!r.url().endsWith('/__npc_llm/chat/completions'))return;
   received=r.status();
   readResponse=r.json().then(json=>{
     const u=extractJSON(json.choices[0].message.content);
     raw={choice:u.choice,text:u.text,gesture:u.gesture};
   }).catch(()=>{});
 });
 try{
   await p.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'llm',local:true,tts:false,debug:false})));
   await p.goto(base+'?pair=AA',{timeout:90000});
   await p.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
   await p.evaluate(async c=>{
     const n=window.__npc;
     if(n.brain.mode!=='llm'||!n.brain.ready)throw Error('真实服务未连接');
     n.setIdle(false);n.setRecall(false);n.setReaction(false);n.setAttentionGate(false);n.rig.setHeadTurn(false);
     n.stage.renderer.setSize(160,160,false);
     document.querySelector('#cup-relation').value=c.relation;
     document.querySelector('#cup-restart').click();
     n.body.teleport(0,1.6,Math.PI);
     n.intentScene.set(c.holder);
     n.rig.motor.preview(c.mood,0.85);
     const range=document.querySelector('#need-thirst');
     range.value=c.level;range.dispatchEvent(new Event('input'));
   },c);
   await p.waitForFunction(()=>__npc.perception.entities[0]?.visibility==='clear' && __npc.environment.objects.length===1,null,{timeout:15000});
   allowed=true;
   await p.evaluate(async c=>{
     const n=window.__npc;
     document.querySelector('#initiative-on').click();
     if(c.cue){
       n.brain.setMode('mock');
       try{await n.send(c.cue);}finally{n.brain.setMode('llm');}
     }
   },c);
   await p.waitForFunction(()=>__npc.initiative.last||__npc.initiative.used && !__npc.initiative.status.includes('正在考虑'),null,{timeout:48000});
   if(readResponse)await readResponse;
   const rec=await p.evaluate(()=>({state:__npc.initiative,after:__npc.intentScene.holder,
      speech:__npc.recorder.entries.filter(e=>e.source==='initiative').map(e=>e.plan.utterance.text),
      motion:__npc.exchange.active}));
   data.rows.push({...c,...rec,raw,received,errors});save();
   console.log(c.id,received,raw?.choice,raw?.text,rec.state.status);
   assert.equal(received,200);
   assert.equal(rec.state.used,1);
   assert.equal(rec.after,c.holder);
   assert.equal(rec.motion,false);
   assert.deepEqual(errors,[]);
 }finally{await p.close();}
}
try{
 await server.listen();
 const base=server.resolvedUrls.local[0];
 const s=await(await fetch(base+'__npc_llm/status')).json();
 assert.ok(s.ready&&s.host==='api.deepseek.com'&&s.model==='deepseek-flash');
 data.provider=s.host;data.model=s.model;
 browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 for(const c of cases)if(!data.attempts.includes(c.id)&&data.attempts.length<8)await trial(base,c);
}finally{await browser?.close();await server.close();}
