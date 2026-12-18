/**
 * 地面视野扇形验收：地上的扇形和她真的在看的那个方向是同一个东西
 *
 * 验四件事：
 *   ① 形状 = 门控的角度（±90 能看见、±30 能看清、半径 = maxDist），
 *      而且是**地贴**（厚度 ≈ 0），不是立起来的锥
 *   ② 朝向 = `rig.getHeadGaze()` 的朝向（每一帧都比，不只看一次）
 *   ③ 她转头看别处时，扇形跟着转；转回来看你时又转回来
 *   ④ 开关能关（做刺激材料时必须关），面板勾选框同步
 *
 * 为什么②要逐帧比而不是比参数：地上画的和门控判的如果来自两个函数，
 * 一定会有一天走偏 —— 那时"画面上罩着人、面板说看不见"，
 * 比没有扇形更难排查。这个断言就是钉住"同一份 forward"。
 *
 *   npm run fov:e2e
 */

import { settlePlayer } from './settle-player.mjs';
import { graphicsArgs } from './graphics-args.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOT = path.resolve(HERE, '../shots');

const server = await createServer({ server: { port: 5208, strictPort: false }, logLevel: 'warn' });
await server.listen();

const browser = await chromium.launch({
  args: [...graphicsArgs],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__npc?.fovFan, null, { timeout: 120000 });
await page.evaluate(() => document.getElementById('tts-toggle')?.click());
await page.waitForTimeout(1500);

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};
const wrap = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** 把玩家挪到某处，等门控吸收（软渲染 2–8fps，固定 sleep 不可靠） */
function settleAt(x, z, expectSeen) {
  return settlePlayer(page, x, z, expectSeen);
}

/** 读"门控用的朝向"与"扇形当前朝向"，两者应当同源 */
const readGaze = () =>
  page.evaluate(() => {
    const n = window.__npc;
    const g = n.rig.getHeadGaze();
    const deg = (Math.atan2(g.forward.x, g.forward.z) * 180) / Math.PI;
    return {
      gazeDeg: +deg.toFixed(2),
      fanDeg: +n.fovFan.spec.yawDeg.toFixed(2),
      headYaw: +n.rig.headYaw.toFixed(2),
      visible: n.fovFan.visible,
      groupVisible: n.fovFan.group.visible,
    };
  });

console.log('\n【1】形状：画的角度是不是门控判的那个角度');

// 几何读在朝向 ≈ 0 时做：扇形一转，世界 AABB 的 x/z 会互换
await page.evaluate(() => window.__npc.setFovFan(true));
await settleAt(0, 1.6, true);
await page.waitForFunction(() => Math.abs(window.__npc.fovFan.spec.yawDeg) < 1, null, { timeout: 10000 });
const spec = await page.evaluate(() => window.__npc.fovFan.spec);
const R = spec.maxDist;
console.log(
  `  半角 ${spec.halfH}° / 精看 ${spec.fovealHalfH}° / 半径 ${R}m · ` +
    `包围盒 ${spec.bbox.x}×${spec.bbox.z}m · 厚 ${spec.bbox.y}m · ${spec.drawCalls} 个网格`,
);

check(spec.halfH === 90, `检测半角应为 90°（gate.fovHalfH），实际 ${spec.halfH}`);
check(spec.fovealHalfH === 30, `精看半角应为 30°（gate.fovealHalfH），实际 ${spec.fovealHalfH}`);
// ±90° 的扇面：横向铺满 2R，纵向只到 R
check(Math.abs(spec.bbox.x - 2 * R) < 0.35, `横向应为 ${2 * R}m（±90°），实际 ${spec.bbox.x}`);
check(Math.abs(spec.bbox.z - R) < 0.35, `纵向应为 ${R}m（半径），实际 ${spec.bbox.z}`);
check(spec.bbox.y < 0.02, `必须是地贴（厚度≈0），实际 ${spec.bbox.y}m`);
check(spec.drawCalls > 10, `渐变环带应在，实际只有 ${spec.drawCalls} 个网格`);

console.log('\n【2】朝向：逐帧核"画的和判的是同一个 forward"');
let maxDrift = 0;
for (let i = 0; i < 24; i++) {
  const g = await readGaze();
  maxDrift = Math.max(maxDrift, Math.abs(wrap(g.fanDeg - g.gazeDeg)));
  await page.waitForTimeout(80);
}
console.log(`  24 次采样，最大偏差 ${maxDrift.toFixed(2)}°`);
check(maxDrift < 1.0, `扇形朝向应与 getHeadGaze 一致（<1°），实际偏 ${maxDrift.toFixed(2)}°`);

console.log('\n【3】她转头看别处时，扇形跟着转');
const before = await readGaze();
const side = await settleAt(1.7, 1.2, null);
await page.waitForTimeout(1200); // 头颈平滑 160ms 量级，多等两拍
const after = await readGaze();
const moved = Math.abs(wrap(after.fanDeg - before.fanDeg));
console.log(
  `  玩家挪到侧前方（门控 h=${side.h}°）→ 扇形 ${before.fanDeg}° → ${after.fanDeg}°，` +
    `转了 ${moved.toFixed(1)}°（头偏 ${after.headYaw}°）`,
);
check(moved >= 25, `看侧前方时扇形应明显转开（≥25°），实际 ${moved.toFixed(1)}°`);
check(Math.abs(wrap(after.fanDeg - after.gazeDeg)) < 1.0, '转头之后画与判仍要一致');
await page.screenshot({ path: path.join(SHOT, 'fov-2-turn.png') });

// 转回正面
await settleAt(0, 1.6, true);
await page.waitForTimeout(1400);
const back = await readGaze();
console.log(`  回到正面 → 扇形 ${back.fanDeg}°`);
check(Math.abs(wrap(back.fanDeg)) < 10, `回到正面后扇形应回到 ~0°，实际 ${back.fanDeg}°`);

console.log('\n【4】开关：关掉之后真的不画，勾选框同步');
const off = await page.evaluate(() => {
  const on = window.__npc.setFovFan(false);
  return {
    on,
    groupVisible: window.__npc.fovFan.group.visible,
    box: document.getElementById('fovground-toggle').checked,
  };
});
check(off.on === false && off.groupVisible === false, '关掉后 group.visible 应为 false');
check(off.box === false, '面板勾选框应同步取消');

// 像素反证：同一机位、同一姿势，只切扇形开关
const canvas = page.locator('canvas#view');
await page.waitForTimeout(400);
const shotOff = decodePng(await canvas.screenshot());
const onAgain = await page.evaluate(() => window.__npc.setFovFan(true));
await page.waitForTimeout(400);
const shotOn = decodePng(await canvas.screenshot());
check(onAgain === true, '能再打开');
const diff = changedRatio(shotOn, shotOff);
console.log(`  同机位 on/off 画面差异 ${(diff * 100).toFixed(2)}% 像素`);
check(diff > 0.02, `开着扇形应当改变画面（>2%），实际 ${(diff * 100).toFixed(2)}%`);

await page.screenshot({ path: path.join(SHOT, 'fov-1-fan.png') });
await page.evaluate(() => window.__npc.setFovFan(false));
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(SHOT, 'fov-3-off.png') });
await page.evaluate(() => window.__npc.setFovFan(true));

check(errors.length === 0, `页面不应报错，实际：${errors.slice(0, 3).join(' | ')}`);

console.log('');
if (failures.length) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  console.log(`\n${failures.length} 项未通过`);
} else {
  console.log('  8 组、共 14 项全部通过');
}
await browser.close();
await server.close();
process.exit(failures.length ? 2 : 0);

/* ─────────── PNG 解码 + 像素差（与 see-check 同款，避免为一个断言加依赖） ─────────── */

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
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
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

function changedRatio(a, b, thr = 12) {
  const n = Math.min(a.data.length, b.data.length) / 4;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    const d = i * 4;
    if (
      Math.abs(a.data[d] - b.data[d]) > thr ||
      Math.abs(a.data[d + 1] - b.data[d + 1]) > thr ||
      Math.abs(a.data[d + 2] - b.data[d + 2]) > thr
    ) changed++;
  }
  return changed / n;
}
