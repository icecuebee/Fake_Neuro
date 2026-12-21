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
      await route.fulfill({response,body:(await response.text()).replace('home();','home();window.placeTestPlayer=(...args)=>body.teleport(...args);')});
    });
    await page.goto(base+'lounge.html?scene=lounge');
    await page.waitForFunction(()=>window.__lounge?.().actors[1]?.phone==='scrolling');
    await send('小屿');
    await page.waitForFunction(()=>__lounge().actors[1].phone==='listening');
    await page.waitForFunction(()=>!__lounge().busy);
    await page.evaluate(()=>placeTestPlayer(-1,0,Math.PI/2));
    await page.waitForTimeout(1100);
    await send('小屿，走到我面前');
    let last='',seen=new Set();
    for(let i=0;i<500;i++){
      const {actors,busy}=await page.evaluate(()=>__lounge());
      const a=actors[1],key=[a.phone,a.searching,a.status,a.contact,a.player].join('/');
      if(last!==key||i%50===0)console.log(key,a.position.map(n=>n.toFixed(2)).join(','),a.yaw.toFixed(2));
      last=key;
      seen.add(a.status);seen.add(a.contact);
      assert(Math.abs(a.position[0])>.294||Math.abs(a.position[2]-.06)>.844);
      if(!busy&&i>5)break;
      await page.waitForTimeout(160);
    }
    console.log((await page.innerText('#log')).slice(-280));
    assert(seen.has('四处找你')&&seen.has('hold'));
    assert.deepEqual(errors,[]);
  }
}finally{await browser?.close();await server.close()}
