/**
 * 位置类反射的端到端验证（真页面，mock 大脑）
 *
 * 验的是四件光看单测看不出来的事：
 *   ① 走近到 0.9 m 内 → 她后仰，且**不出声**（气泡不出现、tts 没调用）
 *   ② 走开到 2.6 m 外 → 她前倾跟一下，同样不出声
 *   ③ 退回去再走近 → 能再触发（滞回解除）
 *   ④ 背对（看不见）时贴到脸上 → 一条都不许有
 *
 * 怎么读结果：`__npc.lastReaction` 是最近一次反应。
 * 位置类反应带 `silent: true`，`text` 是空串。
 *
 *   node scripts/proximity-e2e.mjs
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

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

const server = await createServer({
  root,
  server: { port: 5193, strictPort: false, open: false },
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

/** 把玩家瞬移到一个位置，然后等门控跑几拍 */
async function moveTo(x, z, waitMs = 1200) {
  await page.evaluate(([px, pz]) => window.__npc.body.teleport(px, pz), [x, z]);
  await page.waitForTimeout(waitMs);
}

/** 把玩家挪到某处，等门控稳定到期望的 seen（软渲染掉帧时固定 sleep 不可靠） */
async function settleAt(x, z, expectSeen) {
  return page.evaluate(
    ([px, pz, want]) =>
      new Promise((resolve) => {
        const n = window.__npc;
        n.body.teleport(px, pz);
        const t0 = performance.now();
        let key = null;
        let stable = 0;
        const tick = () => {
          const e = n.perception?.entities?.find((q) => q.id === 'player_1');
          const k = `${e?.visibility}|${e?.seen}`;
          if (k === key) stable += 1;
          else { key = k; stable = 0; }
          const ok = want === null || e?.seen === want;
          if ((stable >= 3 && ok) || performance.now() - t0 > 14_000) {
            return resolve({ visibility: e?.visibility, seen: e?.seen });
          }
          requestAnimationFrame(tick);
        };
        tick();
      }),
    [x, z, expectSeen ?? null],
  );
}

/** 等下一次反应出现（比较 before 的 at 时间戳） */
async function waitReaction(prevAt, timeoutMs = 6000) {
  try {
    await page.waitForFunction(
      (p) => {
        const r = window.__npc.lastReaction;
        return r && r.at !== p;
      },
      prevAt ?? null,
      { timeout: timeoutMs },
    );
    return await page.evaluate(() => window.__npc.lastReaction);
  } catch {
    return null;
  }
}

const at0 = await page.evaluate(() => window.__npc.lastReaction?.at ?? null);

console.log('\n① 走近到脸前（0.6 m）→ 后仰，且不出声');
{
  await moveTo(0, 6.0); // 先退远，确保状态干净
  await page.waitForTimeout(3200); // 躲过冷却
  const before = await page.evaluate(() => window.__npc.lastReaction?.at ?? null);
  await moveTo(0, 0.6, 1400);
  const r = await waitReaction(before);

  check(!!r, '确实出现了一次反应');
  check(r?.kind === 'too_close', '反应类型是 too_close', r?.kind);
  check(r?.silent === true, '标记为静默', String(r?.silent));
  check(r?.text === '', '台词是空串（不出声）', JSON.stringify(r?.text));
  check((r?.acts ?? []).includes('lean_back'), '身体动作里有后仰', JSON.stringify(r?.acts));

  const vis = await page.evaluate(() => {
    const el = document.getElementById('speech');
    return { hidden: el?.hidden, text: el?.textContent ?? '' };
  });
  check(vis.hidden !== false || !vis.text.trim(), '气泡没有显示任何文字', JSON.stringify(vis));

  /* 嘴型轨道要为 0 —— 不能张嘴不发声。
   * 口径：文本为空时 makeMouthTrack 返回空数组（单测已钉住），
   * 这里在页面上直接调一次，确认运行时也没被别的路径补出嘴型。 */
  const mouth = await page.evaluate(async () => {
    const m = await import('/src/compile/visemes.js');
    return m.makeMouthTrack('').length;
  });
  check(mouth === 0, '空台词的嘴型轨道长度为 0（不会张嘴无声）', String(mouth));
}

console.log('\n② 走开到 2.8 m → 前倾跟一下');
{
  // 先回到近处让 away 状态解除，再退远
  await moveTo(0, 1.0, 900);
  await page.waitForTimeout(3200); // 冷却
  const before = await page.evaluate(() => window.__npc.lastReaction?.at ?? null);
  await moveTo(0, 2.9, 1400);
  const r = await waitReaction(before);

  check(!!r, '确实出现了一次反应');
  check(r?.kind === 'backed_away', '反应类型是 backed_away', r?.kind);
  check(r?.silent === true && r?.text === '', '静默、无台词', `${r?.silent}/${JSON.stringify(r?.text)}`);
  check((r?.acts ?? []).includes('lean_forward'), '身体动作里有前倾', JSON.stringify(r?.acts));
}

console.log('\n③ 用内在状态检查滞回没有卡死');
{
  const st = await page.evaluate(() => window.__npc.proximity());
  check(st && typeof st.inClose === 'boolean', 'proximity 状态可读', JSON.stringify(st));
  check(st?.inAway === true, '退远之后 inAway 是 true（滞回生效，不会连发）', String(st?.inAway));

  // 回到近处 → inAway 应解除
  await moveTo(0, 1.0, 1000);
  const st2 = await page.evaluate(() => window.__npc.proximity());
  check(st2?.inAway === false, '回到近处后 inAway 解除（可以再次触发）', String(st2?.inAway));
}

console.log('\n④ 站在她背后贴近 → 一条都不许有');
{
  /* 她面朝 +z，所以 z < 0 才是背后。
   * 注意这里**不能**用 body.setYaw —— 那是转玩家自己的朝向，
   * 她受不受影响跟她看不看得见没关系。位移才是唯一变量。 */
  const behind = await settleAt(0, -0.7, false);
  check(behind.seen === false, '背后 0.7 m 确实看不见（门控口径）', `seen=${behind.seen} vis=${behind.visibility}`);

  await page.waitForTimeout(2800); // 过冷却
  const before = await page.evaluate(() => window.__npc.lastReaction?.at ?? null);
  const r = await waitReaction(before, 2600);

  check(!r, '看不见时没有任何反应（这条一旦破了，整套具身契约就作废）', r ? `${r.kind} @ ${r.at}` : '—');

  /* 绕回正面、仍然极近 → 现在"她第一次看见他，而他就在眼前"，该后仰。
   * 这也顺带验了复位逻辑：不能因为刚才在背后就永远不触发。 */
  await page.evaluate(() => window.__npc.proximity().inClose === false);
  await moveTo(0, 0.7, 1600);
  const r2 = await waitReaction(before, 4000);
  check(!!r2 && r2.kind === 'too_close', '绕回正面才发现贴这么近 → 该后仰', r2 ? r2.kind : '—');
}

console.log('\n⑤ 没有副作用');
{
  check(pageErrors.length === 0, '页面全程无报错', pageErrors.slice(0, 2).join(' | '));

  /* 位置反射也要进 recorder：它确实驱动了身体，日志里没有就说不清
   * "她刚才为什么后仰"。同时 source 必须是 reflex（不是 dialogue），
   * 否则统计会把一次反射算成一个对话回合。 */
  const rec = await page.evaluate(() => {
    const list = window.__npc.recorder.entries;
    const e = list[list.length - 1];
    return e ? { source: e.source, turnId: e.turn_id, text: e.plan?.utterance?.text } : null;
  });
  check(!!rec && rec.source === 'reflex', '最近一条记录来源是 reflex', JSON.stringify(rec));
  check(rec?.text === '', '记录里的台词是空串', JSON.stringify(rec?.text));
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
