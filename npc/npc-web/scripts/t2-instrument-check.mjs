/**
 * S4 · T2 工具自检（不测被试，测**问卷本身**）
 *
 * 跑：npm run t2:inst
 *
 * 做三件事：
 *   1. 用 file:// 打开 问卷-t2.html（被试的真实用法：双击，不经服务器）
 *   2. 按密钥把每题都选成"正确"，模拟一个满分被试，点提交、接住下载
 *   3. 把导出的 json 存到 结果-t2/_自检/，并断言它没有泄露版本信息
 *
 * 为什么值得单独测：问卷是本项目唯一"发给别人用"的产物。
 * 图挂了、相对路径错了、下载被浏览器拦了，都不会在 npm run check 里暴露，
 * 但会让整批数据白收。这一步就是把这类失败挡在发出去之前。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T2_DIR = path.resolve(HERE, '../../research/h3/t2');
const QUIZ = path.join(T2_DIR, '问卷-t2.html');
const KEY = path.join(T2_DIR, '答案-t2.json');
const OUT_DIR = path.join(T2_DIR, '结果-t2', '_自检');
const SHOT = path.resolve(HERE, '../shots/t2-instrument.png');

let pass = 0;
let fail = 0;
function check(cond, msg) {
  if (cond) {
    pass++;
  } else {
    fail++;
    console.log(`  ✗ ${msg}`);
  }
}

async function main() {
  const key = JSON.parse(await fs.readFile(KEY, 'utf8'));
  await fs.mkdir(OUT_DIR, { recursive: true });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 1240, height: 1000 },
    acceptDownloads: true,
  });
  const page = await ctx.newPage();

  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  await page.goto(pathToFileURL(QUIZ).href, { waitUntil: 'load' });
  await page.waitForTimeout(600);

  // 图片是否真的加载出来了（相对路径 + 中文目录最容易在这里挂）
  const imgState = await page.evaluate(() => {
    const imgs = [...document.images];
    return {
      total: imgs.length,
      broken: imgs.filter((i) => !i.complete || i.naturalWidth === 0).length,
    };
  });
  console.log(`图片 ${imgState.total} 张，坏图 ${imgState.broken} 张`);
  check(imgState.total > 0, '页面上应该有图片');
  check(imgState.broken === 0, `不应有坏图，实际 ${imgState.broken} 张`);
  check(errors.length === 0, `页面不应报错：${errors.slice(0, 3).join(' | ')}`);

  await page.screenshot({ path: SHOT, fullPage: false });

  // 按密钥全部选"正确"，模拟满分被试
  for (const t of key.题目) {
    const side = t.目标侧 === '上' ? 'T' : t.目标侧 === '下' ? 'B' : t.目标侧 === '左' ? 'L' : 'R';
    await page.check(`input[name="${t.题号}"][value="${side}"]`);
    await page.selectOption(`select[name="${t.题号}-conf"]`, '5');
  }
  const answered = await page.evaluate(
    () => document.querySelectorAll('input[type=radio]:checked').length,
  );
  check(answered === key.题目.length, `应选中 ${key.题目.length} 题，实际 ${answered}`);

  // 新机制（2026-12-08）：理由空着会被拦一次，提高填写率但不卡死
  await page.click('#go');
  await page.waitForTimeout(400);
  const blocked = await page.evaluate(() => ({
    msg: document.getElementById('msg').textContent,
    disabled: document.getElementById('go').disabled,
  }));
  check(/没写理由/.test(blocked.msg), `理由空时应提示补理由，实际「${blocked.msg}」`);
  check(blocked.disabled === false, '被拦下时按钮不能禁用（否则被试再也交不了卷）');

  for (const t of key.题目) {
    await page.fill(`textarea[name="${t.题号}-why"]`, '她低头了 / 手没动（自检）');
  }

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('#go'),
  ]);
  const dest = path.join(OUT_DIR, 'perfect.json');
  await download.saveAs(dest);
  console.log(`导出 → ${path.basename(dest)}`);

  const data = JSON.parse(await fs.readFile(dest, 'utf8'));
  check(data.protocol === 'S4-T2-2AFC', '导出文件应带协议标记');
  check(Array.isArray(data.answers) && data.answers.length === key.题目.length,
    `导出应有 ${key.题目.length} 条答案，实际 ${data.answers?.length}`);
  check(
    data.answers.every((a) => ['L', 'R', 'T', 'B'].includes(String(a.side).toUpperCase())),
    '答案只应有侧别（上/下 或 旧版 左/右）',
  );

  // 关键：导出的文件不能泄露版本（否则被试交回的文件里就带着答案）
  const leaked = data.answers.some((a) =>
    Object.keys(a).some((k) => /version|版本|target|目标|hit|对错/i.test(k)),
  );
  check(!leaked, '导出文件不应包含版本 / 目标 / 命中字段');

  const badSide = data.answers.filter((a) => {
    const t = key.题目.find((x) => x.题号 === a.code);
    if (!t) return true;
    const want =
      t.目标侧 === '上' ? 'T' : t.目标侧 === '下' ? 'B' : t.目标侧 === '左' ? 'L' : 'R';
    return String(a.side).toUpperCase() !== want;
  });
  check(badSide.length === 0, '按密钥填写应全部命中');

  await browser.close();

  console.log(`\n通过 ${pass} 项${fail ? `，失败 ${fail} 项` : '，全部通过'}`);
  if (fail) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
