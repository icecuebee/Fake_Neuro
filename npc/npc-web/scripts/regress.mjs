/**
 * 一键回归：一条命令跑完所有自检，且**不许悄悄通过**
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么要有它
 * ══════════════════════════════════════════════════════════════
 * 到 2026-12-04，仓库里有 15 个纯模块自检 + 6 条浏览器 e2e + 构建，
 * 但入口是"人记住命令". 每次改动都要手敲十几条 `npm run xxx`，于是：
 *
 *   · 漏跑一条，没人知道（回归覆盖率是记忆决定的，不是文件决定的）
 *   · 手敲时容易跳过快的那几条，只跑自己关心的
 *   · 报告散在终端滚动里，事后查不到"上次全绿是什么时候、多少项"
 *
 * ══════════════════════════════════════════════════════════════
 * 它比"把 npm run 串起来"多做的三件事
 * ══════════════════════════════════════════════════════════════
 * ① **锁断言数**。每条套件声明一个期望值，跑出来对不上就红。
 *    理由：`check` 从 1150 掉到 3 项也退出 0 —— 断言被误删、
 *    循环没进去、early return，全都是"绿着的假象"。数字对不上要人来看一眼。
 * ② **读不到断言数就警告**。脚本改了输出格式，锁就失效了；
 *    这时候宁可吵一声，也不要假装还在保护。
 * ③ **留一份日志**。`research/regress/<时间>.log` 有全部原始输出，
 *    终端只留每一行结论 —— 失败时不用往上翻屏。
 *
 * ══════════════════════════════════════════════════════════════
 * 分组（默认只跑便宜的那一档）
 * ══════════════════════════════════════════════════════════════
 *   fast  纯模块 / 秒级，默认跑            ~40 秒
 *   slow  要开浏览器的单项（spec/calib）    ~7 分钟
 *   e2e   真页面验收（--e2e 才有）          ~6 分钟
 *   build vite build                        ~4 秒
 *
 * 用法：
 *   npm run regress                  # fast + build
 *   npm run regress -- --e2e         # fast + e2e + build
 *   npm run regress -- --all         # 全跑（含 slow）
 *   npm run regress -- --only presence,fusion
 *   npm run regress -- --list
 *   npm run regress -- --strict      # 断言数读不到也算失败
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, 'package.json'), 'utf8'));
const OUT_DIR = path.resolve(WEB_ROOT, '../research/regress');

/* ═══════════════ 套件清单 ═══════════════
 *
 * `expect` 是**断言数**，不是"通过项"——加新断言时要一起改这里。
 * 这不是麻烦，是让"断言变少了"这件事必须经过一次人的确认。
 */
const STEPS = [
  /* ── fast：纯模块，秒级 ── */
  { name: 'check', group: 'fast', expect: 1155, re: /(\d+)\s*项断言/, why: '符号约定 / 词表 / 校验 / 编译 / amp' },
  { name: 'body:check', group: 'fast', expect: 41, re: /(\d+)\s*项通过/, why: '生成式肢体语言：独立姿态 / 混合 / 重音 / 多帧率' },
  { name: 'grasp:check', group: 'fast', expect: 242, re: /(\d+)\s*项通过/, why: '抓点间距 / 尺寸 / 接触法线' },
  { name: 'reach:check', group: 'fast', expect: 104, re: /(\d+)\s*项通过/, why: '腕部定位 / 骨长 / 屈肘范围 / 躯干避让' },
  { name: 'roleplay:check', group: 'fast', expect: 60, re: /(\d+)\s*项通过/, why: '语C输入 / 强度与节奏 / 动作和对白对齐' },
  { name: 'initiative:check', group:'fast', expect:107, re: /(\d+)\s*项通过/, why:'自主需求 / 沉默 / 反悔与超时 / 交接确认' },
  { name: 'agency:check', group:'fast', expect:132, re: /(\d+)\s*项通过/, why:'自主意愿 / 关系与拒绝记忆 / 恢复与撤回' },
  { name: 'waiting:check', group:'fast', expect:101, re: /(\d+)\s*项通过/, why:'共享持续姿态 / NPC 等待与撤回 / 流式决策' },
  { name: 'player-cup:check', group:'fast', expect:69, re: /(\d+)\s*项通过/, why:'玩家持续伸手 / 跨句持杯 / 台座取放与撤回' },
  { name: 'pickup:check', group:'fast', expect:125, re: /(\d+)\s*项通过/, why:'台座取杯 / 流式承诺 / 目标复核 / 取杯撤回' },
  { name: 'cup:check', group:'fast', expect:96, re: /(\d+)\s*项通过/, why:'杯子交接选择 / 手持姿态 / 流式复核' },
  { name: 'hand:check', group:'fast', expect:98, re: /(\d+)\s*项通过/, why:'伸手意图 / 持有关系 / 缺失与拒绝 / 流式复核' },
  { name: 'continuity:check', group: 'fast', expect: 59, re: /(\d+)\s*项通过/, why: '心理延续 / 强度变化 / 打断 / 行为约束' },
  { name: 'behavior:check', group: 'fast', expect: 40, re: /(\d+)\s*项通过/, why: '行为意图 / 感知限制 / 意图撤销 / 流式早播' },
  { name: 'mind:check', group: 'fast', expect: 54, re: /(\d+)\s*项通过/, why: '心态转折 / 连续姿态 / 早播接管' },
  { name: 'director:check', group: 'fast', expect: 17, re: /(\d+)\s*项通过/, why: '动作调度 / 无声反射 / 预览接管' },
  { name: 'motion:check', group: 'fast', expect: 137, re: /(\d+)\s*项通过/, why: 'NPC 重音 / 左右手 / 连续动作 / 打断与追赶' },
  { name: 'perceive:check', group: 'fast', expect: 67, re: /(\d+)\s*项断言/, why: '识别器 + 拒绝规则（重算混淆矩阵）' },
  { name: 'gate:check', group: 'fast', expect: 112, re: /(\d+)\s*项断言/, why: '视野锥 / 遮挡比 / 滞回 / 注意瓶颈 / 听觉' },
  { name: 'pipeline:check', group: 'fast', expect: 64, re: /(\d+)\s*项断言/, why: '门控 → 识别器的接线与 veto' },
  { name: 'attention:check', group: 'fast', expect: 41, re: /(\d+)\s*项断言/, why: '转头意愿六档与不对称平滑' },
  { name: 'head:check', group: 'fast', expect: 57, re: /(\d+)\s*项断言/, why: '眼 / 颈 / 头三级叠加与饱和' },
  { name: 'eye:check', group: 'fast', expect: 44, re: /(\d+)\s*项断言/, why: '眼骨行程与越界夹取' },
  { name: 'react:check', group: 'fast', expect: 309, re: /(\d+)\s*项断言/, why: '感知反射模板 / 去重 / 看不见必须沉默' },
  { name: 'avatar:check', group: 'fast', expect: 114, re: /(\d+)\s*项断言/, why: '玩家人形：骨名 / 独立性 / 材质 clone' },
  { name: 'move:check', group: 'fast', expect: 60, re: /(\d+)\s*项断言/, why: '移动：手性 / 六键语义 / 朝向不进 entity' },
  { name: 'memory:check', group: 'fast', expect: 263, re: /(\d+)\s*项/, why: 'S3 记忆：衰减复用 / 三档认知 / 回想' },
  { name: 'player-turn:check', group: 'fast', expect: 63, re: /(\d+)\s*项通过/, why: '玩家十种姿态 / 多帧率 / 顺序 / 上轮问题' },
  { name: 'fusion:check', group: 'fast', expect: 174, re: /(\d+)\s*项通过/, why: 'S3.5 断句窗口：分段 / 门控否决 / 同一条消息' },
  { name: 'presence:check', group: 'fast', expect: 80, re: /(\d+)\s*项/, why: 'S6 当下的方位：八档措辞 / 确定度反证' },
  { name: 'm2:check', group: 'fast', expect: 33, re: /(\d+)\s*项断言/, why: '遮挡查询 + 胶囊几何' },
  { name: 'ref:check', group: 'fast', expect: 20, re: /(\d+)\s*个在区间内/, why: '动作节奏对照先验区间（1 个 warn 属正常）' },
  { name: 'filler:check', group: 'fast', expect: 30, re: /(\d+)\s*项断言/, why: '垫音调度：提交即出声 / 2.0 s 时仍有声 / 预算止损' },
  { name: 'arbiter:check', group: 'fast', expect: 39, re: /(\d+)\s*项断言/, why: '身体仲裁：对话 > 反射 > 回想 / 同级让位 / 锁会过期' },
  { name: 'barge:check', group: 'fast', expect: 54, re: /(\d+)\s*项断言/, why: '打断：声/嘴/垫音/身体一次收干净 / 回合号过期 / 幂等' },
  { name: 'cut:check', group: 'fast', expect: 109, re: /(\d+)\s*项断言/, why: '「上一句没说完」：门槛 / 四种边界措辞 / prompt 注入 / lipsync.progress / 回路' },
  { name: 'latency:check', group: 'fast', expect: 32, re: /(\d+)\s*项断言/, why: '控制延迟：分来源 / 最近秩百分位 / ≤500 ms 达标率' },
  { name: 'selfstate:check', group: 'fast', expect: 160, re: /(\d+)\s*项断言/, why: '身体回灌：cut/finished 分开记 / 中文名从词表取 / 只进 system' },
  { name: 'stream:check', group: 'fast', expect: 34, re: /(\d+)\s*项断言/, why: '增量 JSON 扫描：任意切块下台词只报一次且逐字相同' },
  { name: 'llmstream:check', group: 'fast', expect: 34, re: /(\d+)\s*项断言/, why: 'SSE 传输：切块/心跳/三种后端降级' },
  { name: 'brainstream:check', group: 'fast', expect: 36, re: /(\d+)\s*项断言/, why: '早播：台词锁死 / 修复不换句 / 记忆记说出口的那句' },
  { name: 'viseme:check', group: 'fast', expect: 205, re: /(\d+)\s*项断言/, why: '韵母口型：五元音 / BMP 表 / 扩展 B–I+G/H 19 片懒加载' },
  { name: 'lipsync:check', group: 'fast', expect: 35, re: /(\d+)\s*项断言/, why: '口型跟随：边界驱动 / 段单调 / 标点不出声 / 说完闭嘴' },
  { name: 'proximity:check', group: 'fast', expect: 101, re: /(\d+)\s*项断言/, why: '位置反射：三条阈值 / 滞回 / 冷却 / armed 不吞 / 静默模板' },

  /* ── slow：要开浏览器，跑一次几分钟 ── */
  {
    name: 'spec:check', group: 'slow', expect: 22, re: /通过\s*(\d+)\s*｜/,
    why: '几何规格：动完之后朝哪个方向（另 2 项已知缺陷单列）', timeout: 300_000,
  },
  {
    name: 'calib:see', group: 'slow', expect: 21, re: /清晰可辨\s*(\d+)\s*\/\s*(\d+)/,
    why: '动作可辨性：屏幕位移 / 面积 / 局部反差', timeout: 480_000,
  },

  /* ── e2e：真页面 ── */
  { name: 'exchange:e2e', group: 'e2e', why: '双手搬运 / 握手击掌 / 双向递物 / 撤回', timeout: 360_000 },
  { name: 'tracking:e2e', group: 'e2e', why: '动态追球 / 低台取放 / 脚底支撑 / 手掌可见性', timeout: 240_000 },
  { name: 'reach:e2e', group: 'e2e', why: '双臂定点 / 改向 / 取消 / 可达范围', timeout: 180_000 },
  { name: 'barge:e2e', group: 'e2e', why: '打断：慢回合被丢弃 / 嘴立刻闭 / 这一轮标 interrupted', timeout: 300_000 },
  { name: 'presence:e2e', group: 'e2e', why: '正面 / 余光 / 背后 → 三种回答', timeout: 300_000 },
  { name: 'memory:e2e', group: 'e2e', why: '走开回来会提 / 余光用疑问句 / 背后不猜动作', timeout: 420_000 },
  { name: 'player-turn:e2e', group: 'e2e', why: '真实组合键 / 立即发送 / 无重复 / 多动作顺序', timeout: 300_000 },
  { name: 'fusion:e2e', group: 'e2e', why: '打字期间的动作跟着这句话理解', timeout: 420_000 },
  { name: 'react:e2e', group: 'e2e', why: '真按键：回声 / 沉默 / 补话 / 开关对照', timeout: 420_000 },
  { name: 'fov:e2e', group: 'e2e', why: '地面扇形：画的和判的同源（14 项）', timeout: 300_000 },
  { name: 'avatar:e2e', group: 'e2e', why: '两具 VRM 都在动 / 背后你动她沉默', timeout: 420_000 },

  /* ── 构建 ── */
  { name: 'build', group: 'build', why: 'vite build（产物能出来）', timeout: 180_000 },
];

/* ═══════════════ 参数 ═══════════════ */
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const valOf = (f, d = null) => {
  const i = argv.indexOf(`--${f}`);
  return i >= 0 ? argv[i + 1] : d;
};

if (has('list')) {
  for (const g of ['fast', 'slow', 'e2e', 'build']) {
    console.log(`\n[${g}]`);
    for (const s of STEPS.filter((x) => x.group === g)) {
      const n = PKG.scripts[s.name] ? '' : '  ⚠ package.json 里没有这条';
      console.log(`  ${s.name.padEnd(18)} ${String(s.expect ?? '—').padStart(5)} 项  ${s.why}${n}`);
    }
  }
  process.exit(0);
}

const only = (valOf('only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const groups = new Set(['fast', 'build']);
if (has('e2e')) groups.add('e2e');
if (has('all')) { groups.add('e2e'); groups.add('slow'); }
if (only.length) { groups.add('slow'); groups.add('e2e'); groups.add('fast'); groups.add('build'); }

/**
 * `--only` 的匹配规则：
 *   写了完整套件名（`--only check`）→ 只跑那一个。
 *   否则按子串（`--only presence` → presence:check + presence:e2e；
 *   `--only e2e` → 六条浏览器验收）。
 * 不做"完整名优先"的话，`--only check` 会把 16 个带 check 的全跑一遍。
 */
const exactNames = new Set(only.filter((k) => STEPS.some((s) => s.name === k)));
let steps = STEPS.filter((s) => groups.has(s.group));
if (only.length) {
  steps = steps.filter((s) => (exactNames.size
    ? exactNames.has(s.name)
    : only.some((k) => s.name.includes(k))));
}

/** 全局超时覆盖（排查卡死时用：--timeout 5000） */
const T_OVERRIDE = Number(valOf('timeout', 0)) || 0;
if (!steps.length) {
  console.error(`没有匹配的套件（--only ${only.join(',')}）`);
  process.exit(1);
}

/* ═══════════════ 执行 ═══════════════ */

/** 从 package.json 的脚本串解析出可直调的命令（避免 shell 引号问题） */
function resolveCmd(name) {
  const raw = PKG.scripts[name];
  if (!raw) return null;
  const parts = raw.split(/\s+/);
  if (parts[0] === 'node') return { cmd: process.execPath, args: parts.slice(1) };
  // 极少数非 node 的（build → vite）走 npm，保证在 PATH 上找得到
  return { cmd: 'npm', args: ['run', '-s', name], shell: true };
}

function run(step) {
  return new Promise((resolve) => {
    const r = resolveCmd(step.name);
    if (!r) return resolve({ code: 127, out: `package.json 里没有脚本 ${step.name}`, ms: 0 });
    const t0 = Date.now();
    let out = '';
    let killed = false;
    const child = spawn(r.cmd, r.args, {
      cwd: WEB_ROOT,
      shell: !!r.shell,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill('SIGKILL'); } catch { /* 已经没了 */ }
    }, T_OVERRIDE || step.timeout || 180_000);

    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 127, out: `${out}\n${e.message}`, ms: Date.now() - t0, killed });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: killed ? 'timeout' : code, out, ms: Date.now() - t0, killed });
    });
  });
}

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const secs = (ms) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

const results = [];
const startedAt = new Date();
console.log(`\n═══ 回归 · ${steps.length} 个套件 · ${startedAt.toLocaleString('zh-CN')} ═══`);

for (const step of steps) {
  process.stdout.write(`  ▶ ${step.name.padEnd(18)}`);
  const r = await run(step);
  const out = stripAnsi(r.out);

  let count = null;
  if (step.re) {
    const m = step.re.exec(out);
    // calib:see 的 re 有两组（21/21），取第一个数字
    if (m) count = Number(m[1]);
  }

  let status;
  let note = '';
  if (r.code === 'timeout') {
    status = 'timeout';
    note = `超时（>${secs(T_OVERRIDE || step.timeout || 180_000)}）`;
  } else if (r.code !== 0) {
    status = 'fail';
    note = `退出码 ${r.code}`;
  } else if (step.expect != null && count == null) {
    status = 'unknown';
    note = `读不到断言数（期望 ${step.expect}；输出格式变了？）`;
  } else if (step.expect != null && count !== step.expect) {
    status = 'count';
    note = `断言数 ${count} ≠ 期望 ${step.expect}（加/删了断言就更新 scripts/regress.mjs）`;
  } else {
    status = 'pass';
  }

  const ICON = { pass: '✅', fail: '✗ ', count: '⚠️ ', unknown: '⚠️ ', timeout: '⏱ ' };
  console.log(
    ` ${ICON[status]} ${String(count ?? '—').padStart(4)} 项  ${secs(r.ms).padStart(7)}` +
      `${note ? `  ${note}` : ''}`,
  );
  results.push({ ...step, status, count, ms: r.ms, note, out });
}

/* ═══════════════ 汇总 ═══════════════ */

const bad = results.filter((r) => r.status !== 'pass');
const warn = results.filter((r) => r.status === 'unknown');
const totalMs = results.reduce((a, r) => a + r.ms, 0);
const totalCount = results.reduce((a, r) => a + (r.count ?? 0), 0);

console.log(`\n${'─'.repeat(74)}`);
console.log('套件                 结果     断言    耗时     说明');
for (const r of results) {
  const ICON = { pass: '✅', fail: '✗ ', count: '⚠️ ', unknown: '⚠️ ', timeout: '⏱ ' };
  console.log(
    `${r.name.padEnd(20)} ${ICON[r.status]}   ${String(r.count ?? '—').padStart(5)}  ` +
      `${secs(r.ms).padStart(7)}  ${r.status === 'pass' ? r.why : r.note}`,
  );
}
console.log('─'.repeat(74));
console.log(
  `合计 ${results.length} 个套件 · 断言 ${totalCount} 项 · 墙钟 ${secs(totalMs)}` +
    `${bad.length ? ` · ${bad.length} 个有问题` : ' · 全绿'}`,
);

/* 失败时把原始输出留档，终端只留结论 */
fs.mkdirSync(OUT_DIR, { recursive: true });
const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
const logPath = path.join(OUT_DIR, `regress-${stamp}.log`);
const log = [];
log.push(`# 回归 ${startedAt.toISOString()}`);
log.push(`# 参数：${argv.join(' ') || '(默认)'}`);
for (const r of results) {
  log.push('');
  log.push(`===== ${r.name} · ${r.status} · ${r.count ?? '—'} 项 · ${secs(r.ms)} =====`);
  if (r.note) log.push(`# ${r.note}`);
  log.push(r.out.trimEnd());
}
fs.writeFileSync(logPath, log.join('\n') + '\n');

if (bad.length) {
  console.log(`\n${'─'.repeat(74)}`);
  for (const r of bad) {
    console.log(`\n✗ ${r.name}  ${r.note}`);
    const tail = r.out.trimEnd().split('\n').slice(-18).join('\n');
    console.log(tail.replace(/^/gm, '  '));
  }
}

console.log(`\n日志 ${logPath}`);
if (has('strict') && warn.length) {
  console.error(`\n--strict：${warn.length} 个套件读不到断言数，按失败处理`);
  process.exit(1);
}
process.exit(bad.length ? 1 : 0);
