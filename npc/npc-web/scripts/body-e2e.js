import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5220, open: false }, logLevel: 'warn' });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1260, height: 840 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('npc-web.settings.v1', JSON.stringify({ mode: 'mock', tts: false, debug: true }));
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 90000 });
  await page.evaluate(() => {
    __npc.setReaction(false);
    __npc.setRecall(false);
    __npc.setIdle(false);
  });
  await page.fill('#motion-line', '你看左边，再看看右边，喜欢哪一个？');
  await page.click('#motion-compose');
  const plan = JSON.parse(await page.textContent('#plan-json'));
  assert.equal(plan.body.length, 3);
  assert.equal(plan.timeline.length, 0);
  assert.match(await page.textContent('#motion-count'), /3 拍 · 12 条/);
  for (const side of ['left', 'right']) {
    await page.waitForFunction(side => {
      const upper = __npc.rig.lastApplied[side + 'UpperArm']?.aim;
      return upper && +upper.split('/')[0] > -48;
    }, side);
    const { active, angle } = await page.evaluate(side => {
      const bone = __npc.rig.frame.bones[side + 'UpperArm'];
      return { active: __npc.player.state.active, angle: bone.node.quaternion.angleTo(bone.restLocal) };
    }, side);
    console.log(side, angle, active);
    assert.ok(Number.isFinite(angle) && angle > 0.1 && active.includes('body:' + side));
  }
  await page.waitForFunction(() => !__npc.player.playing);
  await page.evaluate(() => { __npc.send('两个方案怎么选？'); });
  await page.waitForFunction(() => __npc.recorder.entries.some(e => e.plan?.body?.length));
  const entry = await page.evaluate(() => __npc.recorder.entries.at(-1));
  assert.equal(entry.source, 'mock');
  assert.equal(entry.compiled.motion.body.length, 12);
  console.log('规则对话与试演均已生成独立轨道');
  await page.waitForFunction(() => !__npc.player.playing);


  await page.fill('#motion-line', '我再想想，还是答应你吧。');
  await page.selectOption('#motion-mind', 'hesitant-firm');
  await page.fill('#motion-pivot', '不存在');
  await page.click('#motion-compose');
  assert.match(await page.textContent('#motion-count'), /请填写/);
  await page.fill('#motion-pivot', '');
  await page.click('#motion-compose');
  assert.match(await page.textContent('#plan-summary'), /犹豫 → 坚定/);
  assert.equal(JSON.parse(await page.textContent('#plan-json')).utterance.mind.pivot, '还是');
  await page.waitForFunction(() => !__npc.player.playing);
  console.log('试演转折词校验和自动选词通过');

  // 在浏览器进程内模拟分块响应和发声起点，不发送任何请求，不评价音色或真实延迟。
  await page.evaluate(() => {
    document.querySelector('#tts-toggle').click();
    __npc.brain.setLLMConfig({ endpoint: 'https://body.invalid/v1', model: 'test', stream: true });
    __npc.brain.setMode('llm');
    const response = {
      turn_id: 2, intent: '征询意见', self_check: { want_to_convey: ['好奇'] },
      utterance: { text: '你觉得这个主意怎么样？', mind: { state: 'hesitant', intensity: 0.75, to: 'firm', pivot: '主意' } },
      body: [{ at: 1.3, left: { lift: 0.75, open: 0.61, fold: 0.32 }, head: { tilt: 0.38 } }],
      timeline: [],
    };
    const json = JSON.stringify(response);
    const i = json.indexOf('"body"');
    const nativeFetch = window.fetch;
    window.fetch = async (url, ...args) => {
      if (!String(url).startsWith('https://body.invalid')) return nativeFetch(url, ...args);
      return new Response(new ReadableStream({
        start(c) {
          const push = s => c.enqueue(new TextEncoder().encode('data: ' + s + '\n\n'));
          const chunk = content => push(JSON.stringify({ choices: [{ delta: { content } }] }));
          chunk(json.slice(0, i));
          window.finishTestPlan = () => { chunk(json.slice(i)); push('[DONE]'); c.close(); };
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    };
    speechSynthesis.speak = u => { u.onstart?.(); setTimeout(() => u.onend?.(), 20); };
    __npc.send('你有什么主意？');
  });
  await page.waitForFunction(() => window.finishTestPlan && __npc.player.state.active.includes('body:head'));
  await page.evaluate(() => finishTestPlan());
  await page.waitForFunction(() => __npc.recorder.entries.at(-1)?.source === 'llm');
  const final = await page.evaluate(() => __npc.recorder.entries.at(-1));
  assert.equal(final.plan.body[0].left.lift, 0.75);
  assert.deepEqual(final.compiled.motion.body.map(t => t.bone).sort(),
    ['head', 'leftHand', 'leftLowerArm', 'leftShoulder', 'leftUpperArm', 'neck']);
  assert.equal(final.compiled.motion.mind.pivot, '主意');
  assert.ok(final.utterance_locked);
  assert.ok(final.body_start_ms > 0);
  assert.notEqual(await page.evaluate(() => __npc.player.state.last?.outcome), 'cut');
  await page.waitForFunction(() => __npc.player.state.active.includes('body:left'));
  assert.deepEqual(errors, []);
  console.log('模拟流式台词先起势，完整计划接管成功');
} finally {
  await browser?.close();
  await server.close();
}
