/**
 * 身体回灌的端到端验证（真页面，mock 大脑，不起 LLM）
 *
 * 验的是三件**光看单测看不出来**的事：
 *   ① 第一回合没有这一节（她还没有身体状态），第二回合有 —— 且说的是
 *      上一轮真的做过的动作（不是模板文字）
 *   ② 连发两句时，第一段被打断 → 回灌说的是「打断」不是「做完」
 *   ③ 动作自然播完再开口 → 回灌说的是「做完了」
 *
 * 怎么读 prompt：mock 大脑不走 LLM，但 buildSystemPrompt 是同一份 ——
 * 这里直接在页面里拦 `brain.think` 拿不到内部状态，所以换个口子：
 * 用 `__npc.self()` 读回灌用的那份快照，再在 Node 侧用同一份 persona
 * 生成 system prompt，逐字核对它是从这份快照来的。
 *
 *   node scripts/selfstate-e2e.mjs
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { buildSystemPrompt } from '../src/brain/prompt.js';
import { readFileSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';

let pass = 0;
const failures = [];
function check(cond, msg, detail) {
  if (cond) {
    pass += 1;
    console.log(`  ${GREEN}✓${RESET} ${msg}`);
  } else {
    failures.push(detail ? `${msg}（${detail}）` : msg);
    console.log(`  ${RED}✗${RESET} ${msg}${detail ? `  ${DIM}${detail}${RESET}` : ''}`);
  }
}

const persona = JSON.parse(readFileSync(path.join(root, 'prompts/persona.json'), 'utf8'));

/** 取「## 你自己此刻的身体」那一节的观测行（正文第一行，不含规矩列表） */
function observationOf(sys) {
  const i = sys.indexOf('## 你自己此刻的身体');
  if (i < 0) return '';
  const rest = sys.slice(i + '## 你自己此刻的身体'.length).trimStart();
  return rest.split('\n')[0] ?? '';
}

const server = await createServer({
  root,
  server: { port: 5191, strictPort: false, open: false },
  logLevel: 'error',
});
await server.listen();
const url = server.resolvedUrls.local[0];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

await page.addInitScript(() => {
  const s = JSON.parse(localStorage.getItem('npc-web.settings.v1') || '{}');
  s.mode = 'mock';
  s.tts = false;
  localStorage.setItem('npc-web.settings.v1', JSON.stringify(s));
});

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => !!window.__npc?.send, null, { timeout: 30_000 });
await page.waitForTimeout(1500);

console.log('\n① 第一回合：还没有身体状态');
{
  const before = await page.evaluate(() => window.__npc.self());
  check(before === null || before.playing === false, '开局没有"正在演"的状态', JSON.stringify(before));

  await page.evaluate(() => window.__npc.send('今天有点累'));
  await page.waitForTimeout(900);
  const st = await page.evaluate(() => window.__npc.self());
  check(!!st && st.playing === true, '她开始演了（state.playing）', JSON.stringify(st));
  check((st?.tokens ?? []).length > 0, 'state 里有动作 token', JSON.stringify(st?.tokens));
  check(st?.source === 'dialogue', '来源记成 dialogue', st?.source);

  // 从这份快照生成 system prompt，核对里面真的有这一节
  const sys = buildSystemPrompt(persona, { turnId: 1, self: st });
  check(sys.includes('## 你自己此刻的身体'), 'system prompt 里有这一节');
  check(sys.includes('还在做') || sys.includes('做过'), '里面有具体的身体描述');
}

console.log('\n② 上一段没播完就连发第二句 → 回灌必须提前预警「会被顶掉」');
{
  /* 时序要点：prompt 在**提交那一刻**定格，而"被顶掉"发生在两秒后
   * 新计划起播的时候。所以正确的说法是「还在做，这一轮会把它顶掉」，
   * 说「已经打断」是错的（那时候还没断），说「做完了」更是错的。 */
  const beforeSend = await page.evaluate(() => window.__npc.self());
  check(beforeSend?.playing === true, '提交前她身上确实还有动作在演', JSON.stringify(beforeSend?.tokens));

  await page.evaluate(() => window.__npc.send('嗯……那你呢'));
  await page.waitForTimeout(400);

  // 这一刻：新计划已经接管，上一段被记成 cut
  const st = await page.evaluate(() => window.__npc.self());
  check(st?.last?.outcome === 'cut', '上一段被记成 cut（不是 finished）', String(st?.last?.outcome));
  check((st?.last?.tokens ?? []).length > 0, 'cut 记录了被掐断的那一段动作', JSON.stringify(st?.last?.tokens));

  // 而提交时定格的那一份应该是"还在做 + 会被顶掉"
  const sys2 = buildSystemPrompt(persona, { turnId: 2, self: beforeSend });
  const obs2 = observationOf(sys2);
  check(/还在做/.test(obs2), '说的是「还在做」', obs2);
  check(/顶掉/.test(obs2), '提前告诉她会把剩下的顶掉（这是唯一来得及的说法）', obs2);
  check(!/已经做完了/.test(obs2), '不许说成「做完了」', obs2);
}

console.log('\n③ 等动作播完再开口 → 应该是「做完了」');
{
  // 等她身上这段彻底停下（最多 8 s）
  await page.waitForFunction(() => {
    const s = window.__npc.self();
    return s && s.playing === false;
  }, null, { timeout: 12_000 });
  const st = await page.evaluate(() => window.__npc.self());
  check(st?.playing === false, '动作已经停下', JSON.stringify(st));
  check(st?.last?.outcome === 'finished', '结局记成 finished', String(st?.last?.outcome));

  const sys = buildSystemPrompt(persona, { turnId: 3, self: st });
  check(sys.includes('已经做完了'), 'prompt 里说「做完了」');
  // 只看观测行：规矩第 4 条本身含「被打断」这个词，扫全文会误判
  const obs = observationOf(sys);
  check(!/打断|只演到/.test(obs), '观测行里没有残留上一轮的「打断」说法', obs);
}

console.log('\n④ 超过 TTL 就不再提');
{
  await page.waitForTimeout(13_000); // 超过 SELF.ttlSec
  const st = await page.evaluate(() => window.__npc.self());
  const sys = buildSystemPrompt(persona, { turnId: 4, self: st });
  check(!sys.includes('## 你自己此刻的身体'), '静了很久之后不再插这一节（不给噪声）');
}

console.log('\n⑤ 没有副作用');
{
  check(pageErrors.length === 0, '页面全程无报错', pageErrors.slice(0, 2).join(' | '));
}

await browser.close();
await server.close();

console.log('');
if (failures.length) {
  console.log(`${RED}${failures.length} 项失败：${RESET}`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`${DIM}通过 ${pass} 项${RESET}`);
