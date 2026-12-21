// No camera or microphone. Only --live opts in to the configured local API proxy.
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {graphicsArgs} from './graphics-args.mjs';
import {fallbackPlan} from '../src/brain/index.js';
import assert from 'node:assert/strict';

const live=process.argv.includes('--live');
const server=await createServer({mode:live?'npc-joint':'development',server:{host:'127.0.0.1',port:0,hmr:false,open:false}});
let browser;
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  if(live){
    const status=await (await fetch(base+'__npc_llm/status')).json();
    assert(status.ready,'联调模式未配置本机模型，测试未发起付费调用');
  }
  browser=await chromium.launch({args:graphicsArgs});
  const page=await browser.newPage({viewport:{width:1320,height:860},deviceScaleFactor:.55});
  const errors=[],calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(90000);
  let decision='act';
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==new URL(base).origin)return route.abort();
    if(!live&&url.pathname.startsWith('/__npc_llm/'))return route.fulfill({json:{ready:false}});
    if(req.method()!=='POST')return route.continue();
    const cap=process.argv.includes('--resume')?8:6;
    if(url.pathname!==(live?'/__npc_llm':'/synthetic')+'/chat/completions'||calls.length>=cap)return route.abort();
    const {messages}=req.postDataJSON();
    calls.push(JSON.stringify(messages));
    if(live)console.log('Local model request',calls.length);
    if(live)return route.continue();
    if(process.argv.includes('--chain')&&calls.length===2){
      // Simulate an invalid first answer during inspection. No physical retry.
      return route.fulfill({json:{choices:[{message:{content:'{}'}}]}});
    }
    const plan=fallbackPlan(Number(messages.at(-1).content.match(/turn_id 用 (\d+)/)?.[1]||1));
    plan.utterance.text=decision==='decline'?'这次不想动。':'我这就去。';
    if(process.argv.includes('--coop')){
      const prompt=JSON.stringify(messages);
      const resource=process.argv.includes('--loan')?'磁吸棒':'一杯水';
      if(prompt.includes('这是一次同伴协作'))plan.utterance.text=
        prompt.includes('当前阶段为求助')?'能借我'+resource+'放共用桌吗？':
        prompt.includes('当前阶段为提议分工')?'我把'+resource+'放在共用桌，用完我来收。':'好，我用完就放回共用桌。';
    }
    plan.utterance.execution={decision,order:'before'};
    return route.fulfill({json:{choices:[{message:{content:JSON.stringify(plan)}}]}});
  });
  const snapshot=()=>page.evaluate(()=>__lounge());
  const ready=async(kit='small')=>{
    await page.goto(base+'lounge.html'+(kit==='kitchen'?'':'?scene=workshop&kit='+kit));
    await page.waitForFunction(k=>window.__lounge?.().actors.every(a=>k==='kitchen'||a.objects.length>=3),kit);
    assert.equal((await snapshot()).lifeEnabled,false);
    await page.click('#settings');
    if(live){
      await page.selectOption('#api-source','local');
    }else{
      await page.fill('#endpoint',base+'synthetic');await page.fill('#model','test');
    }
    await page.click('#api-toggle');
    await page.waitForFunction(()=>__lounge().mode==='llm');
    await page.click('#close-media');
  };
  if(process.argv.includes('--resume')){
    const {checkResume}=await import('./resume-e2e.mjs');
    await checkResume({page,ready,snapshot,calls,live});
  }else if(process.argv.includes('--coop')){
    const {checkCoop}=await import('./coop-e2e.mjs');
    await checkCoop({page,ready,snapshot,calls,live});
  }else if(process.argv.includes('--tools')||process.argv.includes('--chain')){
    const {checkChain}=await import('./chain-e2e.mjs');
    await checkChain({page,ready,snapshot,calls,live,tools:process.argv.includes('--tools')});
  }else{
  await ready();
  await page.click('#life');
  await page.waitForFunction(()=>__lounge().actors.every(a=>a.life.lastUse),null,{timeout:185000});
  await page.click('#life');
  const [lin,yu]=(await snapshot()).actors;
  assert.equal(calls.length,2);
  assert(calls[0].includes('小杯')&&!calls[0].includes('茶叶盒')&&!calls[0].includes('松绿椅'));
  assert(calls[1].includes('茶叶盒')&&calls[1].includes('收纳桌')&&!calls[1].includes('藤红椅'));
  assert.equal(lin.life.lastUse.kind,'drink');
  assert.equal(yu.life.lastUse.kind,'tidy');
  assert.equal(lin.life.sips,1);
  assert(lin.life.lipGap<.035&&lin.life.thirst<55);
  assert.equal(lin.objects.find(o=>o.id==='cup').servings,2);
  assert.equal(lin.objects.find(o=>o.id==='cup').support,'left');
  assert.equal(yu.objects.find(o=>o.id==='parcel').support,'storage');
  assert(!lin.held&&!yu.held&&lin.life.lastUse.acted&&yu.life.lastUse.acted);
  console.log('measured sip and return, narrow box relocated, separate perception');
  await ready();
  assert((await snapshot()).actors[0].life.thirst<55);
  await page.selectOption('#cast','yu');
  await page.waitForFunction(()=>__lounge().actors.length===1);
  await page.fill('#fatigue-yu','90');
  await page.click('#life');
  await page.waitForFunction(()=>__lounge().actors[0].life.lastUse);
  const guest=(await snapshot()).actors[0];
  assert(guest.seated&&guest.owner==='yu'&&guest.life.lastUse.kind==='rest');
  await page.waitForFunction(()=>__lounge().actors[0].energy>=34);
  assert((await snapshot()).actors[0].seated);
  await page.click('#life');
  console.log('rest only after seated, restored thirst without restoring autonomy');
  if(!live){
    await ready();
    await page.selectOption('#cast','lin');
    await page.waitForFunction(()=>__lounge().actors.length===1);
    await page.fill('#thirst-lin','96');
    decision='decline';
    await page.click('#life');
    await page.waitForFunction(()=>__lounge().actors[0].life.lastUse);
    const decline=await snapshot();
    assert.equal(decline.actors[0].life.lastUse.decision,'decline');
    assert.equal(decline.pair,null);
    decision='act';
    await page.fill('#thirst-lin','98');
    await page.waitForFunction(()=>__lounge().pair?.phase==='走向桌边');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!__lounge().busy);
    const cancelled=await snapshot();
    assert.equal(cancelled.holder,'left');
    assert.equal(cancelled.actors[0].life.sips,0);
    assert(cancelled.actors[0].life.lastUse.cancelled);
    await page.click('#life');
    console.log('decline and pre-contact cancellation preserve water and ownership');
  }
  }
  assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close()}
