import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { graphicsArgs } from './graphics-args.mjs';
import { once } from 'node:events';
import { createServer as tcp } from 'node:net';

const check = tcp();
check.listen(4180, '127.0.0.1');
await once(check, 'listening');
await new Promise(resolve => check.close(resolve));
const startDemo = () => createServer({ mode:'npc-demo', server:{ host:'127.0.0.1', open:false, port:5428 }, logLevel:'error' });
let server = await startDemo();
let browser, receiver;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ args:graphicsArgs });
  const page = await browser.newPage({ viewport:{width:1160,height:800} });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(base).origin && !url.pathname.startsWith('/__npc_llm/')) return route.continue();
    errors.push('unexpected external request');
    return route.abort();
  });
  await page.addInitScript(() => localStorage.setItem('npc-web.settings.v1', JSON.stringify({ mode:'llm', local:true })));
  await page.goto(base, { waitUntil:'domcontentloaded' });
  const ready = () => page.waitForFunction(() => {
    const button = document.querySelector('#player-link button');
    return window.__npc?.perception && button && !button.disabled && !button.hidden;
  }, null, {timeout:45000});
  try { await ready(); } catch (e) {
    console.error('boot', await page.locator('body').innerText().then(t => t.slice(0,180)), errors);
    throw e;
  }
  assert.equal(await page.evaluate(() => __npc.brain.mode), 'mock');
  assert.equal((await fetch(base+'__npc_input/health')).status, 403);
  const turns = () => page.evaluate(() => __npc.recorder.entries.filter(e=>e.plan?.utterance)
    .map(e=>[e.player_text,e.plan.utterance.text,e.source]));
  const button = page.locator('#player-link button');
  const response = page.locator('#speech-text');
  const record = () => page.evaluate(() => {
    const n = window.__npc;
    const bones = [n.playerVrm,n.vrm].map(v => v.humanoid.getNormalizedBoneNode('rightUpperArm'));
    const baseline = bones.map(b=>b.quaternion.clone());
    const stats = window.linkStats = {peak:[0,0], played:false};
    function frame() {
      if (stats !== window.linkStats) return;
      if (n.player.playing) stats.played=true;
      bones.forEach((b,i) => stats.peak[i]=Math.max(stats.peak[i],b.quaternion.angleTo(baseline[i])));
      requestAnimationFrame(frame);
    }
    frame();
  });
  for (const [i,label] of ['文字','动作','语音转写'].entries()) {
    await ready();
    assert.equal(await button.textContent(), '发送模拟'+label);
    await record();
    await button.click();
    await page.waitForFunction(id=>document.querySelector('#player-link small').textContent.startsWith('#'+id+' '),i+1);
    if (i !== 1) {
      await response.waitFor({state:'visible'});
      const speech = await response.textContent();
      assert.ok(speech.trim() && !speech.includes('可能在打招呼'));
      console.log(label,'NPC',speech);
    }
    await ready();
    const stats = await page.evaluate(()=>window.linkStats);
    console.log(label, stats);
    assert.ok(stats.peak[0] > .1,'player skeleton must move');
    if (i !== 1) assert.ok(stats.played,'NPC must play a plan');
    const plans = await turns();
    if (i === 1) {
      assert.ok(stats.played, 'visible movement must trigger a body reaction');
      assert.ok(plans.some(([,speech,source])=>source === 'reflex' && !speech), 'silent reflex');
    }
    const rows = plans.filter(t=>t[2]!=='reflex');
    assert.deepEqual(rows.map(t=>t[0]),i===2?['你好，NPC','再见']:['你好，NPC']);
    assert.ok(rows.every(t=>t[1] && t[2]==='mock'));
  }
  await page.reload({waitUntil:'domcontentloaded'});
  await ready();
  await page.waitForTimeout(900);
  assert.deepEqual(await turns(),[]);
  assert.deepEqual(errors,[]);
  console.log('HTTP v1 demo passed, no replay on reload');
  // 用另一个 Vite 实例启动与真实设备相同的接收入口。生产端仍然只使用合成数据。
  await page.close();
  receiver = await createServer({ mode:'npc-link', server:{ host:'127.0.0.1', open:false, port:5429 }, logLevel:'error' });
  await receiver.listen();
  const live = await browser.newPage();
  live.on('pageerror', e => errors.push(e.message));
  await live.goto(receiver.resolvedUrls.local[0], { waitUntil:'domcontentloaded' });
  const waitStatus = text => live.waitForFunction(t =>
    document.querySelector('#player-link span')?.textContent.includes(t),text,{timeout:45000});
  await waitStatus('已连接');
  const words = () => live.evaluate(()=>__npc.recorder.entries.filter(e=>e.source==='mock').map(e=>e.player_text));
  assert.deepEqual(await words(),[]);
  await server.close();
  server = null;
  await waitStatus('等待 4180');
  server = await startDemo();
  await server.listen();
  const url = server.resolvedUrls.local[0]+'__npc_input/next';
  // 模拟器重启后编号从 1 开始。通过本地测试请求只向模拟器发送换行。
  const until = Date.now()+10000;
  let sent = false;
  while (!sent && Date.now()<until) {
    const result = await fetch(url,{ method:'POST',headers:{'Sec-Fetch-Site':'same-origin','X-NPC-Link':'v1'} });
    sent = result.ok;
    if (!sent) await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(sent);
  await waitStatus('已处理 1');
  await live.waitForTimeout(900);
  assert.deepEqual(await words(),['你好，NPC']);
  assert.deepEqual(errors,[]);
  console.log('Live receiver passed: initial history skipped, reconnect delivered reset id 1 once');
} finally {
  await browser?.close();
  await receiver?.close();
  await server?.close();
}
