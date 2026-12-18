import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {localModels} from './model-files.mjs';

const server=await createServer({configFile:false,plugins:[localModels],
  server:{host:'127.0.0.1',port:5299,hmr:false,open:false},logLevel:'error'});
let browser;
try {
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:540,height:520}});
  const errors=[], requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
  await page.route('**/*', route=>{
    const url=new URL(route.request().url());
    if(url.origin!==new URL(base).origin) return route.abort();
    if(url.pathname.startsWith('/fixture/')){
      requests.push(route.request().postDataJSON().messages.at(-1).content);
      const content=JSON.stringify({turn_id:requests.length,intent:'倾听',self_check:{want_to_convey:['理解']},
        utterance:{text:'我在听。',behavior:'none'},timeline:[]});
      return route.fulfill({json:{choices:[{message:{content}}]}});
    }
    if(url.pathname.startsWith('/__npc_llm/')) return route.fulfill({json:{ready:false}});
    return route.continue();
  });
  await page.goto(base+'?pair=AA');
  await page.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
  await page.evaluate(()=>{
    const n=window.__npc;
    n.setRecall(false); n.setIdle(false); n.setAttentionGate(false); n.rig.setHeadTurn(false);
    n.body.teleport(0,1.6);
    n.brain.setLLMConfig({endpoint:location.origin+'/fixture/v1',model:'fixture',stream:false});
    n.brain.setMode('llm');
  });
  await page.waitForFunction(()=>__npc.perception.entities[0]?.visibility==='clear');
  const input=page.locator('#input');
  const send=async text=>{await input.fill(text);await input.press('Enter');};
  const until=async n=>page.waitForFunction(k=>__npc.recorder.entries.filter(r=>r.source==='llm').length===k,n);
  await send('（飞起来）好');
  assert.equal(await input.inputValue(),'（飞起来）好');
  assert.match(await page.locator('#roleplay-status').innerText(),/暂不支持/);
  assert.equal(requests.length,0);
  await input.fill('（挥手）');
  await page.click('#send');
  await page.waitForFunction(()=>__npc.playerGesture.epoch>0 && !__npc.playerGesture.playing);
  await page.waitForTimeout(350);
  assert.equal(requests.length,0);
  assert.equal(await page.evaluate(()=>__npc.brain.memoryState.turns.length),0);
  assert.ok(await page.evaluate(()=>__npc.recorder.entries.some(r=>r.source==='reflex')));
  await send('我觉得……（低头思考）还是算了吧。(轻轻摇头)');
  await until(1);
  assert.match(requests[0],/我觉得……还是算了吧。/);
  assert.match(requests[0],/低头.*摇头/);
  assert.match(requests[0],/说到「我觉得……」之后.*句末/);
  assert.doesNotMatch(requests[0],/低头思考|轻轻摇头/);
  await send('（缓慢挥手，再点头）这句不能发');
  await page.waitForFunction(()=>__npc.playerGesture.token==='wave');
  await send('换一句');
  await until(2);
  await page.waitForTimeout(1300);
  assert.equal(requests.length,2);
  assert.match(requests[1],/换一句/);
  assert.doesNotMatch(requests[1],/这句不能发|点头/);
  assert.equal(await page.evaluate(()=>__npc.playerGesture.playing),null);
  for(let i=0;i<3;i++){
    await input.fill('（摇头）可以');
    await input.press('Alt+2');
    await input.press('Enter');
    await until(3+i);
    const g=await page.evaluate(()=>__npc.lastGestureContext);
    console.log('混合动作',i+1,g?.sequence,g?.frames);
    assert.match(requests[2+i],/点头.*摇头/,JSON.stringify(g));
  }
  await page.evaluate(()=>__npc.setHuman(false));
  await send('（用力挥手）你好');
  await until(6);
  assert.doesNotMatch(requests[5],/挥手|用力|第1个动作/);
  await page.evaluate(()=>{__npc.setHuman(true);__npc.setFusion(false);});
  await send('（摇头）好');
  await until(7);
  assert.doesNotMatch(requests[6],/摇头|第1个动作/);
  assert.deepEqual(errors,[]);
  console.log('输入纠错、纯动作、动作时间、备注隔离、抢话、快捷键组合、隐藏模型、关闭融合均通过');
}finally{
  await browser?.close();
  await server.close();
}
