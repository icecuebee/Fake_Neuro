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
  for(const multi of [true]){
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
    await page.goto(base+'lounge.html');
    await page.waitForFunction(()=>window.__lounge?.().actors.length===2);
    await page.waitForTimeout(900);
    const shot=async name=>page.locator('canvas').first().screenshot({path:'../../.tmp/'+name+'.jpg',quality:91});
    await shot('sunset');
    const check=async(line,id,seat)=>{
      await send(line);
      await page.waitForFunction(()=>__lounge().busy);
      await page.waitForFunction(()=>!__lounge().busy,null,{timeout:85000});
      const a=await page.evaluate(id=>__lounge().actors.find(b=>b.id===id),id);
      console.log(line,a.position,a.yaw,a.seated,a.seat,(await page.innerText('#log')).slice(-100));
      await shot(id+seat);
      return a.seated&&a.seat===seat;
    };
    const results=[];
    results.push(await check('小屿，坐到三人沙发上','yu','sofa2'));
    results.push(await check('林曳，去坐单人沙发','lin','solo'));
    results.push(await check('林曳，坐到吧台中间的椅子上','lin','bar1'));
    if(results.every(Boolean)){
      await send('林曳，站起来');
      await page.waitForFunction(()=>__lounge().busy);
      await page.waitForFunction(()=>!__lounge().busy&&!__lounge().actors[0].seated);
    }
    assert(results.every(Boolean));
    assert.deepEqual(errors,[]);
  }
}finally{await browser?.close();await server.close()}
