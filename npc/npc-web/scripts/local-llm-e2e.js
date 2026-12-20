// 只在本机跑。Node 端拦截全部模型请求，不连接供应商或打印凭据。
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const servers = [];
let browser;
const original = globalThis.fetch;
let authorized = 0;
const plan = JSON.stringify({
  turn_id: 1, intent: '验证配置', self_check: { want_to_convey: ['回应'] },
  utterance: { text: '收到。' }, timeline: [],
});
globalThis.fetch = async (url, options) => {
  const json = JSON.parse(options.body);
  if (!options.headers.Authorization?.startsWith('Bearer ') || !json.model ||
      !url.pathname.endsWith('/chat/completions') || options.redirect !== 'error') throw Error('转发参数不符');
  authorized++;
  if (!json.stream) return Response.json({ choices: [{ message: { content: plan } }] });
  const line = JSON.stringify({ choices: [{ delta: { content: plan } }] });
  return new Response('data: ' + line + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
};
try {
  const start = async port => {
    const server = await createServer({ server: { port, open: false }, logLevel: 'error' });
    servers.push(server);
    await server.listen();
    return server.resolvedUrls.local[0];
  };
  const url = await start(5235);
  const status = await (await original(url + '__npc_llm/status')).json();
  assert.ok(status.ready, '请在项目根目录提供有效的 .llm.local.json');
  assert.deepEqual(Object.keys(status).sort(), ['host', 'model', 'ready']);
  for (const path of ['.llm.local.json', '.llm.local.json?raw', '%2Ellm.local.json?import']) {
    assert.equal((await original(url + path)).status, 403);
  }
  const denied = await original(url + '__npc_llm/chat/completions', {
    method: 'POST', headers: { Origin: 'https://other.invalid', 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(denied.status, 403);
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).hostname !== 'localhost') return route.abort();
    return route.continue();
  });
  async function ready() {
    await page.waitForFunction(() => window.__npc?.brain?.ready, null, { timeout: 90000 });
    assert.equal(await page.inputValue('#brain-mode'), 'local');
    assert.equal(await page.inputValue('#llm-model'), status.model);
    assert.ok(await page.isDisabled('#llm-key'));
    assert.ok(await page.evaluate(() => !__npc.ui.settings.apiKey && !document.querySelector('#llm-key').value));
    assert.equal(await page.evaluate(() => __npc.brain.mode), 'llm');
  }
  await page.goto(url);
  await ready();
  await page.reload();
  await ready();
  console.log('首次进入和未保存刷新通过');
  await page.keyboard.press('F2');
  await page.uncheck('#tts-toggle');
  await page.keyboard.press('F3');
  await page.click('#save-settings');
  assert.ok(await page.evaluate(() => !('apiKey' in JSON.parse(localStorage.getItem('npc-web.settings.v1')))));
  for (const stream of [true, false]) {
    const result = await page.evaluate(async stream => {
      const r = await __npc.brain.think('验证本机配置', { stream });
      return [r.source, r.validation.ok, r.timings?.streamed];
    }, stream);
    assert.deepEqual(result, ['llm', true, stream]);
  }
  assert.equal(authorized, 2);
  console.log('流式和非流式均由服务器附加认证，页面未收到密钥');
  await page.selectOption('#brain-mode', 'mock');
  await page.click('#save-settings');
  await page.reload();
  await page.waitForFunction(() => window.__npc?.brain?.ready, null, { timeout: 90000 });
  assert.equal(await page.evaluate(() => __npc.brain.mode), 'mock');
  await page.goto(await start(5236));
  await ready();
  assert.deepEqual(errors, []);
  console.log('手动保存规则模式、换端口自动载入均通过');
} finally {
  globalThis.fetch = original;
  await browser?.close();
  for (const s of servers) await s.close();
}
