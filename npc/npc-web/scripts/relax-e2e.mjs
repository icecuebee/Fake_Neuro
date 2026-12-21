import {fallbackPlan} from '../src/brain/index.js';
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
    const prompts=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(28000);
    await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
    await page.route('**/*',r=>{
      const url=new URL(r.request().url());
      if(url.origin!==new URL(base).origin)return r.abort();
      if(url.pathname==='/synthetic/chat/completions'){
        const req=r.request().postDataJSON();
        prompts.push(req.messages[0].content);
        const plan=fallbackPlan(Number(req.messages.at(-1).content.match(/turn_id 用 (\d+)/)?.[1]||1));
        plan.utterance.text='好呀。';
        return r.fulfill({json:{choices:[{message:{content:JSON.stringify(plan)}}]}});
      }
      if(url.pathname.startsWith('/__npc_llm/'))return r.fulfill({json:{ready:false}});
      return r.continue();
    });
    const send=async text=>{
      await page.fill(multi?'#line':'#input',text);
      await page.click('#send');
    };
    page.on('pageerror',e=>console.error(e.stack.slice(0,350)));
    const alternate=!!process.env.NPC_MEAL_ALTERNATE;
    await page.route('**/src/lounge/session.js*',async r=>{
      const response=await r.fetch();
      const source=(await response.text()).replace('home();',`home();
        window.poseCamera=id=>{
          const point=actors[id].vrm.scene.position.clone().setY(1.15);
          stage.controls.target.copy(point);
          stage.camera.position.copy(point).add(new T.Vector3(.29,.03,1.55));
        };
        window.sideMeal=()=>{
          const head=actors[0].rig.getHeadWorld(new T.Vector3());
          stage.controls.target.copy(head).y-=.065;
          stage.camera.position.copy(head).add(new T.Vector3(.94,.04,-.22));
        };
        window.projectTarget=(x,y,z)=>{
          const point=new T.Vector3(x,y,z).project(stage.camera);
          return [(point.x+1)*stage.canvas.clientWidth/2,(1-point.y)*stage.canvas.clientHeight/2];
        };`);
      await r.fulfill({response,body:source});
    });
    await page.goto(base+'lounge.html');
    const state=()=>page.evaluate(()=>__lounge().actors);
    const shot=name=>page.locator('canvas').first().screenshot({path:'../../.tmp/'+name+'.jpg',quality:91});
    await page.waitForFunction(()=>window.__lounge?.().actors[0].pose);
    await page.waitForTimeout(1700);
    await shot('relax');
    for(const index of [0,1]){
      await page.evaluate(i=>window.poseCamera(i),index);
      await page.waitForTimeout(180);
      await shot('pose'+index);
    }
    await page.getByLabel('小屿的性格').selectOption('直接');
    await page.waitForTimeout(2100);
    const pair=await state();
    assert.ok(pair[0].pose&&pair[1].pose);
    assert.notEqual(pair[0].pose,pair[1].pose);
    await page.getByLabel('小屿的性格').selectOption('活泼');
    await page.waitForFunction(()=>__lounge().actors[1].phone==='scrolling');
    await shot('scroll');
    console.log((await state()).map(a=>[a.style,a.pose,a.phone]));
    await page.getByLabel('林曳的性格').selectOption('温柔');
    await page.getByLabel('小屿的性格').selectOption('内敛');
    await page.waitForTimeout(2200);
    await shot('changed');
    await send('林曳，你好');
    await page.waitForFunction(()=>document.querySelector('#log').innerText.includes('今天过得还好吗'));
    await page.reload();
    await page.waitForFunction(()=>window.__lounge?.().actors[0].pose);
    assert.deepEqual((await state()).map(a=>a.style),['温柔','内敛']);
    async function enableApi(){
      await page.click('#settings');
      await page.locator('#tts-toggle').uncheck();
      await page.fill('#endpoint',base+'synthetic');
      await page.fill('#model','local-test');
      await page.click('#api-toggle');
      await page.waitForFunction(()=>__lounge().mode==='llm');
      await page.click('#close-media');
    }
    await enableApi();
    for(const [style,phrase] of [['温柔','先听出对方的感受'],['慵懒','松弛随性']]){
      await page.getByLabel('林曳的性格').selectOption(style);
      await send('林曳，今天怎么样');
      await page.waitForFunction(()=>__lounge().busy);
      await page.waitForFunction(()=>!__lounge().busy);
      assert.ok(prompts.at(-1)?.includes(phrase));
    }
    assert.equal(prompts.length,2);
    assert.deepEqual(errors,[]);
  }
}finally{await browser?.close();await server.close()}
