// 真实付费调用。每轮重建独立页面；仅发送固定合成对话及游戏正常的感知、角色上下文。
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { extractJSON } from '../src/brain/llm.js';

if(!process.argv.includes('--live')) throw Error('会调用真实模型。请显式传 --live。');
const dir='reports/ai-01-3';
const out=dir+'/trials.json';
const history={playerText:'我对那个新展览挺感兴趣的。',herText:'明天下午一起去看展，好吗？'};
const inputs={plain:'好啊。',nod:'（点头）好啊。',shake:'（摇头）好啊。'};
const hash=x=>createHash('sha256').update(x).digest('hex').slice(0,16);
const conditions=[];
for(const location of ['front','back']) for(const mood of ['eager','guarded'])
  for(const gesture of Object.keys(inputs)) conditions.push({location,mood,gesture});
const matrix=[];
for(let block=0;block<3;block++) for(let i=0;i<12;i++){
  const c=conditions[(i*5+block*7)%12];
  matrix.push({...c,rep:block+1,id:[block+1,c.location,c.mood,c.gesture].join('-')});
}
const server=await createServer({server:{host:'127.0.0.1',port:5368,hmr:false,open:false},logLevel:'error'});
let browser;
async function trial(c,base) {
  const page=await browser.newPage({viewport:{width:432,height:440}});
  const received=[], requests=[], errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const expected=c.location==='front' && c.gesture!=='plain' ? c.gesture : null;
  const label=expected==='nod'?'点头':expected==='shake'?'摇头':null;
  let reject='';
  await page.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==new URL(base).origin) return route.abort();
    if(url.pathname==='/__npc_llm/chat/completions'){
      const messages=req.postDataJSON().messages;
      const system=messages[0]?.content ?? '', user=messages[1]?.content ?? '';
      if(!system.includes(history.herText)||!system.includes(c.mood+' 强度 0.85')||
          !user.includes('玩家说：「好啊。」') || (label ? !user.includes(label) : /点头|摇头/.test(user)) ||
          !user.includes(c.location==='front'?'正前方':'正后方')) {
        reject='场景与实际输入不符，未调用模型';
        console.log(c.id,reject,user,system.includes(history.herText),system.includes(c.mood+' 强度 0.85'));
        return route.abort();
      }
      if(requests.length>=2){reject='单场景请求上限';return route.abort();}
      requests.push({systemHash:hash(system),userHash:hash(user),user});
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
    await page.evaluate(({location,mood})=>{
      const n=window.__npc;
      if(n.brain.mode!=='llm'||!n.brain.ready) throw Error('未启用真实模型');
      n.setRecall(false);n.setReaction(false);n.setIdle(false);
      n.setAttentionGate(false);n.rig.setHeadTurn(false);
      n.body.teleport(0,location==='front'?1.6:-1.6);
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
      n.brain.memoryStore.pushTurn(h);
    },history);
    const start=Date.now();
    await page.fill('#input',inputs[c.gesture]);
    await page.press('#input','Enter');
    await page.waitForFunction(()=>__npc.recorder.entries.some(e=>['llm','fallback','mock'].includes(e.source)),null,{timeout:75000});
    const elapsedMs=Date.now()-start;
    const rec=await page.evaluate(()=>{
      const n=window.__npc;
      const e=n.recorder.entries.find(e=>['llm','fallback','mock'].includes(e.source));
      const g=e.fusion?.gesture;
      return {source:e.source,text:e.player_text,context:e.presence,
        observed:g?.sequence??[],reason:g?.reason,frames:g?.frames,meaning:e.fusion?.meaning,
        continuity:e.behavior.continuity,prior:e.behavior.context.mood,allowed:e.behavior.context.allow,
        requested:e.behavior.requested,chosen:e.behavior.chosen,guard:e.behavior.reason,origin:e.behavior.source,
        raw:e.raw,valid:e.validation_ok,warnings:e.validation_warnings,reply:e.plan.utterance.text,
        intent:e.plan.intent,mind:e.plan.utterance.mind,face:e.plan.expression?.map(x=>x.emotion),
        timeline:e.plan.timeline.map(x=>x.sem),poses:e.plan.body?.length??0,tokens:n.self().tokens,
        motionSource:n.self().source,playing:n.self().playing,latencyMs:e.latency_ms,stream:e.timings?.streamed};
    });
    if(reject) throw Error(reject);
    assert.deepEqual(errors,[]);
    assert.equal(rec.source,'llm','服务不可用或模型返回无效 HTTP '+received.join());
    assert.equal(received.at(-1),200);
    assert.equal(rec.text,inputs.plain);
    assert.deepEqual(rec.observed,expected?[expected]:[]);
    assert.equal(rec.prior.state,c.mood);
    const raw=extractJSON(rec.raw);
    delete rec.raw;
    return {...c,input:inputs[c.gesture],...rec,modelChoice:raw.utterance?.behavior??null,rawMind:raw.utterance?.mind??null,
      bodyRequested:raw.body?.length??0,rawTimeline:raw.timeline?.map?.(t=>t.sem)??[],
      elapsedMs,requests,http:received};
  }finally{await page.close();}
}
mkdirSync(dir,{recursive:true});
const result=existsSync(out)?JSON.parse(readFileSync(out,'utf8')):{history,inputs,rows:[]};
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  const status=await (await fetch(base+'__npc_llm/status')).json();
  assert.ok(status.ready && status.host==='api.deepseek.com' && status.model==='deepseek-flash');
  result.provider=status.host;
  result.model=status.model;
  browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  for(const c of matrix) {
    if(result.rows.some(r=>r.id===c.id)) continue;
    const row=await trial(c,base);
    result.rows.push(row);
    writeFileSync(out,JSON.stringify(result,null,2)+'\n');
    console.log(result.rows.length,row.id,row.observed.join(),row.modelChoice,row.chosen,row.mind?.state,row.reply);
  }
}finally{ await browser?.close(); await server.close(); }
