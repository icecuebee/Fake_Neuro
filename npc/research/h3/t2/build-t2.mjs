/**
 * S4 · T2 2AFC 出题
 *
 * 跑：node build-t2.mjs                 （默认 seed=20261202，被试 s00）
 *     node build-t2.mjs --seed 101 --subject s01
 *
 * 产出（都在本目录）：
 *   问卷-t2.html        发给被试，双击即可打开，不需要服务器
 *   素材-t2/q01-x-1.png 等   中立命名的三帧图
 *   答案-t2.json        评分密钥 + 溯源 —— ⚠ 不要发给被试
 *
 * 三层去标识：
 *   1. 文件名 q01-x/y：x/y 是**画面位置槽**，不是版本。看文件名猜不到 A/B。
 *   2. 侧别：目标版本在左还是在右，按 seed 平衡随机（左右各一半），不是固定。
 *   3. 题序：按 seed 打乱，不同被试（不同 seed）看到不同顺序。
 *
 * 页面上两版的台词、氛围、镜头完全一样，只有动作不同 —— 这是 2AFC 的全部要害。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAIRS = path.join(HERE, 'pairs.json');
const FRAMES = path.join(HERE, 'frames-t2');
const OUT_ASSETS = path.join(HERE, '素材-t2');
const QUIZ = path.join(HERE, '问卷-t2.html');
const KEY = path.join(HERE, '答案-t2.json');

function argOf(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const SEED = Number(argOf('seed', 20261202)) || 20261202;
const SUBJECT = String(argOf('subject', 's00'));

/** 可复现伪随机 */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function gitHash() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: HERE, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'unknown';
  }
}

/**
 * 平衡分配上下：目标版本一半在上、一半在下。
 * 纯随机在 6 题时经常出现 5:1，位置偏差就压不住了。
 *
 * 用「上下」而不是「左右」：四帧一组横排，左右并排时每帧只有 120px，
 * 14° 偏头在缩略图里根本看不见 —— 那测的就是视力，不是动作。
 * 上下两行能让每帧到 280px。
 */
function balancedSides(n, rng) {
  const half = Math.floor(n / 2);
  const sides = [...Array(half).fill('T'), ...Array(n - half).fill('B')];
  return shuffle(sides, rng);
}

async function main() {
  const lib = JSON.parse(await fs.readFile(PAIRS, 'utf8'));
  const groups = lib.组 ?? [];
  if (!groups.length) throw new Error('pairs.json 里没有「组」');

  const manifest = JSON.parse(await fs.readFile(path.join(FRAMES, 'manifest.json'), 'utf8'));
  const frameOf = new Map();
  for (const f of manifest.帧 ?? []) frameOf.set(`${f.pair}/${f.version}`, f.files);

  const rng = makeRng(SEED);

  // 1) 题序打乱；侧别按「计分题」平衡（抽检单独随机）
  const order = shuffle(groups, rng);
  const scored = order.filter((g) => !g.抽检);
  const sides = balancedSides(scored.length, rng);
  const targetSideOf = new Map();
  let si = 0;
  for (const g of scored) targetSideOf.set(g.id, sides[si++]);
  for (const g of order) {
    if (g.抽检) targetSideOf.set(g.id, rng() < 0.5 ? 'T' : 'B');
  }

  await fs.mkdir(OUT_ASSETS, { recursive: true });

  // 2) 复制图片成中立名：qNN-x-k.png（x = 上槽，y = 下槽）
  const items = [];
  for (let i = 0; i < order.length; i++) {
    const g = order[i];
    const code = `q${String(i + 1).padStart(2, '0')}`;
    const targetSide = targetSideOf.get(g.id);
    const slot = { x: targetSide === 'T' ? g.目标版本 : otherVer(g.目标版本), y: targetSide === 'T' ? otherVer(g.目标版本) : g.目标版本 };

    for (const s of ['x', 'y']) {
      const ver = slot[s];
      const files = frameOf.get(`${g.id}/${ver}`);
      if (!files || !files.length) throw new Error(`缺帧：${g.id}/${ver}，先跑 npm run t2:render`);
      for (let k = 0; k < files.length; k++) {
        const src = path.join(FRAMES, files[k]);
        await fs.access(src); // 缺图直接报错，别生成一张打不开的问卷
        await fs.copyFile(src, path.join(OUT_ASSETS, `${code}-${s}-${k + 1}.png`));
      }
    }

    items.push({
      code,
      group: g,
      targetSide,
      slot,
      frameCount: (frameOf.get(`${g.id}/${g.目标版本}`) ?? []).length,
    });
  }

  // 3) 密钥
  const key = {
    协议: 'S4-T2-2AFC',
    版本: lib.版本 ?? 1,
    seed: SEED,
    被试: SUBJECT,
    生成时间: new Date().toISOString(),
    git: gitHash(),
    说明: 'S4 评分密钥。⚠ 不要发给被试。目标侧 = 被问句指向的那一版所在的一侧。',
    帧溯源: {
      渲染时间: manifest.生成时间,
      渲染git: manifest.git,
      景别: manifest.景别,
      相位ms: manifest.相位,
    },
    题目: items.map((it) => ({
      题号: it.code,
      组id: it.group.id,
      抽检: !!it.group.抽检,
      台词: it.group.台词,
      问句: it.group.问句,
      态度对: it.group.态度对,
      目标版本: it.group.目标版本,
      目标侧: it.targetSide === 'T' ? '上' : '下',
      槽位版本: it.slot,
      源计划: {
        A: it.group.版本?.A?.timeline ?? [],
        B: it.group.版本?.B?.timeline ?? [],
      },
    })),
  };
  await fs.writeFile(KEY, JSON.stringify(key, null, 2));

  // 4) 页面
  const blocks = items.map((it, idx) => {
    const imgs = (s) =>
      Array.from({ length: it.frameCount }, (_, k) =>
        `<img src="素材-t2/${it.code}-${s}-${k + 1}.png" alt="">`,
      ).join('');

    return `
  <section class="q" data-code="${it.code}">
    <div class="qhead"><span class="num">${idx + 1}</span>
      <p class="line">这句话是：「<b>${esc(it.group.台词)}</b>」</p>
    </div>
    <p class="ask">${esc(it.group.问句)}<span class="hint">（两版的台词、表情、镜头完全一样，只有动作不同）</span></p>
    <div class="pane"><div class="plabel">上面这版</div><div class="strip">${imgs('x')}</div></div>
    <div class="pane"><div class="plabel">下面这版</div><div class="strip">${imgs('y')}</div></div>
    <div class="choose">
      <label class="opt"><input type="radio" name="${it.code}" value="T"> 上面那版</label>
      <label class="opt"><input type="radio" name="${it.code}" value="B"> 下面那版</label>
      <label class="conf">把握
        <select name="${it.code}-conf">
          <option value="">—</option>
          <option value="1">1 猜的</option>
          <option value="2">2</option>
          <option value="3">3 一般</option>
          <option value="4">4</option>
          <option value="5">5 很确定</option>
        </select>
      </label>
    </div>
    <textarea name="${it.code}-why" rows="2" placeholder="必填一句：你凭什么选这版？比如「她低头了」「手没动」「上面那版在往后躲」"></textarea>
  </section>`;
  }).join('\n');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>S4 · 动作判别（2AFC）</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 18px 80px; font: 15px/1.6 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;
         background: #f6f5f2; color: #23211e; }
  .wrap { max-width: 1180px; margin: 0 auto; }
  h1 { font-size: 21px; margin: 0 0 6px; }
  .lead { color: #5c574f; margin: 0 0 4px; }
  .rule { background:#fff; border:1px solid #e3ded4; border-left:3px solid #b08d57; border-radius:6px;
          padding:12px 16px; margin:18px 0 26px; font-size:14px; color:#46413a; }
  .rule b { color:#23211e; }
  .meta { display:flex; gap:14px; align-items:center; flex-wrap:wrap; margin:0 0 22px; }
  .meta input { padding:7px 10px; border:1px solid #cfc8ba; border-radius:6px; font:inherit; width:190px; }
  .q { background:#fff; border:1px solid #e3ded4; border-radius:10px; padding:18px 20px 16px; margin:0 0 18px;
       box-shadow:0 1px 2px rgba(0,0,0,.03); }
  .qhead { display:flex; gap:10px; align-items:baseline; }
  .num { flex:none; width:24px; height:24px; border-radius:50%; background:#23211e; color:#fff;
         font-size:12px; display:grid; place-items:center; }
  .line { margin:0; font-size:16px; }
  .ask { margin:8px 0 0 34px; font-weight:600; }
  .hint { font-weight:400; color:#8a8377; font-size:13px; }
  .pane { margin:10px 0 10px 34px; }
  .plabel { font-size:13px; color:#6b655b; margin:0 0 5px 2px; }
  .strip { display:flex; gap:6px; background:#faf9f6; border:1px solid #ece7dc; border-radius:8px; padding:6px; }
  .strip img { width:0; flex:1 1 0; min-width:0; height:auto; border-radius:5px; display:block; }
  .choose { display:flex; gap:20px; align-items:center; flex-wrap:wrap; margin-left:34px; }
  .opt { display:inline-flex; gap:6px; align-items:center; cursor:pointer; padding:5px 10px;
         border:1px solid #d8d2c6; border-radius:999px; background:#fbfaf7; }
  .opt:has(input:checked) { border-color:#b08d57; background:#f6efe2; }
  .conf { font-size:13px; color:#6b655b; }
  .conf select { margin-left:5px; padding:5px 8px; border:1px solid #cfc8ba; border-radius:6px; font:inherit; }
  textarea { width:calc(100% - 34px); margin:10px 0 0 34px; padding:8px 10px; border:1px solid #d8d2c6;
             border-radius:6px; font:inherit; resize:vertical; background:#fbfaf7; }
  .foot { position:fixed; left:0; right:0; bottom:0; background:rgba(255,255,255,.94);
          border-top:1px solid #e3ded4; padding:12px 18px; display:flex; gap:16px; align-items:center;
          justify-content:center; backdrop-filter:blur(6px); }
  button { padding:11px 26px; border:0; border-radius:8px; background:#23211e; color:#fff; font:inherit; cursor:pointer; }
  button:disabled { opacity:.45; cursor:default; }
  #status { font-size:13px; color:#6b655b; }
  @media (max-width:720px) { .pane{margin-left:0;} .choose{margin-left:0;} textarea{width:100%;margin-left:0;} }
</style>
</head>
<body>
<div class="wrap">
  <h1>动作判别小实验（${items.length} 题，约 3–5 分钟）</h1>
  <p class="lead">每一题给你同一句话的两个版本，<b>只有动作不同</b>。请选更符合问题描述的那一版。</p>

  <div class="rule">
    <b>怎么做：</b>先读那句台词，再读问题，然后看上下两组图（每组四张，是同一个动作的四个瞬间）。
    每题<b>必须二选一</b>，凭第一感觉就好，不用纠结。不确定也请选一个，并在下面写一句你依据什么。
  </div>

  <div class="meta">
    <label>你的名字或昵称：<input id="subject" value="${esc(SUBJECT)}"></label>
    <span id="status"></span>
  </div>

${blocks}

</div>
<div class="foot">
  <button id="go" type="button">提交并导出结果</button>
  <span id="msg"></span>
</div>

<script>
(function () {
  var codes = ${JSON.stringify(items.map((i) => i.code))};
  var btn = document.getElementById('go');
  var msg = document.getElementById('msg');
  var status = document.getElementById('status');
  var started = Date.now();
  var t0 = performance.now();
  var perQ = {};
  var warnedWhy = false;

  document.querySelectorAll('.q').forEach(function (q) {
    var code = q.dataset.code;
    q.addEventListener('change', function () {
      if (!perQ[code]) perQ[code] = {};
      perQ[code].t = Date.now();
    });
    q.addEventListener('click', function () {
      if (!perQ[code]) perQ[code] = { t: Date.now() };
      q.scrollIntoView && 0;
    });
    if (!perQ[code]) perQ[code] = { t: Date.now() };
  });

  function collect() {
    var answers = [];
    var missing = [];
    var missingReason = [];
    codes.forEach(function (code) {
      var picked = document.querySelector('input[name="' + code + '"]:checked');
      var conf = document.querySelector('select[name="' + code + '-conf"]');
      var why = document.querySelector('textarea[name="' + code + '-why"]');
      if (!picked) { missing.push(code); return; }
      var reason = why ? why.value.trim().slice(0, 200) : '';
      if (!reason) missingReason.push(code);
      answers.push({
        code: code,
        side: picked.value,
        conf: conf && conf.value ? Number(conf.value) : null,
        reason: reason
      });
    });
    return { answers: answers, missing: missing, missingReason: missingReason };
  }

  btn.addEventListener('click', function () {
    var got = collect();
    if (got.missing.length) {
      msg.textContent = '还有 ' + got.missing.length + ' 题没选（' + got.missing.join('、') + '）。每题都要选一个。';
      return;
    }
    // 理由：第一次拦下来让他补；他不肯补就再点一次放行 —— 拦住的价值在提高填写率，不在扣人
    if (got.missingReason.length && !warnedWhy) {
      warnedWhy = true;
      msg.textContent = '还有 ' + got.missingReason.length + ' 题没写理由（' + got.missingReason.join('、') +
        '）。理由比答案有用——随便一句「她低头了」就行。补齐后再点一次；实在不想写就再点一次提交。';
      var first = document.querySelector('textarea[name="' + got.missingReason[0] + '-why"]');
      if (first) { first.scrollIntoView({ block: 'center' }); first.focus(); }
      return;
    }
    var name = (document.getElementById('subject').value || '匿名').trim();
    var payload = {
      protocol: 'S4-T2-2AFC',
      subject: name,
      seed: ${SEED},
      startedAt: new Date(started).toISOString(),
      elapsedSec: Math.round((Date.now() - started) / 1000),
      answers: got.answers
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 's4-t2-' + name.replace(/[^0-9A-Za-z\\u4e00-\\u9fa5_-]/g, '_') + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    btn.disabled = true;
    msg.textContent = '已导出 ' + got.answers.length + ' 题，用时 ' + payload.elapsedSec + ' 秒。把 json 发回给我就行，谢谢！';
  });

  var timer = setInterval(function () {
    var done = collect().answers.length;
    status.textContent = '已完成 ' + done + ' / ' + codes.length + ' · ' +
      Math.floor((Date.now() - started) / 1000) + ' 秒';
    if (done === codes.length) clearInterval(timer);
  }, 1000);
})();
</script>
</body>
</html>`;

  await fs.writeFile(QUIZ, html, 'utf8');

  console.log(`seed ${SEED} · 被试 ${SUBJECT}`);
  console.log(`题数 ${items.length}（计分 ${scored.length} + 抽检 ${items.length - scored.length}）`);
  for (const it of items) {
    const tgt = it.targetSide === 'T' ? '上' : '下';
    console.log(`  ${it.code}  ${it.group.id.padEnd(6)}  目标在${tgt}  ${it.group.抽检 ? '（抽检）' : ''}`);
  }
  console.log(`\n页面 ${QUIZ}`);
  console.log(`密钥 ${KEY}   ⚠ 不要发给被试`);
}

function otherVer(v) {
  return v === 'A' ? 'B' : 'A';
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
