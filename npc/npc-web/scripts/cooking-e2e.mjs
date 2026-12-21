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
    let calls=0,step='deny';
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(28000);
    await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
    await page.route('**/*',r=>{
      const url=new URL(r.request().url());
      if(url.origin!==new URL(base).origin)return r.abort();
      if(url.pathname==='/synthetic/chat/completions'){
        const req=r.request().postDataJSON();
        calls++;
        const plan=fallbackPlan(Number(req.messages.at(-1).content.match(/turn_id 用 (\d+)/)?.[1]||1));
        plan.utterance.text=step==='deny'?'这次不行。':calls===3?'味道合适吗？':calls===2?'好，我来试一口。':'好呀。';
        plan.utterance.execution={decision:step==='deny'?'decline':'act',order:'during'};
        if(step==='deny')plan.utterance.body=[{who:'player',move:true,approach:'back'}];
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
    if(process.env.NPC_QUICK_BITE)await page.route('**/src/lounge/cooking.js*',async r=>{
      const response=await r.fetch();
      await r.fulfill({response,body:(await response.text()).replace('time>=28','time>=3.5')});
    });
    await page.goto(base+'lounge.html');
    await page.waitForFunction(()=>window.__lounge?.().actors.length===2);
    const synthetic=!!process.env.NPC_MEAL_API;
    async function enableApi(){
      await page.click('#settings');
      await page.locator('#tts-toggle').uncheck();
      await page.fill('#endpoint',base+'synthetic');
      await page.fill('#model','local-test');
      await page.click('#api-toggle');
      await page.waitForFunction(()=>__lounge().mode==='llm');
      await page.click('#close-media');
    }
    if(synthetic){step='accept';await enableApi()}
    if(alternate){
      await page.waitForTimeout(850);
      const [x,y]=await page.evaluate(()=>projectTarget(-3.08,.64,-.74));
      await page.locator('canvas').first().click({position:{x,y}});
      await page.waitForFunction(()=>__lounge().navigation.phase==='seated'&&__lounge().navigation.target==='bar1');
    }
    await send('小屿，去厨房做点菜');
    let previous='',done=false;
    for(let i=0;i<105;i++){
      await page.waitForTimeout(1000);
      const state=await page.evaluate(()=>__lounge()),c=state.cooking;
      if(errors.length)throw Error(errors[0]);
      if(i%5===0||previous!==c.phase)console.log(i,c,state.actors[1].position,state.actors[1].yaw);
      if(c.phase!==previous&&['cook','drawer','pour','invite'].includes(c.phase)){
        if(c.phase!=='cook')await page.waitForTimeout(850);
        await page.locator('canvas').first().screenshot({path:'../../.tmp/'+c.phase+'.jpg',quality:91});
      }
      previous=c.phase;
      if(c.phase==='invite'&&await page.locator('#log').innerText().then(t=>t.includes('来吃呀'))){
        assert.equal(c.location,'stove');assert.ok(c.plated);
        assert.ok(state.actors[1].position[2]<-1.81);
        done=true;break;
      }
      if(i>8&&!c.phase)break;
    }
    console.log((await page.locator('#log').innerText()).slice(-340));
    assert.ok(done);
    await page.waitForFunction(()=>__lounge().cooking.guest==='lin');
    await page.evaluate(()=>window.sideMeal());
    await page.waitForFunction(()=>__lounge().cooking.raise>.98);
    await page.locator('canvas').first().screenshot({path:'../../.tmp/spoon-side.jpg',quality:92});
    assert.ok(await page.evaluate(()=>__lounge().cooking.clearance>.13),'餐勺过近');
    await page.waitForFunction(()=>__lounge().cooking.bites>=1||!__lounge().cooking.actor);
    const meal=await page.evaluate(()=>__lounge());
    console.log(meal.cooking,meal.actors[0],(await page.locator('#log').innerText()).slice(-240));
    assert.equal(meal.cooking.guest,'lin');
    assert.ok(meal.cooking.utensil&&meal.cooking.bites>=1);
    assert.equal(meal.actors[0].owner,'lin');
    assert.equal(meal.actors[0].seat,alternate?'bar0':'bar1');
    await page.locator('canvas').first().screenshot({path:alternate?'../../.tmp/dining-alt.jpg':'../../.tmp/dining.jpg',quality:91});
    assert.ok(meal.cooking.remaining<23&&meal.cooking.remaining>0);
    await page.waitForFunction(()=>!__lounge().cooking.guest,null,{timeout:55000});
    const empty=await page.evaluate(()=>__lounge().cooking);
    assert.equal(await page.evaluate(()=>__lounge().actors[1].mealReaction),'ask');
    assert.equal(empty.remaining,0);
    assert.equal(empty.onSpoon,0);
    assert.equal(empty.bites,5);
    assert.equal(empty.utensil,false);
    await page.waitForTimeout(1100);
    assert.equal(await page.evaluate(()=>__lounge().cooking.raise),0);
    await page.click('#interrupt');
    if(alternate)continue;
    if(synthetic){
      assert.equal(calls,3); // cook, guest, chef observing the first bite
      const log=await page.locator('#log').innerText();
      assert.match(log,/好，我来试一口。/);
      assert.match(log,/味道合适吗？/);
      calls=0;step='deny';
    }else await enableApi();
    await send('小屿，去厨房做点菜');
    await page.waitForFunction(()=>__lounge().busy);
    await page.waitForFunction(()=>!__lounge().busy);
    assert.equal(calls,1);
    assert.equal(await page.evaluate(()=>__lounge().cooking.actor),undefined);
    step='accept';
    await send('小屿，去厨房做点菜');
    await page.waitForTimeout(800);
    console.log('API response',calls,(await page.locator('#log').innerText()).slice(-100));
    for(const phase of ['take-stove','cook']){
      await page.waitForFunction(p=>__lounge().cooking.phase===p,phase);
      console.log('API',phase,await page.evaluate(()=>__lounge().cooking));
    }
    await page.click('#interrupt');
    await page.waitForFunction(()=>!__lounge().cooking.actor);
    assert.equal(calls,2);
    assert.deepEqual(errors,[]);
  }
}finally{await browser?.close();await server.close()}
