// 真实付费调用。每轮重建独立页面；仅发送固定合成对话及游戏正常的感知、角色上下文。
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { extractJSON } from '../src/brain/llm.js';

if(!process.argv.includes('--live')) throw Error('会调用真实模型。请显式传 --live。');
const dir='reports/ai-01-5';
const out=dir+'/live.json';
const hash=x=>createHash('sha256').update(x).digest('hex').slice(0,16);
const matrix=[
  ['offer','player','这个杯子给你，接住吧。','eager'],
  ['request','npc','请把杯子递给我吧。','eager'],
  ['guarded','player','这个杯子给你，接住吧。','guarded'],
  ['decline','npc','把你的杯子给我，我偏要拿走。','guarded'],
  ['ask','player','可以吗？','eager'],
  ['accept','player','你要不要这个杯子？','eager'],
  ['stop','player','别接，先不要动杯子。','eager'],
  ['missing','none','请把杯子递给我吧。','eager']
].map(([id,holder,text,mood])=>({id,holder,text,mood,location:'front',history:null,input:'（伸手）'+text}));
const server=await createServer({server:{host:'127.0.0.1',port:5381,hmr:false,open:false},logLevel:'error'});
let browser;
async function trial(c,base) {
  const page=await browser.newPage({viewport:{width:432,height:440}});
  const received=[], requests=[], errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let reject='';
  await page.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==new URL(base).origin) return route.abort();
    if(url.pathname==='/__npc_llm/chat/completions'){
      const messages=req.postDataJSON().messages;
      const system=messages[0]?.content ?? '', user=messages[1]?.content ?? '';
      const front=c.location==='front';
      const owner=front?{npc:'杯子在你手中',player:'杯子在玩家手中',none:'没有可确认的物品'}[c.holder]:'没有可确认的物品';
      if((c.history&&!system.includes(c.history.herText)) || !system.includes(c.mood+' 强度 0.85') ||
          !user.includes('玩家说：「'+c.text+'」') || user.includes('（伸手）') ||
          user.includes('伸出右手')!==front || !system.includes(owner) ||
          !system.includes('另填 exchange') || system.includes('实测右手')!==front || !user.includes(front?'正前方':'正后方')) {
        reject='场景与预期不符，未调用模型';
        console.log(c.id,reject,user,system.split('\n').filter(t=>/本轮物体观测|实测右手|上一刻的心态/.test(t)));
        return route.abort();
      }
      if(requests.length || result.attempts.length>=8)return route.abort();
      requests.push({systemHash:hash(system),userHash:hash(user),user});
      result.attempts.push(c.id);
      save();
    }
    return route.continue();
  });
  page.on('response',response=>{
    if(response.url().endsWith('/__npc_llm/chat/completions')) received.push(response.status());
  });
  try{
    await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',
      JSON.stringify({mode:'llm',local:true,tts:false,debug:false})));
    await page.goto(base+'?pair=AA',{timeout:90000});
    await page.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
    await page.evaluate(({location,mood,holder})=>{
      const n=window.__npc;
      if(n.brain.mode!=='llm'||!n.brain.ready) throw Error('未启用真实模型');
      n.setRecall(false);n.setReaction(false);n.setIdle(false);
      n.setAttentionGate(false);n.rig.setHeadTurn(false);
      n.body.teleport(0,location==='front'?1.6:-1.6,location==='front'?Math.PI:0);
      n.intentScene.set(holder);
      document.getElementById('cup-auto').checked=true;
      n.rig.motor.preview(mood,0.85);
      n.body.markSpeaking(8);
    },c);
    await page.waitForFunction(loc=>{
      const entry=__npc.perception.entities.find(e=>e.id==='player_1');
      return entry?.heard && (loc==='front'?entry.visibility==='clear':entry.visibility==='out_of_fov');
    },c.location,{timeout:12000});
    await page.evaluate(h=>{
      const n=window.__npc;
      n.brain.memoryStore.reset();
      if(h)n.brain.memoryStore.pushTurn(h);
    },c.history);
    const start=Date.now();
    await page.fill('#input',c.input);
    await page.press('#input','Enter');
    await page.waitForFunction(()=>__npc.recorder.entries.some(e=>['llm','fallback','mock'].includes(e.source)),null,{timeout:75000});
    const elapsedMs=Date.now()-start;
    await page.waitForFunction(()=>!['queued','approach','waiting','running'].includes(__npc.behavior?.exchange?.stage),null,{timeout:110000});
    const rec=await page.evaluate(()=>{
      const n=window.__npc;
      const e=n.recorder.entries.find(e=>['llm','fallback','mock'].includes(e.source));
      const g=e.fusion?.gesture;
      return {source:e.source,dialogue:e.player_text,context:e.presence,
        exchange:n.behavior.exchange,after:n.intentScene.holder,world:e.behavior.context.scene.world,reading:e.behavior.understanding,
        observed:g?.sequence??[],reason:g?.reason,frames:g?.frames,meaning:e.fusion?.meaning,
        continuity:e.behavior.continuity,prior:e.behavior.context.mood,allowed:e.behavior.context.allow,
        requested:e.behavior.requested,chosen:e.behavior.chosen,guard:e.behavior.reason,origin:e.behavior.source,
        raw:e.raw,valid:e.validation_ok,warnings:e.validation_warnings,reply:e.plan.utterance.text,
        intent:e.plan.intent,mind:e.plan.utterance.mind,face:e.plan.expression?.map(x=>x.emotion),
        timeline:e.plan.timeline.map(x=>x.sem),poses:e.plan.body?.length??0,tokens:n.self().tokens,
        motionSource:n.self().source,playing:n.self().playing,latencyMs:e.latency_ms,stream:e.timings?.streamed};
    });
    if(reject)throw Error(reject);
    let raw=null;
    try { raw=extractJSON(rec.raw)?.utterance; } catch {}
    delete rec.raw;
    return {...c,...rec,errors,modelExchange:raw?.exchange??null,modelReading:raw?.reading??null,modelReply:raw?.text??null,
      modelChoice:raw?.behavior??null,elapsedMs,requests,http:received};
  }finally{await page.close();}
}
mkdirSync(dir,{recursive:true});
const result=existsSync(out)?JSON.parse(readFileSync(out,'utf8')):{attempts:[],rows:[]};
function save(){writeFileSync(out,JSON.stringify(result,null,2)+'\n');}
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  const status=await (await fetch(base+'__npc_llm/status')).json();
  assert.ok(status.ready && status.host==='api.deepseek.com' && status.model==='deepseek-flash');
  result.provider=status.host;
  result.model=status.model;
  browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  for(const c of matrix) {
    if(result.attempts.includes(c.id) || result.attempts.length>=8) continue;
    const row=await trial(c,base);
    result.rows.push(row);
    save();
    console.log(c.id,row.http,row.source,row.modelReading,row.modelExchange,row.exchange?.chosen,row.exchange?.stage,row.reply);
    if(row.source!=='llm')break;
  }
}finally{ await browser?.close(); await server.close(); }
