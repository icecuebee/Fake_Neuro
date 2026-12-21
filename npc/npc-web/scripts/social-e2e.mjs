// Run alongside start-social.cmd. The browser intercepts events and LLM calls.
// All poses and audio inputs are synthetic. No API key or media permission needed.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {graphicsArgs} from './graphics-args.mjs';
import {fallbackPlan} from '../src/brain/index.js';

const host='http://127.0.0.1:4180',npc='http://127.0.0.1:5178';
const browser=await chromium.launch({args:[...graphicsArgs,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
const page=await browser.newPage({viewport:{width:1440,height:900}});
const errors=[],messages=[],voices=[],routes=[];
const batch={session:'synthetic',version:1,oldest:1,latest:0,events:[]};
page.on('pageerror',e=>errors.push(e.message));
page.on('response',r=>{
  if(r.url()===npc+'/__joint_voice')voices.push([r.request().postDataJSON().sid,r.status()]);
});
await page.route('**/*',async r=>{
  const req=r.request(),url=new URL(req.url());
  if(![host,npc].includes(url.origin))return r.abort();
  if(url.pathname.startsWith('/__npc_input/')){
    const after=Number(url.searchParams.get('after'));
    return r.fulfill({json:{...batch,events:batch.events.filter(e=>e.id>after)}});
  }
  if(url.pathname==='/__npc_llm/status')
    return r.fulfill({json:{ready:true,host:'example.invalid',model:'server-test'}});
  if(['/__npc_llm/chat/completions','/synthetic/chat/completions'].includes(url.pathname)){
    routes.push(url.pathname);
    if(url.pathname.startsWith('/__npc_llm/')){
      assert.equal(req.headers().authorization,undefined);
      assert.equal(req.postDataJSON().model,'server-test');
    }
    const body=req.postDataJSON();
    const [system,user]=body.messages;
    messages.push([system.content,user.content]);
    const plan=fallbackPlan(Number(user.content.match(/turn_id 用 (\d+)/)?.[1]||1));
    plan.utterance.text='模拟回应第'+messages.length+'句。';
    if(user.content.includes('我把杯子递给你')){
      plan.utterance.text='我先不接，手有点酸。';
      plan.utterance.execution={decision:'decline',order:'before'};
    }
    return r.fulfill({json:{choices:[{message:{content:JSON.stringify(plan)}}]}});
  }
  if(req.method()==='POST'&&url.pathname!=='/__joint_voice')return r.abort();
  return r.continue();
});
let f;
try{
  await page.goto(host+'/?cam=default&joint=1&safe=1&scene=lounge');
  f=await (await page.waitForSelector('#npc-scene')).contentFrame();
  await f.waitForURL(npc+'/lounge.html');
  const wait=fn=>f.waitForFunction(fn,null,{timeout:45000});
  const click=q=>f.locator(q).click();
  const done=()=>wait(()=>!window.__lounge().busy);
  await wait(()=>window.__lounge?.().actors.every(a=>a.seen));
  await f.getByText(/已连接 · 已处理/).first().waitFor({state:'attached'});
  if(process.env.NPC_TEST_TTS==='1'){
    await click('#chat');
    await wait(()=>window.__lounge().social);
    await done();
    assert.deepEqual(voices,[[3,200],[5,200]]);
    console.log('local WAV for two actors');
  }
  await click('#settings');
  await f.locator('#tts-toggle').uncheck();
  await f.locator('#local-model').waitFor({state:'visible'});
  assert.equal(await f.locator('#api-source').inputValue(),'local');
  assert.equal(await f.locator('#token').isVisible(),false);
  assert.equal(await f.evaluate(()=>window.__lounge().mode),'mock');
  assert.equal(routes.length,0);
  await click('#api-toggle');
  await wait(()=>window.__lounge().mode==='llm');
  await click('#close-media');
  await click('#chat');
  await wait(()=>window.__lounge().social);
  await done();
  assert.equal(messages.length,2);
  assert(!messages[0][1].includes('玩家说'));
  assert.match(messages[1][1],/模拟回应第1句/);
  assert.notEqual(...messages.map(([s])=>s.match(/你是(林曳|小屿)。/)?.[1]));
  assert.deepEqual(routes,['/__npc_llm/chat/completions','/__npc_llm/chat/completions']);
  console.log('two personas, second speaker heard first model reply');
  await click('#settings');
  await f.selectOption('#api-source','manual');
  await wait(()=>window.__lounge().mode==='mock');
  await f.fill('#endpoint',npc+'/synthetic');
  await f.fill('#model','local-test');
  await click('#api-toggle');
  await wait(()=>window.__lounge().mode==='llm');
  await click('#close-media');
  await page.evaluate(()=>{
    const frame=document.getElementById('npc-scene').contentWindow;
    window.inject=setInterval(()=>frame.postMessage({type:'vrm-pose',at:Date.now(),
      bones:{head:[0,0,0,1],rightUpperArm:[0,0,.6,.8]},face:{happy:1}},'http://127.0.0.1:5178'),45);
  });
  await wait(()=>window.__lounge().live);
  await page.waitForTimeout(750);
  batch.events.push({version:1,id:++batch.latest,session:batch.session,kind:'voice',oneShot:true,
    utterance:'小屿，听得到吗',actions:['右手挥手'],guess:'非玩家台词',description:'未观察的内容'});
  await wait(()=>window.__lounge().busy);
  await done();
  assert.equal(messages.length,3);
  assert.equal(routes[2],'/synthetic/chat/completions');
  const [system,user]=messages[2];
  assert.match(system,/你是小屿。/);
  assert.match(user,/听得到吗/);
  assert.match(user,/露出笑容/);
  assert.doesNotMatch(user,/非玩家台词|未观察的内容|右手挥手/);
  await page.evaluate(()=>clearInterval(window.inject));
  await wait(()=>!window.__lounge().live);
  console.log('pose and expression, voice attribution, input isolation, lost tracking');
  await click('#auto');
  await wait(()=>window.__lounge().social);
  await click('#auto');
  await done();
  await page.waitForTimeout(500);
  assert(!await f.locator('#speech').isVisible());
  console.log('autonomous opening and cancel');
  await click('#chat');
  await wait(()=>window.__lounge().social);
  batch.events.push({version:1,id:++batch.latest,session:batch.session,kind:'text',
    utterance:'林曳，优先听我说',actions:[]});
  await wait(()=>document.getElementById('log').textContent.includes('优先听我说'));
  await done();
  assert.equal(messages.filter(([,u])=>u.includes('优先听我说')).length,1);
  assert.match(messages.at(-1)[0],/你是林曳。/);
  assert.equal((await f.locator('#log').innerText()).match(/优先听我说/g)?.length,1);
  console.log('player input takes priority, no duplicate delivery');
  const before=await f.evaluate(()=>window.__lounge());
  await click('#auto');
  await wait(()=>window.__lounge().social);
  await done();
  await click('#auto');
  const after=await f.evaluate(()=>window.__lounge());
  assert.match(messages.at(-1)[1],/我把杯子递给你/);
  assert.match(await f.locator('#log').innerText(),/我先不接，手有点酸。/);
  assert.equal(after.pair,null);
  assert.equal(after.holder,before.holder);
  assert.deepEqual(after.actors.map(a=>a.position),before.actors.map(a=>a.position));
  assert.deepEqual(errors,[]);
  console.log('declined peer invitation keeps both positions and cup ownership');
} catch(e){
  console.error(errors,voices,messages.map(([s,u])=>[s.length,u.slice(0,80)]),
    await f?.locator('#log').innerText({timeout:2000}).catch(()=>null));
  throw e;
}finally{await browser.close();}
