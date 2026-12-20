import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { graphicsArgs } from './graphics-args.mjs';

const host = 'http://127.0.0.1:4180';
const npc = 'http://127.0.0.1:5178';
assert.equal(await (await fetch(npc+'/__native_ready')).text(), 'native-v1');
const browser = await chromium.launch({args:graphicsArgs});
try {
  const page = await browser.newPage({viewport:{width:1400,height:830}});
  const errors = [];
  page.on('pageerror',err=>{console.error(err.stack?.slice(0,320));errors.push(err.message)});
  await page.route('**/*', r => [host,npc].includes(new URL(r.request().url()).origin)
    ? r.continue() : r.abort());
  await page.goto(host+'/?cam=realsense&joint=1&voiceOnly=1',{waitUntil:'domcontentloaded'});
  const frame = await (await page.waitForSelector('#npc-scene')).contentFrame();
  await frame.waitForURL(npc+'/**',{waitUntil:'domcontentloaded'});
  const ready = () => frame.waitForFunction(()=>window.__npc?.perception &&
    document.querySelector('#player-link span')?.textContent.includes('已连接'),null,{timeout:45000});
  await ready();
  await frame.evaluate(()=>{
    const n=window.__npc, think=n.brain.think.bind(n.brain);
    if(n.brain.mode!=='mock') throw Error('需要 Mock 模式');
    if(document.getElementById('tts-toggle').checked) document.getElementById('tts-toggle').click();
    window.calls=[];
    n.brain.think=(text,opts)=>{
      const {observation,visibleExpression,gesture,bodyContext}=opts;
      calls.push({text,observation,visibleExpression,gesture,bodyContext});
      return think(text,opts);
    };
  });
  const calls = () => frame.evaluate(()=>window.calls);
  const turn = async ticket => {
    const result = await page.evaluate(({npc,ticket})=>new Promise(resolve=>{
      const timer=setTimeout(()=>resolve('timeout'),12000);
      function receive({origin,data}){
        if(origin!==npc || data.ticket!==ticket || data.result==='accepted')return;
        clearTimeout(timer);
        window.removeEventListener('message',receive);
        resolve(data.result);
      }
      window.addEventListener('message',receive);
      document.querySelector('#npc-scene').contentWindow.postMessage({
        type:'semantic-turn',ticket,observation:'玩家挥手。推测：在打招呼',at:Date.now()
      },npc);
    }),{npc,ticket});
    assert.equal(result,'done');
  };
  const smile = () => page.evaluate(npc=>{
    const send = () => document.querySelector('#npc-scene').contentWindow.postMessage({
      type:'vrm-pose',bones:{leftHand:[0,0,0,1]},face:{happy:.85},at:Date.now()
    },npc);
    send();
    window.poseTimer=setInterval(send,40);
  },npc);
  const stop = () => page.evaluate(()=>clearInterval(window.poseTimer));
  await smile();
  await frame.waitForFunction(()=>__npc.perception.entities[0]?.visibility==='clear' &&
    __npc.playerVrm.expressionManager.getValue('happy')>.7);
  await turn('front');
  const front=await calls();
  assert.equal(front.length,1);
  assert.equal(front[0].text,'');
  assert.equal(front[0].visibleExpression,'露出笑容');
  assert.doesNotMatch(JSON.stringify(front),/挥手|推测|打招呼/);
  await stop();
  await ready();
  await frame.waitForFunction(()=>__npc.playerVrm.expressionManager.getValue('happy')<.1);
  await turn('stale');
  assert.equal((await calls()).length,1);
  console.log('Front: model expression only. Tracking loss: restored and ignored stale labels.');

  await frame.locator('#view').click({position:{x:72,y:170}});
  // 外层失焦会转发一次松键，等父窗口完成焦点切换。
  await page.waitForTimeout(300);
  await page.keyboard.down('w');
  try { await frame.waitForFunction(()=>__npc.body.pos.z < -1.3,null,{timeout:5500}); }
  finally { await page.keyboard.up('w'); console.log(await frame.evaluate(()=>[__npc.body.pos.toArray(),document.activeElement.tagName,__npc.perception.entities[0].visibility])); }
  await frame.waitForFunction(()=>__npc.perception.entities[0]?.visibility==='out_of_fov');
  await smile();
  await frame.waitForFunction(()=>__npc.playerVrm.expressionManager.getValue('happy')>.7);
  await ready();
  await turn('behind');
  assert.equal((await calls()).length,1);
  await page.evaluate(async()=>{
    const event={version:1,kind:'voice',at:Date.now(),provider:'测试',utterance:'你好',
      text:'玩家点头',actions:['点头'],oneShot:true,analysis:{interpretation:'可能同意'}};
    const r=await fetch('/npc/v1/events',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(event)});
    if(!r.ok)throw Error('synthetic request failed');
  });
  await frame.waitForFunction(()=>window.calls.length===2);
  await ready();
  const behind=await calls();
  assert.equal(behind.length,2);
  assert.equal(behind[1].text,'你好');
  assert.equal(behind[1].gesture,null);
  assert.doesNotMatch(JSON.stringify(behind[1]),/挥手|推测|点头|同意|笑容|playerHeadHeightCm|distanceCm/);
  assert.deepEqual(errors,[]);
  console.log('Behind: automatic vision silent, one-shot speech delivered once without hidden details.');
} finally {
  await browser.close();
}
