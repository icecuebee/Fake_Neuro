import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {graphicsArgs} from './graphics-args.mjs';

const server=await createServer({server:{host:'127.0.0.1',port:0,open:false,hmr:false}});
let browser;
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch({executablePath:process.env.NPC_TEST_BROWSER,args:graphicsArgs});
  for(const multi of [true,false]){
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
    page.on('pageerror',e=>console.error(e.stack.slice(0,350)));
    await page.goto(base+(multi?'lounge.html':'?pair=AA'));
    await page.waitForFunction(m=>m?window.__lounge?.().actors.every(a=>a.player==='clear'):window.__npc?.perception,multi);
    const state=()=>page.evaluate(m=>m?window.__lounge().actors.map(a=>[a.contact,a.position,a.player,a.status]):[[__npc.vrm.embrace.phase,__npc.vrm.scene.position.toArray(),__npc.perception.entities[0]?.visibility]],multi);
    for(const line of ['抱抱我','走到我身后']){
      console.log(multi,line,JSON.stringify(await state()));
      await send(line);
      let last='',held=false;
      for(let i=0;i<180;i++){
        await page.waitForTimeout(150);
        const rows=await state(),phase=rows.map(a=>a[0]).join('|');
        if(last!==phase){console.log(JSON.stringify(rows));last=phase}
        assert(rows.filter(a=>a[0]).length<=1);
        if(phase.includes('hold'))held=true;
        if(held&&rows.every(a=>!a[0])&&(!multi||await page.evaluate(()=>!__lounge().busy)))break;
      }
      if(!held&&multi)console.log((await page.innerText('#log')).slice(-400));
      assert(held,line);
      if(multi&&line.includes('身后'))assert((await state()).some(a=>a[1][2]>2.3));
      await page.waitForTimeout(500);
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
}finally{await browser?.close();await server.close()}
