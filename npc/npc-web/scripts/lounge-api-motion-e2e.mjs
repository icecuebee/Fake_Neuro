import {fallbackPlan} from '../src/brain/index.js';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {graphicsArgs} from './graphics-args.mjs';

const server=await createServer({mode:'npc-joint',server:{host:'127.0.0.1',port:0,open:false,hmr:false}});
let browser;
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch({executablePath:process.env.NPC_TEST_BROWSER,args:graphicsArgs});
  for(const multi of [true]){
    const host=await browser.newPage({viewport:{width:1440,height:900}});
    const batch={session:'synthetic',version:1,oldest:1,latest:0,events:[]};
    const errors=[];
    host.on('pageerror',e=>errors.push(e.message));
    host.setDefaultTimeout(45000);
    await host.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
    let step='',calls=0;
    await host.route('**/*',r=>{
      const url=new URL(r.request().url());
      if(url.origin!==new URL(base).origin)return r.abort();
      if(url.pathname==='/test-host')return r.fulfill({contentType:'text/html',body:'<iframe width="1350" height="820" src="/lounge.html"></iframe>'});
      if(url.pathname.startsWith('/__npc_input/')){
        const after=Number(url.searchParams.get('after'));
        return r.fulfill({json:{...batch,events:batch.events.filter(e=>e.id>after)}});
      }
      if(url.pathname==='/synthetic/chat/completions'){
        const req=r.request().postDataJSON();
        calls++;
        const plan=fallbackPlan(Number(req.messages.at(-1).content.match(/turn_id 用 (\d+)/)?.[1]||1));
        plan.utterance.text=step==='deny'?'这次不行。':'好呀。';
        plan.utterance.execution={decision:step==='deny'?'decline':'act',order:'during'};
        if(step==='eye')plan.utterance.body=[{who:'self',target:'eye',hand:'right',shape:'point'}];
        if(step==='deny'||step==='back')plan.utterance.body=[{who:'player',move:true,approach:'back'}];
        return r.fulfill({json:{choices:[{message:{content:JSON.stringify(plan)}}]}});
      }
      if(url.pathname.startsWith('/__npc_llm/'))return r.fulfill({json:{ready:false}});
      return r.continue();
    });
    // Observe the visible skeleton in this test only. A live controller can
    // still be overwritten by a later idle, task or phone pose.
    await host.route('**/src/lounge/session.js*',async route=>{
      const response=await route.fetch();
      const source=await response.text();
      const anchor='a.phone?.attach();';
      assert.ok(source.includes(anchor));
      await route.fulfill({response,body:source.replace(anchor,anchor+`
        if(a.id==='yu'){
          const pos=name=>a.vrm.humanoid.getRawBoneNode(name)?.getWorldPosition(new T.Vector3());
          const eye=pos('rightEye'), finger=pos('rightIndexDistal');
          if(eye&&finger){
            const distance=eye.distanceTo(finger);
            const probe=window.eyeProbe??={initial:distance,min:Infinity,frames:0};
            if(a.directorIK.active){
              probe.min=Math.min(probe.min,distance);
              probe.frames++;
            }
          }
        }`)});
    });
    await host.goto(base+'test-host');
    const page=await (await host.waitForSelector('iframe')).contentFrame();
    await page.waitForFunction(()=>window.__lounge?.().actors.length===2&&document.querySelector('#player-link')?.innerText.includes('已连接'));
    await page.click('#settings');
    await page.locator('#tts-toggle').uncheck();
    await page.fill('#endpoint',base+'synthetic');
    await page.fill('#model','local-test');
    await page.click('#api-toggle');
    await page.waitForFunction(()=>__lounge().mode==='llm');
    await page.click('#close-media');
    for(const [key,line] of [['eye','小屿，指一下你自己的眼睛'],['deny','小屿，走到我身后'],['back','小屿，走到我身后']]){
      step=key;
      batch.events.push({version:1,session:batch.session,id:++batch.latest,oneShot:true,kind:'voice',utterance:line,actions:[]});
      await page.waitForFunction(()=>__lounge().busy);
      const phases=new Set();
      const start=await page.evaluate(()=>__lounge().actors[1].position);
      let displacement=0;
      for(let i=0;i<400;i++){
        const {busy,actors}=await page.evaluate(()=>__lounge());
        const a=actors[1];

        displacement=Math.max(displacement,Math.hypot(a.position[0]-start[0],a.position[2]-start[2]));
        if(a.selfMotion)phases.add('self');
        if(a.contact)phases.add(a.contact);
        if(!busy)break;
        await host.waitForTimeout(120);
      }
      console.log(step,calls,[...phases],(await page.innerText('#log')).slice(-100));
      console.log('Max displacement (m)',displacement);
      if(key==='eye'){
        assert(phases.has('self'));
        const probe=await page.evaluate(()=>window.eyeProbe);
        console.log('Right index distal to eye (m)',probe);
        assert(probe?.frames>0,'未测到指眼动作的真实骨骼');
        assert(probe.initial-probe.min>.15 && probe.min<.18,'食指没有实际靠近眼睛');
      }
      if(key==='deny'){assert.equal(phases.size,0);assert(displacement<.01)}
      if(key==='back'){
        assert(phases.has('hold')&&displacement>1);
        assert(await page.evaluate(()=>__lounge().actors[1].position[2]>__lounge().navigation.pos[2]+.35));
      }
    }
    assert.equal(calls,3);
    assert.deepEqual(errors,[]);
  }
}finally{await browser?.close();await server.close()}
