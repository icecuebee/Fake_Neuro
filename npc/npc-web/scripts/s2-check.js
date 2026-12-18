/**
 * S2 端到端验收：她认不认得取决于她看不看得见
 *
 * 这个脚本验的是**整条链**：
 *   按数字键 → 玩家合成骨骼 → 管线缓冲 → 门控说看不看得见 → 识别器
 * 纯模块测试（`pipeline:check`）只能证明管线的分支对；
 * 页面里还可能是"动作根本没喂进去"或"门控读的是上一帧位置"。
 *
 * 三条必须同时成立：
 *   正面做 wave → wave（识别器给）
 *   背后做 wave → sem=null、by=gate、reason=out_of_fov（门控拦下，识别器没被调用）
 *   正面站着不动 → none（真实观测，不是"没看见"）
 *
 *   npm run s2:check
 */

import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 5199, strictPort: false }, logLevel: 'warn' });
await server.listen();

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1300, height: 820 } });

const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.perception, null, { timeout: 120000 });
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1000);

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

console.log('\n═══ S2：她认不认得，取决于她看不看得见 ═══\n');

/**
 * 站到某处、做一个动作、等识别结果。
 *
 * 为什么在页面里轮询而不是外面 sleep：软渲染 8 fps，
 * 从外面按固定时长取一次，很可能落在"动作还在播、特征还没攒够"的瞬间。
 */
async function actAt(x, z, token, { timeout = 12000 } = {}) {
  return page.evaluate(
    ([px, pz, tok, budget]) =>
      new Promise((resolve) => {
        const n = window.__npc;
        n.body.teleport(px, pz);

        // 先等门控把新位置吸收进去（软渲染一帧就可能 120ms）
        setTimeout(() => {
          const before = n.recognition;
          const started = n.playGesture(tok);
          if (!started) return resolve({ error: `词表里没有 ${tok}` });

          const t0 = performance.now();
          let last = before;
          const tick = () => {
            const r = n.recognition;
            if (r) last = r;
            // 认出目标动作就算成功，不用等整段播完
            if (r && r.sem === tok) return resolve({ ...r, elapsed: performance.now() - t0 });
            // 门控拒绝的结论不依赖动作播到哪一帧，可以直接返回
            if (r && r.by === 'gate' && r.sem === null) return resolve({ ...r, elapsed: performance.now() - t0 });
            if (performance.now() - t0 > budget) return resolve({ ...(last ?? {}), timeout: true });
            requestAnimationFrame(tick);
          };
          tick();
        }, 800);
      }),
    [x, z, token, timeout],
  );
}

/* ── 1. 正面做 wave ── */
console.log('【1】站在她正前方（1.6 m）做 wave');
const front = await actAt(0, 1.6, 'wave');
console.log(
  `  结果：${front.timeout ? '[超时] ' : ''}sem=${front.sem} by=${front.by} conf=${front.conf?.toFixed?.(2)} ` +
    `vis=${front.gate?.visibility} 用了 ${front.frames ?? 0} 帧 · ${Math.round(front.elapsed ?? 0)}ms`,
);
check(front.sem === 'wave', `正面 wave 应认出，实际 ${front.sem}（reason=${front.reason}）`);
check(front.by === 'recognizer', `正面应由识别器给出，实际 by=${front.by}`);
check(front.gate?.visibility === 'clear', `正面应 clear，实际 ${front.gate?.visibility}`);
check((front.conf ?? 0) > 0.7, `置信度应 >0.7，实际 ${front.conf}`);

/* ── 2. 背后做同一个 wave ── */
console.log('\n【2】绕到她正后方，做**同一个** wave');
const back = await actAt(0, -1.6, 'wave');
console.log(
  `  结果：sem=${back.sem} by=${back.by} reason=${back.reason} ` +
    `vis=${back.gate?.visibility} 用了 ${back.frames ?? 0} 帧`,
);
check(back.sem === null, `背后 wave 应返回 null（不是 no-match），实际 ${back.sem}`);
check(back.by === 'gate', `背后应由**门控**拒绝，实际 by=${back.by} —— 若为 recognizer 说明识别器还在被调用`);
check(back.reason === 'out_of_fov', `理由码应是 out_of_fov，实际 ${back.reason}`);
check(back.frames === 0, `被门控拒绝时不该消耗观测帧，实际 ${back.frames}`);

/* ── 3. 被挡住的侧面 ── */
console.log('\n【3】站在墙后（部分遮挡）：看得见一部分就该认得出');
await page.evaluate(() => {
  const t = document.getElementById('wall-toggle');
  if (t && !t.checked) t.click();
});
await page.waitForTimeout(600);
// 先把真实隔板放在两人中间完全遮住，再平移到只露出一侧手臂的位置。
async function panelAt(x) {
  await page.evaluate(px => {
    const panel = window.__npc.partition.mesh;
    panel.position.set(px,0.9,0.8);
    panel.rotation.y = 0;
    panel.updateMatrixWorld(true);
  }, x);
}
await panelAt(0);
const covered = await actAt(0,1.6,'wave');
check(covered.gate?.visibility==='occluded' && covered.sem===null, '全遮挡必须拒绝识别');
// 门控拒绝会立刻返回，必须等上一段挥手及淡出结束才移动隔板。
await page.waitForFunction(() => !window.__npc.playerGesture.playing && !window.__npc.playerAvatar.state.ghost);
await panelAt(-0.97);
const blocked = await actAt(0, 1.6, 'wave');
console.log(
  `  结果：sem=${blocked.sem} by=${blocked.by} vis=${blocked.gate?.visibility} ` +
    `丢掉的骨=${JSON.stringify(blocked.hiddenBones)}`,
);
// 保留能看到的手臂，丢弃头和胸部。
check(
  blocked.gate?.visibility === 'partial',
  `墙后应是 partial（部分遮挡），实际 ${blocked.gate?.visibility}`,
);
check(
  blocked.sem === 'wave',
  `部分遮挡时仍应认得出（手臂看得见），实际 ${blocked.sem}（reason=${blocked.reason}）`,
);
check(
  blocked.hiddenBones?.includes('head') && blocked.hiddenBones.includes('chest') && !blocked.hiddenBones.includes('rightHand'),
  `应报告哪些骨因为被挡而丢掉，实际 ${JSON.stringify(blocked.hiddenBones)}`,
);
await page.evaluate(() => {
  const t = document.getElementById('wall-toggle');
  if (t && t.checked) t.click();
});
await page.waitForTimeout(400);

/* ── 4. 站着不动 ── */
console.log('\n【4】回到正面，什么都不做');
await page.evaluate(() => window.__npc.body.teleport(0, 1.6));
await page.waitForTimeout(1600);
const still = await page.evaluate(() => window.__npc.recognition);
console.log(`  结果：sem=${still.sem} by=${still.by} reason=${still.reason}`);
check(still.sem === 'none', `看得见但没动 → 'none'，实际 ${still.sem}`);
check(still.sem !== null, `'none' 不能和 null 混：前者是"看了没动"，后者是"没看见"`);

/* ── 4.5 识别结果的时效 ── */
// 这一步验的是"你按完键再抬头看面板"这个**真实顺序**。
// 之前 recognition 是每帧覆写的瞬态量，动作播完 0.35 s 就回到 none，
// 于是面板上永远写「看了，你站着没动」—— 她其实认出来了，只是那句结论活得比眨眼还短。
console.log('\n【4.5】动作结束之后，她还记不记得刚认出过什么');
const hit = await page.evaluate(() => window.__npc.lastHit);
console.log(
  `  上次认出：${hit ? `${hit.sem} · ${Math.round((hit.conf ?? 0) * 100)}% · ${hit.ageSec.toFixed(1)}s 前` : '—'}`,
);
check(hit != null, '动作结束后 lastHit 应为空之外的值 —— 否则面板只剩「你站着没动」');
check(hit?.sem === 'wave', `上次认出的应是 wave（第 3 步那个），实际 ${hit?.sem}`);
check((hit?.ageSec ?? 99) < 5, `时间戳应还在保鲜期内，实际 ${hit?.ageSec?.toFixed?.(1)}s 前`);

/* ── 5. 面板 ── */
console.log('\n【5】面板显示');
await page.keyboard.press('F2');
await page.waitForTimeout(900);
const rows = await page.evaluate(() => {
  const dl = document.getElementById('perception-stats');
  const out = {};
  const kids = [...dl.children];
  for (let i = 0; i < kids.length; i += 2) out[kids[i].textContent] = kids[i + 1]?.textContent;
  return out;
});
console.log(`  玩家动作：${rows['玩家动作'] ?? '（无）'}`);
console.log(`  识别：${rows['识别'] ?? '（无）'}`);
check('玩家动作' in rows, '面板应有「玩家动作」一行');
check('识别' in rows, '面板应有「识别」一行');

await page.screenshot({ path: path.resolve('shots/s2-1-panel.png') });

console.log(errors.length ? `\n页面报错 ${errors.length} 条：\n  ${errors.slice(0, 3).join('\n  ')}` : '\n页面无报错');
check(errors.length === 0, `页面有 ${errors.length} 条报错`);

console.log(`\n${'─'.repeat(56)}`);
if (failures.length) {
  console.log(`✗ ${failures.length} 项不通过：\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log('✓ S2 通过：正面认出 / 背后不认 / 部分遮挡仍认 / 没动是 none');
}

await browser.close();
await server.close();
