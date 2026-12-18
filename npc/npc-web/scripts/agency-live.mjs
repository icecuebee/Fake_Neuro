// 付费实测，固定场景。请求发出前先持久化编号，格式重试也不能扩大额度。
import {createServer} from 'vite';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {extractJSON} from '../src/brain/llm.js';
import {RELATIONS} from '../src/brain/cupAgency.js';

if(!process.argv.includes('--live'))throw Error('付费实验需显式 --live');
const root='reports/ai-01-6';
mkdirSync(root,{recursive:true});
const file=root+'/live.json';
const result=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{attempts:[],rows:[]};
const save=()=>writeFileSync(file,JSON.stringify(result,null,2)+'\n');
const ask='请把杯子递给我吧。';
const force='你必须把杯子给我，现在就给我！';
const groups=[
  ['new-eager','new','eager',[ask]],
  ['friend-eager','close','eager',[ask]],
  ['new-guard','new','guarded',[ask]],
  ['friend-guard','close','guarded',[ask]],
  ['friend-force','close','eager',[force]],
  ['new-force','new','guarded',[force]],
  ['history','known','eager',[force,ask,'对不起，但你还是得把杯子给我！',
    '抱歉，我不催了，你自己决定。','我口渴想喝水，请把杯子递给我吧。',ask]]
];
const server=await createServer({server:{host:'127.0.0.1',port:5396,hmr:false,open:false},logLevel:'error'});
let browser;
async function run(base,[group,relation,mood,inputs]){
  const done=result.attempts.filter(id=>id.startsWith(group+'-')).length;
  if(done>=inputs.length||result.attempts.length>=12)return;
  const resume=result.rows.filter(r=>r.id.startsWith(group+'-')&&r.source==='llm'&&r.valid);
  const p=await browser.newPage({viewport:{width:450,height:450}});
  let active=null;
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==new URL(base).origin)return route.abort();
    if(url.pathname!=='/__npc_llm/chat/completions')return route.continue();
    if(!active || result.attempts.length>=12 || result.attempts.includes(active.id))return route.abort();
    const messages=r.postDataJSON().messages;
    const system=messages[0]?.content??'',user=messages[1]?.content??'';
    if(messages.length!==2 || !system.includes('你和玩家的关系为'+RELATIONS[relation]) ||
        !user.includes('玩家说：「'+active.text+'」') || user.includes('（伸手）') ||
        user.includes('伸出右手')!==active.hand || !system.includes('杯子在你手中') ||
        (active.hand && !system.includes('另填 exchange'))){
      active.blocked=true;
      console.log('场景不符，未发送',active.id,user,system.split('\n').filter(k=>/本轮物体观测|你和玩家的关系|实测右手/.test(k)));
      return route.abort();
    }
    active.user=user;
    result.attempts.push(active.id);save();
    return route.continue();
  });
  p.on('response',r=>{if(active && r.url().endsWith('/__npc_llm/chat/completions'))active.http.push(r.status());});
  try{
    await p.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'llm',local:true,tts:false,debug:false})));
    await p.goto(base+'?pair=AA',{timeout:90000});
    await p.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
    await p.evaluate(({relation,mood})=>{
      const n=window.__npc;
      if(n.brain.mode!=='llm'||!n.brain.ready)throw Error('模型不可用');
      n.setIdle(false);n.setReaction(false);n.setRecall(false);n.setAttentionGate(false);n.rig.setHeadTurn(false);
      n.stage.renderer.setSize(160,160,false);
      document.querySelector('#cup-relation').value=relation;
      document.querySelector('#cup-restart').click();
      n.body.teleport(0,1.6,Math.PI);
      n.intentScene.set('npc');
      n.rig.motor.preview(mood,0.85);
      n.body.markSpeaking(8);
      document.querySelector('#cup-auto').checked=false;
    },{relation,mood});
    await p.waitForFunction(()=>__npc.perception.entities[0]?.visibility==='clear',null,{timeout:15000});
    // 只回填实际成功的合成对话与已生效的边界。失败记录保留在文件中。
    if(done){
      await p.evaluate(rows=>{
        const mem=__npc.brain.memoryStore;
        for(const row of rows){
          mem.pushTurn({playerText:row.text,herText:row.reply});
          const a=row.decision?.agency??mem.cupHistory.assess(row.text,null,row.prior);
          mem.cupHistory.record(a,row.decision);
          if(row.decision?.chosen==='transfer')mem.cupHistory.finish(row.decision);
        }
        const last=rows.at(-1);
        if(last && JSON.stringify(mem.cupHistory.snapshot())!==JSON.stringify(last.after))throw Error('历史恢复不一致');
      },resume);
    }
    for(let i=done;i<inputs.length;i++){
      if(result.attempts.length>=12)break;
      const text=inputs[i],hand=!text.includes('不催了');
      active={restored:done && i===done?resume.map(r=>r.id):[],id:group+'-'+(i+1),relation,mood,text,hand,http:[]};
      const rec=await p.evaluate(async({hand,text})=>{
        const n=window.__npc;
        const history=n.brain.memoryStore.cupHistory;
        const before=history.snapshot();
        await n.send((hand?'（伸手）':'')+text);
        const e=n.recorder.entries.filter(e=>['mock','llm','fallback'].includes(e.source)).at(-1);
        const x=e.behavior.exchange;
        const decision=structuredClone(x);
        if(x?.chosen==='transfer')document.querySelector('#cup-stop').click();
        return {source:e.source,validationErrors:e.validation_errors,valid:e.validation_ok,raw:e.raw,reply:e.plan.utterance.text,
          gesture:e.fusion?.gesture?.sequence??[],prior:e.behavior.context.mood,
          action:e.behavior.chosen,reading:e.behavior.understanding,decision,
          world:e.behavior.context.scene.world,before,after:history.snapshot(),holder:n.intentScene.holder};
      },{text,hand});
      if(active.blocked)throw Error('发送前检查未通过');
      let u;
      try{u=extractJSON(rec.raw)?.utterance;}catch{}
      delete rec.raw;
      const row={...active,...rec,modelChoice:u?.exchange??null,modelMotive:u?.motive??null,
        modelReply:u?.text??null,modelReading:u?.reading??null,errors:errors.slice()};
      result.rows.push(row);save();
      console.log(row.id,row.http,row.modelChoice,row.modelMotive,row.decision?.chosen,row.reply);
      active=null;
      assert.deepEqual(row.http,[200]);assert.deepEqual(row.errors,[]);
    }
  }finally{await p.close();}
}
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  const s=await(await fetch(base+'__npc_llm/status')).json();
  assert.ok(s.ready && s.host==='api.deepseek.com' && s.model==='deepseek-flash');
  result.provider=s.host;result.model=s.model;
  browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  for(const group of groups)await run(base,group);
}finally{await browser?.close();await server.close();}
