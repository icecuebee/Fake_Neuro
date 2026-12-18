import { graphicsArgs } from './graphics-args.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { PLAYER_ACTIONS } from '../src/compile/playerGesture.js';

const server = await createServer({ server: { port: 5257, open: false }, logLevel: 'error' });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ args: [...graphicsArgs] });
  const page = await browser.newPage({ viewport: { width: 940, height: 660 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('npc-web.settings.v1', JSON.stringify({mode:'mock',tts:false})));
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.__npc?.perception, null, {timeout:90000});
  await page.evaluate(() => {
    const n = __npc;
    n.body.teleport(0,1.6);
    n.setRecall(false);
    n.setIdle(false);
    n.setAttentionGate(false);
    n.rig.setHeadTurn(false);
  });
  await page.waitForFunction(() => __npc.perception.entities.find(e => e.id === 'player_1')?.visibility === 'clear');
  async function send(keys, text) {
    const start = await page.evaluate(() => __npc.recorder.entries.length);
    await page.fill('#input', text);
    for (const [i, k] of keys.entries()) {
      if (i) await page.waitForFunction(() => !__npc.playerGesture.playing);
      await page.keyboard.press('Alt+' + k);
    }
    await page.keyboard.press('Enter');
    await page.waitForFunction(index => __npc.recorder.entries.slice(index).some(e => e.source === 'mock'), start);
    const rows = await page.evaluate(index => __npc.recorder.entries.slice(index).map(e => ({
      source: e.source, text: e.plan.utterance.text, sequence: e.fusion?.gesture?.sequence,
      segments: e.fusion?.gesture?.segments, meaning: e.fusion?.meaning,
    })), start);
    const row = rows.at(-1);
    console.log(keys.join('→'), text, row.sequence, row.meaning, row.text);
    if (keys.length && !row.sequence?.length) console.log(row.segments);
    assert.deepEqual(rows.map(r => r.source), ['mock'], '不单独触发反射');
    return row;
  }
  const lines = ['再见啦','我不同意','这个设计很棒','我想问一下','不知道怎么选','可以','怎么办','谢谢你','然后呢','没事'];
  const failures = [];
  for (const [i, a] of PLAYER_ACTIONS.entries()) {
    const row = await send([a.key], lines[i]);
    if (row.sequence?.join() !== a.token || !row.meaning) failures.push(a.token);
  }
  assert.deepEqual((await send(['2','6'], '这个方案嘛')).sequence, ['nod','shake']);
  const plain = await send([], '1234567890');
  assert.equal(plain.sequence, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
  console.log('十个组合键立即提交、动作顺序、无重复和下一轮隔离均通过');
} finally {
  await browser?.close();
  await server.close();
}
