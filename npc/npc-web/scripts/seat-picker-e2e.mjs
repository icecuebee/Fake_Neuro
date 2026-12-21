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
    await page.route('**/src/lounge/session.js*',async r=>{
      const response=await r.fetch();
      const source=(await response.text()).replace('home();',`home();
        window.projectTarget=(x,y,z)=>{
          const point=new T.Vector3(x,y,z).project(stage.camera);
          return [(point.x+1)*stage.canvas.clientWidth/2,(1-point.y)*stage.canvas.clientHeight/2];
        };`);
      await r.fulfill({response,body:source});
    });
    await page.goto(base+'lounge.html');
    await page.waitForFunction(()=>window.__lounge?.().actors.length===2);
    await page.waitForTimeout(900);
    const shot=async name=>page.locator('canvas').first().screenshot({path:'../../.tmp/'+name+'.jpg',quality:91});
    const state=()=>page.evaluate(()=>__lounge().navigation);
    const click=async(id,x,y,z,seat)=>{
      const [u,v]=await page.evaluate(xyz=>projectTarget(...xyz),[x,y,z]);
      await page.locator('canvas').first().click({position:{x:u,y:v}});
      console.log('click',id,await state(),(await page.innerText('#log')).slice(-55));
      try{
        await page.waitForFunction(id=>__lounge().navigation.target===id,id,{timeout:7000});
        await page.waitForFunction(phase=>__lounge().navigation.phase===phase,seat?'seated':'idle',{timeout:60000});
      }finally{console.log(id,await state());await shot('click-'+id)}
    };
    await shot('seat-new');
    await click('bar0',-3.86,.64,-.74,true);
    const npc=async(id,seat,x,y,z)=>{
      await page.selectOption('#seat-actor',id);
      const [u,v]=await page.evaluate(xyz=>projectTarget(...xyz),[x,y,z]);
      await page.locator('canvas').first().click({position:{x:u,y:v}});
      await page.waitForFunction(()=>__lounge().busy,null,{timeout:4000});
      await page.waitForFunction(()=>!__lounge().busy,null,{timeout:70000});
      const a=await page.evaluate(id=>__lounge().actors.find(b=>b.id===id),id);
      console.log(id,a.position,a.seat,a.seated,(await page.innerText('#log')).slice(-80));
      await shot('npc-'+seat);
      assert(a.seated&&a.seat===seat&&a.owner===id);
    };
    await npc('lin','bar1',-3.08,.64,-.74);
    await npc('yu','bar2',-2.3,.64,-.74);
    await npc('yu','solo',2.14,.44,2.69);
    await npc('lin','sofa1',3.59,.44,.48);
    assert.deepEqual(errors,[]);
  }
}finally{await browser?.close();await server.close()}
