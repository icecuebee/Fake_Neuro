import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {graphicsArgs} from './graphics-args.mjs';
import {profiles} from '../src/lounge/temperament.js';

const server=await createServer({server:{host:'127.0.0.1',port:0,open:false}});
let browser;
try{
  await server.listen();
  browser=await chromium.launch({args:graphicsArgs});
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  const errors=[];
  page.on('pageerror',err=>errors.push(String(err)));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  page.setDefaultTimeout(30000);
  const state=()=>page.evaluate(()=>window.__lounge());
  const click=q=>page.locator(q).click();
  const wait=fn=>page.waitForFunction(fn);
  const done=()=>wait(()=>!window.__lounge().busy);
  const log=()=>page.locator('#log').innerText();
  const say=async text=>{
    await click('[data-say="'+text+'"]');
    await done();
  };
  try{
    await page.goto(server.resolvedUrls.local[0]+'lounge.html?scene=lounge');
    await wait(()=>window.__lounge?.().actors.every(a=>a.seen));
    const initial=await state();
    assert.equal(initial.models,3);
    assert.deepEqual(initial.actors.map(a=>a.sees),[true,false]);
    assert.equal(initial.actors[1].fact,undefined);
    await click('#wave');
    await wait(()=>window.__lounge().actors.every(a=>a.observed==='wave'));
    assert.equal((await log()).match(/也向你挥/g)?.length,2);
    console.log('3 VRMs, independent lines of sight, two measured wave reactions');
    const bubble=page.locator('#speech');
    assert(!await bubble.isVisible());
    await click('[data-say="杯子在哪？"]');
    for(const id of ['player_1','lin','yu']){
      await page.locator('#speech[data-actor="'+id+'"]').waitFor({state:'visible'});
      const rect=await bubble.boundingBox();
      assert(rect&&rect.y>0&&rect.x>0);
    }
    await done();
    await click('#balloons');
    await bubble.waitFor({state:'hidden'});
    assert.match(await log(),/我这边没看到/);
    assert.equal((await state()).actors[1].fact.source,'林曳');
    await page.selectOption('#to','yu');
    await click('[data-say="杯子在哪？"]');
    await wait(()=>window.__lounge().actors[1].speaking);
    assert(!await bubble.isVisible());
    await click('#balloons');
    await bubble.waitFor({state:'visible'});
    assert.match(await bubble.innerText(),/听林曳说/);
    await done();
    assert.match(await log(),/听林曳说/);
    await click('[data-place="right"]');
    await wait(()=>window.__lounge().actors[1].sees);
    const moved=await state();
    assert.deepEqual(moved.actors.map(a=>a.sees),[false,true]);
    assert.equal(moved.actors[0].fact.where,'左桌上');
    await click('#screen');
    await wait(()=>window.__lounge().actors.every(a=>a.sees&&a.fact.where==='右桌上'));
    await click('#light');
    assert.equal((await state()).light,false);
    await click('[data-place="player_1"]');
    await wait(()=>window.__lounge().actors.some(a=>a.fact?.where==='你手里'));
    await click('[data-place="left"]');
    await click('#screen');
    await wait(()=>!window.__lounge().actors[1].sees);
    console.log('shared cup, report, old memory, screen, light and player hand');
    await page.fill('#line','林曳，蹲下');
    await click('#send');
    await done();
    assert.deepEqual((await state()).actors.map(a=>a.crouched),[true,false]);
    await page.selectOption('#to','all');
    await say('站起来');
    await say('坐下');
    assert((await state()).actors.every(a=>a.seated&&a.owner===a.id));
    await say('站起来');
    assert((await state()).actors.every(a=>!a.seated&&!a.owner));
    const beforeGreeting=await page.locator('#log p').count();
    await say('打个招呼');
    const greetings=(await page.locator('#log p').allTextContents()).slice(beforeGreeting);
    for(const {name,style} of initial.actors){
      const expected=name+profiles[style].greeting;
      assert.equal(greetings.filter(row=>row===expected).length,1,expected);
    }
    await page.fill('#line','小屿，最近怎么样');
    await click('#send');
    await done();
    assert.match((await log()).trim().split('\n').at(-1),/^小屿.+/);
    await page.selectOption('#preset','studio');
    await page.waitForURL('**/lounge.html?scene=studio');
    await wait(()=>window.__lounge?.().actors.every(a=>a.seen&&a.sees));
    assert.equal((await state()).holder,'right');
    await click('#screen');
    await wait(()=>!window.__lounge().actors[1].sees);
    assert.deepEqual((await state()).actors.map(a=>a.sees),[true,false]);
    await say('坐下');
    assert((await state()).actors.every(a=>a.seated&&a.owner===a.id));
    console.log('second room, swapped seats and screen after switching');
    assert.deepEqual(errors,[]);
    console.log('named and group turns, squat, walk, sit, release, local brain');
  }catch(err){
    console.error(errors,await state().catch(()=>null),await log().catch(()=>null));
    throw err;
  }
}finally{
  await browser?.close();
  await server.close();
}
