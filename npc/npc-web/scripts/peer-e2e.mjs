// Uses the standalone entry and actual VRMs. No camera, mic or model endpoint.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {graphicsArgs} from './graphics-args.mjs';

const server=await createServer({server:{host:'127.0.0.1',port:0,open:false,hmr:false}});
let browser,page;
const errors=[];
const snap=()=>page.evaluate(()=>window.__lounge());
const click=id=>page.locator('#'+id).click();
const wait=fn=>page.waitForFunction(fn,null,{timeout:110000});
const done=()=>wait(()=>!window.__lounge().busy);
const fresh=async studio=>{
  await page.goto(server.resolvedUrls.local[0]+'lounge.html'+(studio?'?scene=studio':''));
  await wait(()=>window.__lounge?.().actors.every(a=>a.seen));
};
const invite=async kind=>{
  await page.selectOption('#proposal',kind);
  await click('chat');
};
const say=async text=>{
  await page.fill('#line',text);
  await click('send');
  await wait(()=>!window.__lounge().social);
  await page.waitForFunction(t=>document.getElementById('log').textContent.includes(t),text);
  await done();
};
try{
  await server.listen();
  browser=await chromium.launch({args:graphicsArgs});
  page=await browser.newPage({viewport:{width:1366,height:820}});
  page.on('pageerror',e=>errors.push(e.message));
  await fresh(false);
  await click('auto');
  await wait(()=>window.__lounge().social);
  await done();
  const first=await snap();
  assert.equal(first.holder,'yu');
  assert(first.pair.ok&&first.pair.picked&&first.pair.contact&&first.pair.transfers===1);
  assert(first.pair.gap<.017&&first.pair.distance<1);
  assert(await page.locator('#log p').count()>=6);
  console.log('autonomous invitation, approach, grip and follow-up dialogue');
  await wait(()=>window.__lounge().social);
  await say('停下');
  await click('auto');
  assert((await snap()).actors.every(a=>a.mood==='戒备'));
  await page.locator('[data-place="left"]').click();
  await invite('shake');await done();
  assert.equal((await snap()).pair.kind,'give');
  await say('继续');
  console.log('second spontaneous exchange, player priority and boundaries');
  await fresh(true);
  await invite('give');
  await wait(()=>window.__lounge().pair?.phase==='离开桌边');
  await say('小屿，听听我的想法');
  const aborted=await snap();
  assert.equal(aborted.holder,'lin');
  assert(!aborted.pair.ok&&!aborted.pair.transfers);
  await wait(()=>window.__lounge().actors.every(a=>Math.abs(a.yaw)<.04));
  console.log('interrupted carry retains giver ownership');
  await fresh(false);
  for(const kind of ['near','shake','five']){
    await invite(kind);await done();
    const {pair}=await snap();
    assert(pair.ok&&pair.kind===kind);
    if(kind==='near')assert(pair.distance<1.2);
    else assert(pair.contact&&pair.gap<.017);
    console.log(kind,pair.distance,pair.contact);
  }
  assert.deepEqual(errors,[]);
}catch(e){
  console.error(errors,await snap().catch(()=>null),await page.locator('#log').innerText().catch(()=>null));
  throw e;
}finally{await browser?.close();await server.close();}
