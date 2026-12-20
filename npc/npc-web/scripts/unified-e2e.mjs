import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {graphicsArgs} from './graphics-args.mjs';

const server=await createServer({server:{host:'127.0.0.1',port:0,open:false,hmr:false}});
let browser;
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch({args:graphicsArgs});
  for(const multi of [false,true]){
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(45000);
    await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
    await page.route('**/*',r=>{
      const url=new URL(r.request().url());
      if(url.origin!==new URL(base).origin)return r.abort();
      if(url.pathname.startsWith('/__npc_llm/'))return r.fulfill({json:{ready:false}});
      return r.continue();
    });
    const send=async text=>{
      await page.fill(multi?'#line':'#input',text);
      await page.click('#send');
    };
    try{
      await page.goto(base+(multi?'lounge.html':'?pair=AA'));
      if(multi){
        await page.waitForFunction(()=>window.__lounge?.().actors.every(a=>a.player==='clear'));
      }else{
        await page.waitForFunction(()=>window.__npc?.perception);
        await page.evaluate(()=>window.__npc.body.teleport(0,1.6));
        await page.waitForFunction(()=>window.__npc.perception.entities[0]?.visibility==='clear');
      }
      await send('（挥手）');
      if(multi){
        await page.waitForFunction(()=>window.__lounge().actors.every(a=>a.observed==='wave')&&!window.__lounge().busy);
        assert.equal((await page.innerText('#log')).match(/也向你挥/g)?.length,2);
        await send('（慢慢摇头）这句已取消');
        await page.click('#interrupt');
        await page.waitForFunction(()=>!window.__lounge().busy);
        await send('（点头）你好');
        await page.waitForFunction(()=>window.__lounge().actors.some(a=>a.speaking));
        assert((await page.evaluate(()=>window.__lounge().actors)).every(a=>a.observed==='nod'));
        await page.keyboard.press('Escape');
        await page.waitForFunction(()=>!window.__lounge().busy);
        assert(!(await page.evaluate(()=>window.__lounge().actors)).some(a=>a.speaking));
        const log=await page.innerText('#log');
        assert.match(log,/你好/);
        assert.doesNotMatch(log,/这句已取消|（点头）/);
      }else{
        await page.waitForFunction(()=>window.__npc.recorder.entries.some(r=>r.source==='reflex'));
        assert.equal(await page.evaluate(()=>window.__npc.brain.memoryState.turns.length),0);
      }
      assert.deepEqual(errors,[]);
      console.log(multi?'lounge: two observers, nod + speech, button and Esc cancellation':'single: measured gesture -> silent reflex');
    }catch(error){
      console.error(errors,await page.evaluate(()=>window.__lounge?.()),await page.locator('#log').allInnerTexts());
      throw error;
    }finally{await page.close();}
  }
}finally{
  await browser?.close();
  await server.close();
}
