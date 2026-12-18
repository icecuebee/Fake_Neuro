// 显式运行才调用付费模型。独立浏览器，不读取用户历史，使用固定的虚构对白。
// 使用 node scripts/verify-live-motion.js [场景名字...]。不纳入日常回归。
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';

const cases = {
  invite: '昨晚吵架的事是我的错。明天还能一起去看展吗？如果有顾虑就直说。',
  turn: '试着先犹豫、再下决心。就说“我再想想，还是答应你吧。”，在“还是”这个词上转变心态。',
  greet: '好久不见，我刚下车就来找你啦！',
  compare: '两张海报，一张留白很多，一张色彩很满。你会怎么给我介绍它们的区别？',
  praise: '刚才大家都说你做的动画太棒了，你是不是偷偷练了很久？',
  reject: '要不我直接把你的作品署上我的名字，就这么定了？',
  quiet: '今天有点难过，先别给建议，陪我安静待一会儿好吗？',
  right: '请只用你的右手向我打个招呼，左胳膊保持原样。',
  left: '我没听清楚。能用你自己的左手朝我示意一下吗？右手先放松。',
};
const keys = process.argv.slice(2).filter(k => k !== '--speech-clock');
const chosen = keys.length ? keys : Object.keys(cases).filter(key => !['turn', 'invite'].includes(key));
if (chosen.some(k => !Object.hasOwn(cases, k))) throw Error('未知场景');
const server = await createServer({ server: { port: 5261, open: false }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const { ready, model } = await (await fetch(url + '__npc_llm/status')).json();
  if (!ready) throw Error('未发现本地配置');
  browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 660 } });
  const speechClock = process.argv.includes('--speech-clock');
  await page.addInitScript(enabled => {
    localStorage.setItem('npc-web.settings.v1', JSON.stringify({ mode: 'llm', local: true, tts: enabled }));
    if (!enabled) return;
    // 只模拟发声时钟，不估计真人听感，也不计为实测音频。
    let timer;
    speechSynthesis.cancel = () => clearTimeout(timer);
    speechSynthesis.speak = utterance => {
      utterance.onstart?.();
      timer = setTimeout(() => utterance.onend?.(), utterance.text.length * 205);
    };
  }, speechClock);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message.slice(0, 120)));
  page.on('response', r => { if (r.url().endsWith('/chat/completions')) console.log('HTTP', r.status()); });
  await page.goto(url);
  await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 80000 });
  await page.evaluate(() => {
    const n = window.__npc;
    if (n.brain.mode !== 'llm' || !n.ui.settings.local) throw Error('未使用本机模型服务');
    n.setIdle(false);
    n.setReaction(false);
    n.setRecall(false);
    n.setAttentionGate(false);
    n.rig.setHeadTurn(false);
  });
  const results = [];
  for (const key of chosen) {
    const row = await page.evaluate(async ({key, text}) => {
      const n = window.__npc;
      n.memory.reset();
      const tick = () => new Promise(r => requestAnimationFrame(r));
      await tick(); await tick();
      const nodes = Object.entries(n.rig.frame.bones).filter(([name]) =>
        /^(head|neck|spine|chest|(left|right)(Shoulder|UpperArm|LowerArm))$/.test(name));
      const q = nodes.map(([,b]) => b.node.quaternion.clone());
      const peak = {};
      let samples = 0, running = true, beforeFull = false, armBeforeFull = false;
      const record = () => {
        if (!running) return;
        if (n.player.playing) {
          samples++;
          if (n.recorder.entries.length === start && n.player.state.active.some(t => t.startsWith('body:'))) beforeFull = true;
          nodes.forEach(([name, b], i) => {
            const angle = b.node.quaternion.angleTo(q[i]) * 180 / Math.PI;
            if (!Number.isFinite(angle)) throw Error('非有限角度');
            if (n.recorder.entries.length === start && name.endsWith('UpperArm') && angle > 2) armBeforeFull = true;
            peak[name] = Math.max(peak[name] ?? 0, +angle.toFixed(1));
          });
        }
        requestAnimationFrame(record);
      };
      const start = n.recorder.entries.length;
      record();
      await n.send(text);
      const rec = n.recorder.entries.slice(start).find(r => ['llm', 'fallback', 'mock'].includes(r.source));
      const deadline = performance.now() + 45000;
      while (n.player.playing && performance.now() < deadline) await tick();
      running = false;
      if (!rec) throw Error('未生成对话记录');
      return { key, text, source: rec.source, valid: rec.validation_ok, ms: rec.latency_ms,
        beforeFull, armBeforeFull, timings: rec.timings, bodyStartMs: rec.body_start_ms, streamed: rec.timings?.streamed, errors: rec.validation_errors, warnings: rec.validation_warnings,
        mind: rec.plan.utterance.mind, pivotSec: rec.compiled?.motion?.mind?.pivotSec,
        line: rec.plan.utterance.text, body: rec.plan.body ?? [], actions: rec.plan.timeline.map(a => a.sem),
        mood: rec.plan.expression.map(e => e.emotion), sampleCount: samples, peak, complete: !n.player.playing };
    }, {key, text: cases[key]});
    results.push(row);
    console.log(JSON.stringify(row));
    if (row.source !== 'llm' || !row.valid || !row.complete || !row.sampleCount) { process.exitCode = 1; break; }
  }
  if (errors.length) throw Error(errors.join(', '));
  await mkdir('reports', { recursive: true });
  const file = 'reports/live-motion-' + Date.now() + '.json';
  await writeFile(file, JSON.stringify({ model, speechClock, results }, null, 2) + '\n');
  console.log(file);
} finally {
  await browser?.close();
  await server.close();
}
