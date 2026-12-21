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
    await page.route('**/src/lounge/session.js*',async route=>{
      const response=await route.fetch();
      await route.fulfill({response,body:(await response.text()).replace('home();','home();window.testYu=actors.find(a=>a.id==="yu");')});
    });
    await page.goto(base+'lounge.html');
    await page.waitForFunction(()=>window.__lounge?.().actors[1]?.phone==='scrolling');
    const waitFace=async face=>page.waitForFunction(key=>
      testYu.phone.mode==='scrolling'&&testYu.phone.feed.current.face===key&&
      testYu.vrm.expressionManager.getValue(key)>.4,face);
    await waitFace('happy');
    const first=await page.evaluate(()=>testYu.phone.feed.current.title);
    await waitFace('angry');
    const second=await page.evaluate(()=>testYu.phone.feed.current.title);
    for(const [question,title] of [['刚刚都刷到了什么？',second],['小屿，刚才你为什么笑了？',first]]){
      await send(question);
      await page.waitForFunction(()=>__lounge().busy);
      await page.waitForFunction(()=>!__lounge().busy);
      const log=await page.innerText('#log');
      console.log(log.split(question).at(-1).slice(-150));
      assert(log.split(question).at(-1).includes('《'+title+'》'));
    }
    assert.deepEqual(errors,[]);
  }
}finally{await browser?.close();await server.close()}
