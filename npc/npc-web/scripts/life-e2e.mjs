// Real rigs and room, synthetic model. Shorten only the repetitive stir-fry.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {graphicsArgs} from './graphics-args.mjs';
import {fallbackPlan} from '../src/brain/index.js';

const server=await createServer({server:{host:'127.0.0.1',port:0,open:false,hmr:false}});
let browser;
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch({args:graphicsArgs});
  const page=await browser.newPage({viewport:{width:1380,height:860}});
  const errors=[],calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(55000);
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==new URL(base).origin)return route.abort();
    if(url.pathname==='/src/lounge/cooking.js'){
      const response=await route.fetch();
      return route.fulfill({response,body:(await response.text()).replace('time>=28','time>=3.5')});
    }
    if(url.pathname==='/test/chat/completions'){
      const {messages}=req.postDataJSON();
      const user=messages.at(-1).content;
      const p=fallbackPlan(Number(user.match(/turn_id 用 (\d+)/)?.[1]||1));
      calls.push(user);
      p.utterance.text=['饿得不行了，我去炒一盘菜。','刚吃饱，不过我尝一小口。','味道合适吗？'][calls.length-1]||'等一下。';
      p.utterance.execution={decision:'act',order:'before'};
      return route.fulfill({json:{choices:[{message:{content:JSON.stringify(p)}}]}});
    }
    if(url.pathname.startsWith('/__npc_llm/'))return route.fulfill({json:{ready:false}});
    if(req.method()==='POST')return route.abort();
    return route.continue();
  });
  const state=()=>page.evaluate(()=>__lounge());
  const ready=()=>page.waitForFunction(()=>window.__lounge?.().actors.every(a=>a.seen));
  const adjust=(id,n)=>page.locator('#hunger-'+id).fill(String(n));
  await page.goto(base+'lounge.html');
  await ready();
  assert.equal((await state()).lifeEnabled,false);
  await adjust('lin',4);await adjust('yu',95);
  await page.click('#settings');await page.locator('#tts-toggle').uncheck();
  await page.fill('#endpoint',base+'test');await page.fill('#model','local-test');
  await page.click('#api-toggle');await page.waitForFunction(()=>__lounge().mode==='llm');
  await page.click('#close-media');
  assert.equal(calls.length,0);
  await page.click('#life');
  await page.waitForFunction(()=>__lounge().cooking.phase==='cook');
  assert.equal((await state()).cooking.actor,'yu');
  await page.waitForFunction(()=>__lounge().cooking.guest==='lin',null,{timeout:95000});
  await page.waitForFunction(()=>__lounge().cooking.phase==='dine'&&__lounge().cooking.raise>.96);
  const eating=await state();
  assert.equal(eating.actors[0].life.bites,1);
  assert.equal(eating.actors[0].owner,'lin');
  assert.equal(eating.cooking.guest,'yu');
  assert.ok(eating.cooking.clearance>.13);
  assert.equal(eating.actors[1].mealReaction,'ask');
  assert.equal(calls.length,3);
  assert.match(calls[0],/自己的生活决定/);
  assert.match(calls[1],/小屿/);
  await page.waitForFunction(()=>!__lounge().cooking.actor);
  const done=await state();
  assert.equal(done.cooking.bites,5);
  assert.equal(done.cooking.remaining,0);
  assert.equal(done.cooking.utensil,false);
  assert.equal(done.actors[1].life.bites,4);
  assert.ok(done.actors.every(a=>a.life.hunger<12));
  console.log('Independent cooking, one taste, observed first bite, cook finishes the dish');
  await page.reload();await ready();
  const saved=await state();
  assert.ok(!saved.lifeEnabled&&saved.actors.every(a=>a.life.hunger<12));
  await page.selectOption('#cast','lin');
  await page.waitForFunction(()=>__lounge().actors.length===1);
  await adjust('lin',95);await page.click('#life');
  await page.waitForFunction(()=>__lounge().cooking.actor==='lin');
  await page.click('#life');
  await page.waitForFunction(()=>!__lounge().cooking.actor);
  assert.equal((await state()).cooking.bites,0);
  assert.equal(calls.length,3);
  console.log('Session hunger restored without billing, solo cook cancelled before eating');
  assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close()}
