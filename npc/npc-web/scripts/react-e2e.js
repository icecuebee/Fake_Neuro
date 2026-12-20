/**
 * S2.5 端到端验收：不用翻面板，也能看出她「看没看到你做动作」
 *
 * 验的是**角色身上**的四件事，不是面板上的一行字：
 *   ① 正面按 1 → 她无声回挥，不弹气泡
 *   ② 同一次动作只回一次（不能连挥十几次 / 台词叠音）
 *   ③ 背后按 1 → 完全沉默（这是契约，不是漏触发）
 *   ④ 从背后走回正面 → 无声转头示意
 * 另外验：连按两次各回一次、关掉开关后不反应、面板有「她的反应」一行。
 *
 * 为什么用 page.keyboard.press：上一轮那个 bug 就是「模块测试全绿、
 * 真按键没反应」。反射挂在 keydown 之后，只有真按键才验得到整条链。
 *
 * 为什么在页面里 rAF 轮询而不是外面 sleep：软渲染 3–8 fps，
 * 固定时长取样很容易落在「动作刚起播 / 还没攒够帧」的瞬间。
 *
 *   npm run react:e2e
 */

import { settlePlayer } from './settle-player.mjs';
import { graphicsArgs } from './graphics-args.mjs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5203, strictPort: false, open: false }, logLevel: 'warn' });
await server.listen();

const browser = await chromium.launch({
  args: [...graphicsArgs],
});
const page = await browser.newPage({ viewport: { width: 1300, height: 820 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.addInitScript(() => localStorage.setItem('npc-web.settings.v1', JSON.stringify({ mode: 'mock' })));
await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });
// headless 下 SpeechSynthesis 行为不可控，关掉；气泡和动作照常验
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1200);

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

/** 反射记录条数。比 lastReaction 更可靠：它是只增不减的事实 */
const reflexCount = () =>
  page.evaluate(() => window.__npc.recorder.entries.filter((e) => e.source === 'reflex').length);

/** 读最近一次反应（含台词与实际动作） */
const readLast = () =>
  page.evaluate(() => {
    const r = window.__npc.lastReaction;
    return r
      ? {
          kind: r.kind, sem: r.sem, label: r.label, text: r.text,
          acts: r.acts ?? [], visibility: r.visibility, ageSec: r.ageSec,
        }
      : null;
  });

/** 把玩家挪到某处，等门控把新位置吸收进去（页面内按帧判稳） */
function settleAt(x, z, expectSeen) {
  return settlePlayer(page, x, z, expectSeen);
}

/** 等「反射记录比 base 多至少 1 条」，顺便把气泡和反应一起捞出来 */
async function waitReflex(base, budget = 16000) {
  return page.evaluate(
    ([from, ms]) =>
      new Promise((resolve) => {
        const t0 = performance.now();
        const tick = () => {
          const n = window.__npc;
          const count = n.recorder.entries.filter((e) => e.source === 'reflex').length;
          if (count > from) {
            const lr = n.lastReaction;
            return resolve({
              ok: true,
              count: count - from,
              elapsed: Math.round(performance.now() - t0),
              last: lr
                ? { kind: lr.kind, sem: lr.sem, label: lr.label, text: lr.text, acts: lr.acts ?? [] }
                : null,
              speech: document.getElementById('speech-text')?.textContent ?? '',
              speechVisible: !document.getElementById('speech')?.hidden,
              playerPlaying: n.player.playing,
            });
          }
          if (performance.now() - t0 > ms) {
            return resolve({ ok: false, count: 0, elapsed: Math.round(performance.now() - t0) });
          }
          requestAnimationFrame(tick);
        };
        tick();
      }),
    [base, budget],
  );
}

async function press(key) {
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press(key);
}

console.log('\n═══ S2.5：她把「看没看到」演出来，不用翻面板 ═══\n');

/* ── 1. 正面按 1：回声 + 台词 ── */
console.log('【1】站在她正前方（1.6 m），真按数字键 1（挥手）');
const at1 = await settleAt(0, 1.6, true);
console.log(`  门控稳定：vis=${at1.visibility} seen=${at1.seen}（${at1.ms}ms）`);
check(at1.seen === true, `正面应看得见，实际 seen=${at1.seen}`);

const base0 = await reflexCount();
await press('1');
const r1 = await waitReflex(base0);
console.log(
  `  反应：${r1.ok ? `${r1.last?.kind} / ${r1.last?.label}` : '[超时]'}  ` +
    `台词「${r1.last?.text ?? '—'}」  动作 ${JSON.stringify(r1.last?.acts ?? [])}  ` +
    `新增 ${r1.count} 条 · ${r1.elapsed}ms`,
);
check(r1.ok, '正面按 1 之后应该真的出现一次反射（不是只写在面板里）');
check(r1.last?.kind === 'recognized', `应为 recognized，实际 ${r1.last?.kind}`);
check(r1.last?.sem === 'wave', `应认出 wave，实际 ${r1.last?.sem}`);
check((r1.last?.acts ?? []).includes('wave'), `她应该回声挥手，实际动作 ${JSON.stringify(r1.last?.acts)}`);
check(r1.last?.text === '', '看见挥手时只用动作回应');
check(!r1.speechVisible, '自动反应不应弹出对白');
check(r1.playerPlaying === true, '反射要真的驱动播放器，不是只发了个文本');
check(r1.count === 1, `一次起播只能回一次，实际新增 ${r1.count} 条`);
await page.screenshot({ path: path.resolve('shots/react-1-echo.png') });

/* ── 2. 同一次动作播完，不许再补「没看懂」 ── */
console.log('\n【2】等这 1.5s 的挥手播完，看她会不会改口');
await page.waitForTimeout(2800);
const c2 = await reflexCount();
console.log(`  反射记录总数：${base0} → ${c2}`);
check(c2 === base0 + 1, `动作播完不该再补一次反应，实际多了 ${c2 - base0} 条`);
const l2 = await readLast();
check(l2?.kind === 'recognized', `上次反应不该被 vague 覆盖，实际 ${l2?.kind}`);

/* ── 3. 背后按 1：沉默 ── */
console.log('\n【3】绕到她正后方，按**同一个** 1');
const at3 = await settleAt(0, -1.6, false);
console.log(`  门控稳定：vis=${at3.visibility} seen=${at3.seen}`);
check(at3.seen === false, `背后应看不见，实际 seen=${at3.seen}`);
const base1 = await reflexCount();
await press('1');
await page.waitForTimeout(3800);
const c3 = await reflexCount();
const l3 = await readLast();
console.log(`  反射新增 ${c3 - base1} 条 · 上次反应仍是 ${l3?.kind} / ${l3?.label}`);
check(c3 === base1, `看不见时必须完全沉默，实际冒出 ${c3 - base1} 次反应`);
check(l3?.kind === 'recognized', '看不见不该改写「上次反应」');
await page.screenshot({ path: path.resolve('shots/react-2-silent.png') });

/* ── 4. 走回正面：无声转头示意 ── */
console.log('\n【4】从背后走回正前方 —— 她重新看见你了');
const base2 = await reflexCount();
const at4 = await settleAt(0, 1.6, true);
await page.waitForTimeout(900);
const r4 = await waitReflex(base2, 4000);
console.log(
  `  门控：vis=${at4.visibility} · 反应：${r4.ok ? `${r4.last?.kind}「${r4.last?.text}」` : '[无新反应]'}`,
);
check(r4.ok, '重新看见时应触发无声反应');
check(r4.last?.kind === 'missed_late', `应为 missed_late，实际 ${r4.last?.kind}`);
check(r4.last?.text === '', '重新出现时不自动追述漏看的动作');
check((r4.last?.acts ?? []).length > 0, '后知后觉也要有动作（往别处找 + 摊手）');
await page.screenshot({ path: path.resolve('shots/react-3-late.png') });

/* ── 5. 连按两次：各回一次 ── */
console.log('\n【5】连按两次 1（两次独立起播）');
const base3 = await reflexCount();
await press('1');
const p1 = await waitReflex(base3);
await page.waitForTimeout(2600);
await press('1');
const p2 = await waitReflex(base3 + 1);
const c5 = await reflexCount();
console.log(`  第一次 ${p1.ok ? p1.last?.sem : '超时'} · 第二次 ${p2.ok ? p2.last?.sem : '超时'} · 共新增 ${c5 - base3} 条`);
check(p1.ok && p2.ok, '两次起播都要有回声');
check(c5 - base3 === 2, `连按两次应恰好回两次，实际 ${c5 - base3} 次`);

/* ── 6. 关掉开关：退回只看面板 ── */
console.log('\n【6】关掉「看见就回应」');
await page.evaluate(() => {
  const t = document.getElementById('react-toggle');
  if (t?.checked) t.click();
});
await page.waitForTimeout(500);
const base4 = await reflexCount();
await press('1');
await page.waitForTimeout(3400);
const c6 = await reflexCount();
console.log(`  关掉后按 1，反射新增 ${c6 - base4} 条`);
check(c6 === base4, '开关关掉后不该再有反射（这是留给对照用的反证）');
await page.evaluate(() => {
  const t = document.getElementById('react-toggle');
  if (t && !t.checked) t.click();
});
await page.waitForTimeout(300);

/* ── 7. 面板 ── */
console.log('\n【7】F2 面板里「她的反应」一行');
await page.keyboard.press('F2');
await page.waitForTimeout(900);
const rows = await page.evaluate(() => {
  const dl = document.getElementById('perception-stats');
  const out = {};
  const kids = [...dl.children];
  for (let i = 0; i < kids.length; i += 2) out[kids[i].textContent] = kids[i + 1]?.textContent;
  return out;
});
console.log(`  她的反应：${rows['她的反应'] ?? '（无）'}`);
check('她的反应' in rows, '面板应有「她的反应」一行');
check((rows['她的反应'] ?? '—') !== '—', '刚做过动作，这一行不该是空的');
await page.screenshot({ path: path.resolve('shots/react-4-panel.png') });

/* ── 8. 页面报错 ── */
console.log(errors.length ? `\n页面报错 ${errors.length} 条：\n  ${errors.slice(0, 3).join('\n  ')}` : '\n页面无报错');
check(errors.length === 0, `页面有 ${errors.length} 条报错`);

console.log(`\n${'─'.repeat(56)}`);
if (failures.length) {
  console.log(`✗ ${failures.length} 项不通过：\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log('✓ S2.5 通过：正面无声回应 / 一次一回 / 背后沉默 / 回来补动作 / 开关可对照');
}

await browser.close();
await server.close();
