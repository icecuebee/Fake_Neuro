// Exercise both pages in the same camera host without any real media.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {graphicsArgs} from './graphics-args.mjs';

const host='http://127.0.0.1:4180',npc='http://127.0.0.1:5178';
const browser=await chromium.launch({args:graphicsArgs});
const page=await browser.newPage({viewport:{width:1440,height:900}});
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
await page.route('**/*',r=>{
  const url=new URL(r.request().url());
  if(![host,npc].includes(url.origin))return r.abort();
  if(url.pathname.startsWith('/__npc_input/'))return r.fulfill({json:{session:'test',events:[],oldest:1,latest:0,version:1}});
  return r.continue();
});
let f;
try{
  await page.goto(host+'/?cam=default&joint=1&safe=1&scene=lounge');
  f=await (await page.waitForSelector('#npc-scene')).contentFrame();
  const wait=fn=>f.waitForFunction(fn,null,{timeout:40000});
  const click=id=>f.locator('#'+id).click();
  const snap=()=>f.evaluate(()=>window.__lounge());
  const select=async id=>{
    await f.selectOption('#cast',id);
    await f.waitForFunction(id=>{
      const actors=window.__lounge().actors;
      return id==='all'?actors.length===2:actors.length===1&&actors[0].id===id;
    },id,{timeout:10000});
  };
  await wait(()=>window.__lounge?.().actors.every(a=>a.seen));
  await page.evaluate(()=>window.hostMarker=true);
  await f.evaluate(()=>window.roomMarker=true);
  await click('settings');await f.locator('#tts-toggle').uncheck();await click('close-media');
  await click('light');
  await click('auto');
  await select('yu');
  assert.equal((await snap()).actors[0].peers.length,0);
  assert.equal(await f.locator('#to').inputValue(),'yu');
  assert.equal(await f.locator('.card:visible').count(),1);
  assert.equal(await f.locator('#auto').getAttribute('aria-pressed'),'false');
  assert(!await f.locator('#chat').isVisible());
  await click('wave');
  await wait(()=>window.__lounge().actors[0].observed==='wave');
  assert.equal((await f.locator('#log').innerText()).match(/也向你挥/g)?.length,1);
  console.log('one NPC, independent observation, no hidden replies');
  await f.locator('[data-say="坐下"]').click();
  await wait(()=>!window.__lounge().busy&&window.__lounge().actors[0].seated);
  await select('all');
  assert((await snap()).actors[1].seated);
  await select('lin');
  await select('all');
  assert((await snap()).actors.every(a=>!a.seated&&!a.owner));
  assert.equal(await f.locator('#to').inputValue(),'all');
  assert.equal((await snap()).light,false);
  await click('chat');
  await wait(()=>window.__lounge().social);
  await select('lin');
  assert(!((await snap()).social));
  await page.evaluate(()=>{
    const target=document.getElementById('npc-scene').contentWindow;
    window.injection=setInterval(()=>target.postMessage({type:'vrm-pose',at:Date.now(),bones:{head:[0,0,0,1]},face:{}},'http://127.0.0.1:5178'),60);
  });
  await wait(()=>window.__lounge().live);
  await select('yu');await select('all');
  assert((await snap()).live);
  assert(await f.evaluate(()=>window.roomMarker));
  await page.evaluate(()=>clearInterval(window.injection));
  console.log('seat release, camera continuity, peer interruption and no room reload');
  await wait(()=>!window.__lounge().live);
  await f.selectOption('#proposal','give');
  await click('chat');
  await wait(()=>window.__lounge().social);
  await f.waitForFunction(()=>!window.__lounge().busy,null,{timeout:90000});
  const holder=(await snap()).holder;
  assert(['lin','yu'].includes(holder));
  await select(holder==='yu'?'lin':'yu');
  assert(['left','right'].includes((await snap()).holder));
  await select('all');
  assert.equal((await snap()).actors.length,2);
  console.log('handoff after rejoin, departing holder returns the only cup');
  await click('single');
  await f.waitForURL(npc+'/');
  await wait(()=>window.__npc?.perception);
  await click('open-lounge');
  await f.waitForURL(npc+'/lounge.html');
  await wait(()=>window.__lounge?.().actors.length===2);
  assert(await page.evaluate(()=>window.hostMarker));
  assert.deepEqual(errors,[]);
  console.log('both page switches without reloading the camera host');
}catch(e){
  console.error(errors,await f?.locator('body').innerText({timeout:1500}).then(t=>t.slice(-280)).catch(()=>null));
  throw e;
}finally{await browser.close();}
