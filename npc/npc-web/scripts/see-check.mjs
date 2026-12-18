/**
 * 可辨性代理（perceptibility proxy）—— 不用人也能判断「这个动作看不看得见」
 *
 * 跑：npm run calib:see
 *
 * 对 21 个 token × 3 档幅度 × 4 个时刻，相对**中性姿势**量三个量：
 *
 *   1. px   骨骼投影到屏幕的最大位移（CSS 像素）——「手/头移动了多少像素」
 *   2. area 相对中性帧的像素变化占比（%）——「画面上有多大一块变了」
 *   3. IoU  剪影交并比（与中性帧比，越小变化越大）——「轮廓变了多少」
 *
 * 为什么要有它：
 *   S4 的刺激渲染踩过四个坑，其中三个是"动作根本看不出来"，而
 *   `check`（几何断言）和肉眼比对都发现不了 —— 几何上 8° 确实发生了，
 *   但在 900×620 的画幅里只有 3 个像素。
 *   这个脚本把"看不看得见"变成可算的数，改完 gestures.js 跑一次就知道。
 *
 * 三个刻意的设计：
 *   · **同一台相机、同一景别**（upper / 900×620），否则像素数不可比；
 *   · **关 idle / 头颈跟踪 / 玩家**，差值只来自 gesture，不来自眨眼；
 *   · **按每个 token 自己的时长取相位**（20/45/70/90%），短动作和长动作
 *     都采在动作进行中，而不是拿固定毫秒把 nod 采在结束后。
 */

import { graphicsArgs } from './graphics-args.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { GESTURES } from '../src/compile/gestures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(HERE, '../../research/amp-check');
const PORT = 5193;

/** 景别可覆盖：wide 用来做敏感性对照（同一个人被拍小 2.4 倍，动作应该掉档） */
function argOf(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const VIEW = argOf('view', 'upper');
const TAG = VIEW === 'upper' ? '' : '-' + VIEW;
const SHOT_DIR = path.join(OUT_DIR, 'see' + TAG);

/** 采样的相位（动作时长的比例） */
const PHASES = [0.2, 0.45, 0.7, 0.9];
const AMPS = [['small', 0.7], ['medium', 1.0], ['large', 1.45]];

/** 01 文档定义的 9 个「语义型」动作：它们必须在默认幅度下清晰可辨 */
const SEMANTIC = new Set([
  'nod', 'shake', 'shrug', 'palm_up', 'point_forward',
  'wave', 'wave_left', 'raise_hand', 'thumbs_up',
]);

/**
 * 判定阈值（CSS px / 变化面积百分比 / 局部反差 0–255）。
 *
 * 不拍脑袋定：启动时先量一次**噪声底**（同一静止姿势连拍两张的差），
 * 阈值必须明显高于它，否则"静止也算动了"。实测噪声底 peak ≈ 0–3，
 * 所以 40 / 18 留了一个数量级的余量。
 * 反过来说：低于 18 就等于"和噪声一个量级"，那就是看不见。
 */
const GREEN_PX = 16;
const GREEN_AREA = 1.0;
const GREEN_PEAK = 40;
const YELLOW_PX = 6;
const YELLOW_AREA = 0.35;
const YELLOW_PEAK = 18;

/* ─────────── PNG 解码（只处理 Chromium 截图的 8 位非隔行） ─────────── */

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('不支持隔行 PNG');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8) throw new Error(`只支持 8 位，收到 ${bitDepth}`);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持 colorType ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  const cur = Buffer.alloc(stride);

  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      const x = line[i];
      let v;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) v = x + paeth(a, b, c);
      else throw new Error(`未知 filter ${f}`);
      cur[i] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      if (channels === 1) {
        out[d] = out[d + 1] = out[d + 2] = cur[s];
        out[d + 3] = 255;
      } else if (channels === 2) {
        out[d] = out[d + 1] = out[d + 2] = cur[s];
        out[d + 3] = cur[s + 1];
      } else if (channels === 3) {
        out[d] = cur[s];
        out[d + 1] = cur[s + 1];
        out[d + 2] = cur[s + 2];
        out[d + 3] = 255;
      } else {
        out[d] = cur[s];
        out[d + 1] = cur[s + 1];
        out[d + 2] = cur[s + 2];
        out[d + 3] = cur[s + 3];
      }
    }
    cur.copy(prev);
  }
  return { width, height, data: out };
}

/* ─────────── 像素比较（2× 降采样：面积占比与 IoU 不受影响，快 4 倍） ─────────── */

const STEP = 2;

/** 相对某张参考图，变了多少（按 STEP 采样） */
function diffStat(a, b, step = STEP) {
  const w = a.width;
  const h = a.height;
  const BW = 16; // 局部反差块大小
  const bw = Math.ceil(w / BW);
  const bh = Math.ceil(h / BW);
  const acc = new Float32Array(bw * bh);
  const cnt = new Uint32Array(bw * bh);
  let changed = 0;
  let n = 0;
  let sum = 0;
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const d = (y * w + x) * 4;
      const dr = Math.abs(a.data[d] - b.data[d]);
      const dg = Math.abs(a.data[d + 1] - b.data[d + 1]);
      const db = Math.abs(a.data[d + 2] - b.data[d + 2]);
      const m = Math.max(dr, dg, db);
      if (m > 24) changed++;
      sum += dr + dg + db;
      n++;
      const bi = ((y / BW) | 0) * bw + ((x / BW) | 0);
      acc[bi] += m;
      cnt[bi]++;
    }
  }
  // 局部反差峰值：大范围微变（呼吸）压不过局部强变（点头时脸部的移动）
  let peak = 0;
  for (let i = 0; i < acc.length; i++) {
    if (!cnt[i]) continue;
    const v = acc[i] / cnt[i];
    if (v > peak) peak = v;
  }
  return { changedRatio: changed / n, meanDiff: sum / (n * 3 * 255), peak };
}

/** 相对背景的剪影，输出降采样网格 */
function silhouette(img, bg, thr = 36, step = STEP) {
  const w = img.width;
  const h = img.height;
  const gw = Math.ceil(w / step);
  const gh = Math.ceil(h / step);
  const m = new Uint8Array(gw * gh);
  for (let y = 0, gy = 0; y < h; y += step, gy++) {
    for (let x = 0, gx = 0; x < w; x += step, gx++) {
      const d = (y * w + x) * 4;
      const v =
        Math.abs(img.data[d] - bg.data[d]) +
        Math.abs(img.data[d + 1] - bg.data[d + 1]) +
        Math.abs(img.data[d + 2] - bg.data[d + 2]);
      m[gy * gw + gx] = v > thr ? 1 : 0;
    }
  }
  return m;
}

function iou(a, b) {
  let inter = 0;
  let uni = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] || b[i]) uni++;
    if (a[i] && b[i]) inter++;
  }
  return uni ? inter / uni : 1;
}

/* ─────────── 页面内：骨骼投影到屏幕像素 ─────────── */

/**
 * 屏幕坐标：每根骨返回**原点**和**末端**两个点。
 *
 * 只取原点会漏掉纯旋转：点头/偏头是绕颈关节转，头骨原点的世界坐标几乎不动，
 * 量出来就是 0px —— 第一版就是这么把 nod 判成"看不见"的。
 * VRM 的 normalized bone 沿 +Y 指向骨长方向，所以在局部 (0,0.12,0) 取一点，
 * 旋转就会把它甩出去，像素位移才有意义。
 */
const BONE_PX = `(() => {
  const { rig, stage } = window.__npc;
  const cam = stage.camera;
  const cv = document.querySelector('canvas#view');
  const w = cv.clientWidth, h = cv.clientHeight;
  const out = {};
  const proj = (v) => {
    v.project(cam);
    return [(v.x * 0.5 + 0.5) * w, (-v.y * 0.5 + 0.5) * h];
  };
  for (const [name, e] of Object.entries(rig.frame.bones)) {
    const n = e.node;
    if (!n) continue;
    const o = n.position.clone();
    n.getWorldPosition(o);
    const t = n.position.clone().set(0, 0.12, 0);
    n.localToWorld(t);
    out[name] = [...proj(o), ...proj(t)];
  }
  return out;
})()`;

function boneDelta(a, b) {
  let best = { bone: null, px: 0 };
  for (const k of Object.keys(a)) {
    if (!b[k]) continue;
    const dOrigin = Math.hypot(a[k][0] - b[k][0], a[k][1] - b[k][1]);
    const dTip = Math.hypot(a[k][2] - b[k][2], a[k][3] - b[k][3]);
    const d = Math.max(dOrigin, dTip);
    if (d > best.px) best = { bone: k, px: d };
  }
  return best;
}

/* ─────────── 主流程 ─────────── */

function planOf(token, amp) {
  const g = GESTURES[token];
  return {
    turn_id: 0,
    intent: `calib · ${token} · ${amp}`,
    self_check: { want_to_convey: ['校准'] },
    utterance: { text: '……', prosody: { rate: 1, pitch_shift: 0, volume: 0.95 } },
    timeline: [{ t0: 0, dur: g.dur ?? 1, ch: g.ch, sem: token, amp }],
    // 视线与表情固定：差值只能来自 gesture
    gaze: [{ t0: 0, dur: 2, target: 'player' }],
    expression: [{ t0: 0, dur: 2, emotion: 'neutral', intensity: 0 }],
  };
}

/**
 * 三个量任一过线就算「看得见」，但 peak 必须**伴随最小面积**：
 *   px   肢体 / 躯干的屏幕位移（挥手约 250px）
 *   area 轮廓变化面积（偏头、转身）
 *   peak 局部反差（点头沿深度轴转，正面几乎不产生位移，但脸部变化很陡）
 *
 * 为什么 peak 要配 area：边缘像素的变化总是接近满对比，一个人被拍小 2.4 倍
 * 之后 peak 依然 60+，但那时它只占十几个像素 —— 单看 peak 会把"缩到看不清"
 * 也判成清晰。实测 wide 景别下 tilt 只有 5px / 0.19% 面积、peak 却 64。
 */
function verdictOf(px, area, peak) {
  if (px >= GREEN_PX || area >= GREEN_AREA || (peak >= GREEN_PEAK && area >= 0.30)) return 'green';
  if (px >= YELLOW_PX || area >= YELLOW_AREA || (peak >= YELLOW_PEAK && area >= 0.15)) return 'yellow';
  return 'red';
}

async function main() {
  const only = process.argv.includes('--only')
    ? process.argv[process.argv.indexOf('--only') + 1].split(',')
    : null;
  const tokens = Object.keys(GESTURES).filter((t) => !only || only.includes(t));

  await fs.mkdir(SHOT_DIR, { recursive: true });

  const server = await createServer({
    server: { port: PORT, strictPort: false, open: false },
    logLevel: 'warn',
  });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${PORT}/`;
  console.log(`dev server: ${url}  ·  ${tokens.length} 个 token`);

  const browser = await chromium.launch({
    args: [
      ...graphicsArgs,
      '--disable-lcd-text',
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 900, height: 620 },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__npc && window.__npc.rig, { timeout: 120_000 });

  await page.evaluate(() => {
    document.getElementById('tts-toggle')?.click();
    window.__npc.setIdle(false);
    window.__npc.setHeadTurn?.(false);
    window.__npc.rig.setHeadTurn(false);
    window.__npc.setAttentionGate(false);
    window.__npc.setHuman(false);
    // 量的是"动作 vs 中性姿势"的像素差。地面扇形虽然两帧都在，
    // 但它占掉大片地面、把剪影掩码撑大，area / IoU 会跟着失真。
    window.__npc.setFovFan(false);
  });
  await page.addStyleTag({
    content: '#dock, #debug, #boot, #app > aside { display: none !important; }',
  });
  await page.evaluate((v) => window.__npc.stage.focus(v), VIEW);
  // VRM 有弹簧骨（头发/裙摆）：reset 之后还要余振一两秒才真正静止。
  // 不等它，噪声底会高达 peak 20+，阈值就没法定了。
  await page.waitForTimeout(2500);

  const canvas = page.locator('canvas#view');
  const grab = async () => decodePng(await canvas.screenshot());

  // 背景（藏掉角色）：用来算剪影
  await page.evaluate(() => { window.__npc.vrm.scene.visible = false; });
  await page.waitForTimeout(250);
  const bg = await grab();
  await page.evaluate(() => { window.__npc.vrm.scene.visible = true; });

  // 中性基线
  await page.evaluate((v) => {
    window.__npc.rig.reset();
    window.__npc.vrm.springBoneManager?.reset();
    window.__npc.stage.focus(v);
  }, VIEW);
  await page.waitForTimeout(900);
  const base = await grab();
  const baseMask = silhouette(base, bg);
  const baseBones = await page.evaluate(BONE_PX);

  // 噪声底：同一姿势再拍一张。用来证明"阈值不是拍脑袋"，
  // 也用来兜住"渲染器自己就在抖"这种更糟的情况。
  await page.waitForTimeout(600);
  const noise = diffStat(await grab(), base);
  console.log(
    `噪声底（静止连拍两张）：peak ${noise.peak.toFixed(1)} · area ${(noise.changedRatio * 100).toFixed(3)}%` +
      `  → 阈值 peak ${YELLOW_PEAK}/${GREEN_PEAK}`,
  );

  const rows = [];
  for (const token of tokens) {
    const g = GESTURES[token];
    const dur = g.dur ?? 1;
    const cells = {};

    for (const [amp] of AMPS) {
      await page.evaluate(() => {
        window.__npc.rig.reset();
        window.__npc.rig.setHeadTurn(false);
        window.__npc.vrm.springBoneManager?.reset();
      });
      await page.waitForTimeout(380);
      await page.evaluate((p) => window.__npc.playPlan(p), planOf(token, amp));

      let maxPx = 0;
      let maxBone = null;
      let maxArea = 0;
      let maxPeak = 0;
      let minIou = 1;
      let worst = null;

      for (const ph of PHASES) {
        const t = Math.max(80, Math.round(dur * 1000 * ph));
        await page
          .waitForFunction((m) => window.__npc.player.elapsedMs >= m, t, { timeout: 8000 })
          .catch(() => {});
        const buf = await canvas.screenshot();
        const png = decodePng(buf);
        const bones = await page.evaluate(BONE_PX);
        const bd = boneDelta(baseBones, bones);
        const { changedRatio, peak } = diffStat(png, base);
        const i = iou(baseMask, silhouette(png, bg));

        if (bd.px > maxPx) { maxPx = bd.px; maxBone = bd.bone; }
        if (changedRatio > maxArea) maxArea = changedRatio;
        if (peak > maxPeak) maxPeak = peak;
        if (i < minIou) { minIou = i; worst = { phase: ph, buf }; }
      }

      cells[amp] = {
        px: maxPx,
        bone: maxBone,
        area: maxArea * 100,
        peak: maxPeak,
        iou: minIou,
        verdict: verdictOf(maxPx, maxArea * 100, maxPeak),
      };

      if (cells[amp].verdict !== 'green' && worst) {
        await fs.writeFile(path.join(SHOT_DIR, `${token}-${amp}.png`), worst.buf);
      }

      // 不等它自己播完：计划里 gaze/expression 的跨度比 timeline 长，
      // 等 !playing 会白等好几秒（第一版就是这么超时的）。显式 stop 更干净，
      // 也顺带清掉打断残留。
      await page.evaluate(() => {
        window.__npc.player.stop();
        window.__npc.rig.reset();
        window.__npc.vrm.springBoneManager?.reset();
      });
      await page.waitForTimeout(120);
    }

    rows.push({ token, ch: g.ch, dur, desc: g.desc, cells });
    const m = cells.medium;
    const mark = { green: '✓', yellow: '!', red: '✗' }[m.verdict];
    const f = (c) => `${c.px.toFixed(0).padStart(3)}px/${c.area.toFixed(2)}%`;
    console.log(
      `  ${mark} ${token.padEnd(15)} ${String(g.ch).padEnd(10)} ` +
        `s ${f(cells.small)}  m ${f(cells.medium)} pk${m.peak.toFixed(0).padStart(2)}  l ${f(cells.large)}  ` +
        `← ${m.bone ?? '—'}`,
    );
  }

  /* ── 判定 ── */
  const redAtMedium = rows.filter((r) => r.cells.medium.verdict === 'red');
  const yellowSemantic = rows.filter(
    (r) => SEMANTIC.has(r.token) && r.cells.medium.verdict !== 'green',
  );
  const redAtSmall = rows.filter((r) => r.cells.small.verdict === 'red');

  console.log('\n=== 判定（默认幅度 = medium）===');
  console.log(`  清晰可辨 ${rows.filter((r) => r.cells.medium.verdict === 'green').length}/${rows.length}`);
  if (redAtMedium.length) {
    console.log(`  ✗ 看不见（默认幅度）：${redAtMedium.map((r) => r.token).join('、')}`);
  }
  if (yellowSemantic.length) {
    console.log(`  ! 语义型但不够清晰：${yellowSemantic.map((r) => r.token).join('、')}`);
  }
  if (redAtSmall.length) {
    console.log(`  ! small 档看不见：${redAtSmall.map((r) => r.token).join('、')}`);
  }
  if (errors.length) console.log(`  页面报错：${errors.slice(0, 3).join(' | ')}`);

  /* ── 报告 ── */
  const md = [
    '# 动作可辨性（像素代理）',
    '',
    `> 生成于 ${new Date().toISOString()} · 景别 ${VIEW} · 900×620 · 相对中性姿势`,
    `> 噪声底（静止连拍两张）：peak ${noise.peak.toFixed(1)} · area ${(noise.changedRatio * 100).toFixed(3)}%`,
    '> 判定：✓ 清晰（≥16px 或 ≥1.0% 面积 或 peak≥40）／! 勉强（≥6px 或 ≥0.35% 或 peak≥18）／✗ 与噪声同量级',
    '',
    `| token | 通道 | 时长 | small | medium | large | 默认幅度 |`,
    `|---|---|---|---|---|---|---|`,
    ...rows.map((r) => {
      const c = (x) => {
        const mark = { green: '✓', yellow: '!', red: '✗' }[x.verdict];
        return `${mark} ${x.px.toFixed(0)}px / ${x.area.toFixed(2)}% / pk${x.peak.toFixed(0)}`;
      };
      return `| \`${r.token}\` | ${r.ch} | ${r.dur}s | ${c(r.cells.small)} | ${c(r.cells.medium)} | ${c(r.cells.large)} | ${c(r.cells.medium)} |`;
    }),
    '',
    '## 怎么读',
    '',
    '- **px** 是骨骼投影到屏幕后的最大位移（CSS 像素），`←` 后面是移动最多的那根骨。',
    '- **area** 是相对中性帧变化超过 24 灰阶的像素占比。',
    '- **pk** 是 16×16 块的最大平均差（局部反差）。三个里任一过线即判定为可见；`pk` 需伴随最小面积，否则缩小画面也会被算成清晰。',
    '- 判的是**单帧里能不能看出来**，不判语义对不对 —— 语义要靠 S4 的 2AFC。',
    '',
    '## 本次发现',
    '',
  ];
  if (redAtMedium.length) {
    md.push(`- ✗ 默认幅度下看不见：${redAtMedium.map((r) => '`' + r.token + '`').join('、')}`);
  }
  if (yellowSemantic.length) {
    md.push(`- ! 语义型动作在默认幅度下只是"勉强"：${yellowSemantic.map((r) => '`' + r.token + '`').join('、')}`);
  }
  if (redAtSmall.length) {
    md.push(`- ! \`small\` 档看不见：${redAtSmall.map((r) => '`' + r.token + '`').join('、')}（small 是 0.70，动作不该小到 6px 以下）`);
  }
  if (!redAtMedium.length && !yellowSemantic.length) {
    md.push('- 默认幅度下没有"看不见"的动作。');
  }
  md.push('', `原始数值见 \`可辨性.json\`；被标黄/红的帧存在 \`${path.basename(SHOT_DIR)}/\` 目录，可直接看。`, '');

  await fs.writeFile(path.join(OUT_DIR, '可辨性' + TAG + '.md'), md.join('\n'));
  await fs.writeFile(
    path.join(OUT_DIR, '可辨性' + TAG + '.json'),
    JSON.stringify(
      {
        生成时间: new Date().toISOString(),
        景别: VIEW,
        阈值: { greenPx: GREEN_PX, greenArea: GREEN_AREA, yellowPx: YELLOW_PX, yellowArea: YELLOW_AREA },
        rows,
      },
      null,
      2,
    ),
  );

  console.log(`\n报告 ${path.join(OUT_DIR, '可辨性' + TAG + '.md')}`);

  await browser.close();
  await server.close();

  if (redAtMedium.length) process.exit(2);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
