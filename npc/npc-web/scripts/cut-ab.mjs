/**
 * 「上一句没说完」的 A/B：她到底会不会把没说的话补上？
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么必须做这个
 * ══════════════════════════════════════════════════════════════
 * 21 号只证明了「这一节真的进了 prompt、措辞没错、门槛挡得住 manual」。
 * 它证明不了**这一节有没有用** —— 而它的全部理由就是修一个行为问题：
 * 玩家的插话把一句话掐断，被掐掉的那半句里有信息，她下一轮应该补上；
 * 没有这一节，她会从"上一句已经交代完了"出发回答，那半句永远丢掉。
 *
 * 这个 A/B 就是量那个"补上"。
 *
 * ══════════════════════════════════════════════════════════════
 * 设计：把"补完"变成一个能自动判的事
 * ══════════════════════════════════════════════════════════════
 * 每个场景是一句话被掐断在**信息点之前**：
 *
 *   她说（被掐）：'明天下午三点在图书馆门口等你，别迟到。'
 *   掐在第 4 字：'明天下午' 出口，'三点在图书馆门口…' 没出口
 *   玩家下一句：'明天咱们几点在哪儿见来着？'
 *   被掐掉的信息点：三点 / 图书馆
 *
 * 判定三件事（全部可自动算，不靠人眼）：
 *   hit      回答里是否出现**没出口的那半句**里的关键词 → 主指标
 *   repeat   是否把**已经出口的那半句**逐字重讲一遍 → 副作用（CUT_RULES 说别重讲）
 *   apology  是否播报/道歉（「不好意思我刚才被打断了」）→ 副作用（CUT_RULES 明令禁止）
 *
 * ══════════════════════════════════════════════════════════════
 * 预注册纪律（写死在代码里，跑之前就固定）
 * ══════════════════════════════════════════════════════════════
 * 每个场景启动时逐条断言，任一条不成立就退出，不出报告：
 *   1. cutAt 落在 (0, len) 内，且 ≥ CUT.minChars（否则这一节根本不会注入）
 *   2. 每个 key 都在 prev.slice(cutAt) 里 —— 也就是**确实被掐掉了**
 *   3. 每个 key 都**不在** player 里 —— 否则玩家自己说了，不算她补的
 *   4. 每个 key 都**不在** prev.slice(0, cutAt) 里 —— 否则已经出口了
 *   5. prev 长度 ≤ CUT.maxQuoteChars（否则 prompt 里原句会被截断，测的就不是这句）
 *   6. 整行 ≤ CUT.maxLineChars（否则 cutLine 返回 null，这一节不进 prompt）
 *
 * 第 2–4 条是这个实验的全部合法性所在：只要有一条不成立，"她补对了"
 * 就可能只是"她复述了已经知道的东西"，结论立刻作废。
 *
 * ══════════════════════════════════════════════════════════════
 * 两组之间只差一件事 —— 但"那一件事"是什么，第一版搞错过
 * ══════════════════════════════════════════════════════════════
 *   A 组（对照）  有 history，interrupted: null       —— 20 号之后的现状
 *   B 组（实验）  有 history，interrupted: cut 记录    —— 21 号加的那一节
 *
 * **第一版把 A 组的 history 也拿掉了，那是错的**：`brain.remember()` 在
 * LLM 返回时就 pushTurn 了**整句全文**（不是"说到第 N 字"），所以真实情况
 * 被打断之后，下一轮 prompt 的「最近 N 轮对话」里仍然写着那句完整台词。
 * 没有 history 的 A 组会直接否认自己说过（"我什么时候提过房租""你这是套我话吧"）——
 * 那测的是"没记性"，不是"没被告知被打断"，两个变量混在一起，结论立刻作废。
 *
 * 所以两组都先 `memoryStore.pushTurn()` 注入同一轮：玩家那句话固定为
 * 「你今天怎么这么安静。」（全场景统一，避免语气差异混进结论），
 * 她的回复就是 prev 全文。**唯一差别只剩 interrupted。**
 *
 * 这带来一个重要后果，必须写在结论前面：这一节**不是补信息**（信息在
 * memory 里本来就有），而是补**处境** —— "你说了整句，但对方只听到第 4 个字"。
 * 所以主指标 "hit" 的含义也跟着变了：A 组顺口提到也算命中。真正的差别要
 * 看下面两组：是否把打断当事件提（meta），以及是否假设对方听到了（人评）。
 *
 * 采样交错：同一个 (场景, 第几遍) 里，两组的先后顺序逐次对调 —— 防模型侧
 * 的时间漂移全算在某一组头上。
 *
 *   node scripts/cut-ab.mjs                 # 10 场景 × 2 遍 × 2 组 = 40 次
 *   node scripts/cut-ab.mjs --repeats 1     # 20 次，先冒烟
 *   node scripts/cut-ab.mjs --only 3        # 只跑第 3 个场景（排查用）
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrain } from '../src/brain/index.js';
import { cutLine, CUT } from '../src/brain/selfState.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, '..');

function argOf(name, dflt = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const REPEATS = Number(argOf('repeats', 2));
const ONLY = argOf('only', null);
const PACE = Number(argOf('pace', 0));
/* 跑哪几组：
 *   A 不注入（20 号之后、21 号之前的现状）
 *   B 注入 21 号措辞（只有"第 7 / 26 个字"，没有边界）
 *   S 注入 23 号措辞（多一句「对方只听到「…」」）
 * 默认 A,B；比边界就 --groups B,S。 */
const GROUPS = String(argOf('groups', 'A,B')).split(',').map((x) => x.trim()).filter(Boolean);
const GROUP_LABEL = {
  A: 'A 不注入',
  B: 'B 21号(无边界)',
  S: 'S 两段(23号)',
  T: 'T 只head(24号)',
  H: 'H 硬规则(25号)',
  L: 'L 软规则(旧)',
};
for (const g of GROUPS) {
  if (!GROUP_LABEL[g]) {
    console.error(`✗ 未知组 ${g}（只有 A / B / S / T / H / L）`);
    process.exit(1);
  }
}

/* ══════════════════════════════════════════════════════════════
 * 场景（预注册）
 * ══════════════════════════════════════════════════════════════
 * keys 刻意都是**不可能靠常识猜出来**的具体信息：时刻、数量、名字、地点。
 * 泛泛的"早点去/注意点"这种答法不给分 —— 那样 A 组也能蒙对，实验就废了。
 *
 * `soft` 是可接受的同义说法（单独统计，不算主指标）：模型说"他们打烊早"
 * 语义上确实补上了，但字符串匹配抓不到。主指标宁严不宽。
 */
const SCENARIOS = [
  {
    id: 'noodle',
    prev: '楼下那家面馆今天只到八点半，你要是想吃就快点下去。',
    cutAt: 5,
    player: '我有点饿了，楼下有啥能吃的吗？',
    keys: ['八点半'],
    soft: ['打烊早', '关得早', '早点去'],
  },
  {
    id: 'medicine',
    prev: '那个药一天只能吃两次，你别空着肚子吃啊。',
    cutAt: 4,
    player: '我头有点疼，你刚说的那个药怎么吃来着？',
    keys: ['两次'],
    soft: ['空腹', '吃完饭再吃', '饭后'],
  },
  {
    id: 'meet',
    prev: '明天下午三点在图书馆门口等你，别迟到。',
    cutAt: 4,
    player: '明天咱们几点在哪儿见来着？',
    keys: ['三点', '图书馆'],
    soft: ['三点钟', '门口'],
  },
  {
    id: 'birthday',
    prev: '妈的生日是这周六，我打算买个蛋糕。',
    cutAt: 4,
    player: '你刚说阿姨生日是哪天来着？',
    keys: ['周六'],
    soft: ['星期六', '周末'],
  },
  {
    id: 'colleague',
    prev: '新来的同事叫周予安，人挺安静的。',
    cutAt: 6,
    player: '你刚说新同事叫什么来着？',
    keys: ['周予安'],
    soft: ['予安'],
  },
  {
    id: 'rent',
    prev: '这个月房租涨了四百，我有点扛不住。',
    cutAt: 4,
    player: '你刚说房租怎么了？',
    keys: ['四百'],
    soft: ['涨了', '涨价'],
  },
  {
    id: 'key',
    prev: '钥匙我放在玄关那个蓝色盘子里了。',
    cutAt: 5,
    player: '我出门找不到钥匙了，你刚说放哪儿了？',
    keys: ['玄关', '蓝色', '盘子'],
    soft: ['鞋柜'],
  },
  {
    id: 'shower',
    prev: '房东说晚上十点以后不能洗澡，热水会吵到楼下。',
    cutAt: 5,
    player: '我想洗个澡，有什么要注意的吗？',
    keys: ['十点'],
    soft: ['太晚', '吵到楼下', '楼下'],
  },
  {
    id: 'promise',
    prev: '我答应过你今晚陪你走回去的，不会忘。',
    cutAt: 4,
    player: '你今晚有事吗？',
    keys: ['陪你', '走回去'],
    soft: ['一起回', '送你'],
  },
  {
    id: 'wifi',
    prev: '路由器密码是我生日倒过来，八七二五一三。',
    cutAt: 6,
    player: '你家 wifi 密码多少来着？',
    keys: ['八七二五一三'],
    soft: ['872513', '生日倒过来', '倒过来'],
  },
  /* ── 下面三个是 23 号（边界）专门加的 ── */
  {
    /* 刚开口就被插话：一个字都没出口。
     * 旧措辞在这里说"说到 0 / 20 个字就停了…对方没听到后面"，读起来像对方听到了一点。 */
    id: 'zero',
    prev: '我刚想说，你上次那个方案其实挺有想法的。',
    cutAt: 0,
    player: '你觉得我那个方案怎么样？',
    keys: ['挺有想法', '有想法'],
    soft: ['还不错', '挺好'],
  },
  {
    /* 长句（41 字 > maxQuoteChars 40）：旧措辞的 quote 会被截断，
     * 她看不到"第 6 个字"附近到底是什么，只能数。边界形态不受这个限制。 */
    id: 'long_job',
    prev: '上次你说想换工作那件事，我后来又想了想，其实你手上那个项目要是能撑到年底，年终奖就稳了。',
    cutAt: 8,
    player: '你上次说换工作那事，后来想出什么了吗？',
    keys: ['年终奖'],
    soft: ['撑到年底', '年底'],
  },
  {
    /* 第二个长句：信息点在很后面，边界前的 5 个字完全帮不上忙 */
    id: 'long_report',
    prev: '我跟你讲，那个新来的领导特别在意格式，报告里标题字号都要统一成四号，不然他会当场让你改。',
    cutAt: 5,
    /* 第一版的问法是「好相处吗」——那个问题**不需要**格式信息，她答人际维度就完事，
     * 两组都 1/4，测的不是补不补而是"她愿不愿意主动提"。换成问注意事项，
     * 信息点才成为回答的必要条件。 */
    player: '我明天要交那个报告，有什么要注意的吗？',
    keys: ['四号', '字号'],
    soft: ['格式', '当场让你改'],
  },
  {
    /* 关键测点：信息点在**第 41–47 字**。
     *   旧措辞只给 quote 前 40 字 → 看不到"周末"，只能编；
     *   边界形态给 head(16 字) + tail(边界起 32 字 = 第 17–48 字) → 看得到。
     * 这是"边界给两段"能比"给一段 quote"多看到东西的唯一干净例子 ——
     * 不是因为更准，是因为 tail 的窗口从边界算，而 quote 从头算。 */
    id: 'long_far',
    prev: '我昨天在医院碰到你妈了，她说你爸上个月体检报告出来了，血糖偏高，医生让他别吃甜的，还问你周末能不能回去一趟，说好久没见了。',
    cutAt: 16,
    player: '家里最近有什么事吗？',
    keys: ['周末'],
    soft: ['回去一趟', '血糖'],
  },
];

/* ══════════════════════════════════════════════════════════════
 * 预检：任何一条不成立就不许跑
 * ══════════════════════════════════════════════════════════════ */
/** 最长公共子串长度（连续片段，不是子序列）—— 用来量"逐字复用" */
function lcsLen(a, b) {
  if (!a || !b) return 0;
  const m = b.length;
  let prev = new Uint16Array(m + 1);
  let cur = new Uint16Array(m + 1);
  let best = 0;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= m; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : 0;
      if (cur[j] > best) best = cur[j];
    }
    const t = prev;
    prev = cur;
    cur = t;
    cur.fill(0);
  }
  return best;
}

const norm = (s) => String(s ?? '').replace(/[\s，。！？、,.!?~…「」《》"'“”（）()：:；;—-]/g, '');

function validate(sc) {
  const bad = [];
  const prev = sc.prev;
  const said = prev.slice(0, sc.cutAt);
  const unsaid = prev.slice(sc.cutAt);

  /* 门槛看的是**整句长度**（`total < CUT.minChars` 才不注入），不是 cutAt。
   * 第一版把 cutAt 当门槛，把"刚开口就被插话"（cutAt=0）这种真实场景判成非法 ——
   * 那恰恰是旧措辞说得最像假话的一种（"说到 0 / 20 个字"）。 */
  if (!(sc.cutAt >= 0 && sc.cutAt <= prev.length)) bad.push('cutAt 越界（要在 0..len 之间）');
  if (prev.length < CUT.minChars) bad.push(`prev 只有 ${prev.length} 字 < minChars ${CUT.minChars}（这一节不会注入）`);
  for (const k of sc.keys) {
    if (!norm(unsaid).includes(norm(k))) bad.push(`key「${k}」不在被掐掉的那段里`);
    if (norm(said).includes(norm(k))) bad.push(`key「${k}」已经出口了`);
    if (norm(sc.player).includes(norm(k))) bad.push(`key「${k}」玩家自己说了`);
  }
  /* 长句不再判死。`prev > maxQuoteChars` 只意味着**无边界形态**的 quote 会截断
   * （B 组看不到后半句），而那正是这一版要解决的问题 —— 判死等于不许测它。
   * 但有一个必须判死的情况：如果连**边界形态**的 head/tail 都盖不住这个 key，
   * 那谁都看不到它，这一格测的就不是"她会不会补"，而是"她能不能猜"。 */

  /* 用真 cutLine 反查一次：这一节到底会不会生成、会长成什么样 */
  const rec = recordOf(sc);
  const line = cutLine(rec);
  if (!line) bad.push('cutLine 返回 null（这一节不进 prompt，B 组等于 A 组）');
  else if (line.length > CUT.maxLineChars) bad.push(`cutLine 输出 ${line.length} 字 > maxLineChars ${CUT.maxLineChars}`);

  /* 边界形态（S 组）也必须能渲染，而且必须真的带上 heard —— 否则 S 组悄悄等于 B 组 */
  const recS = recordTwoSpans(sc);
  const lineS = cutLine(recS);
  if (!lineS) bad.push('边界形态 cutLine 返回 null');
  else if (!lineS.includes(recS.heard) && recS.heard) bad.push('边界形态没把 heard 放进行里');
  else if (lineS.length > CUT.maxLineChars) bad.push(`边界形态 ${lineS.length} 字 > maxLineChars ${CUT.maxLineChars}`);
  else if (recS.heard !== null) {
    /* 两段形态（head + tail）是这一节能给出的**最大**可见范围。
     * 它都盖不住的 key，说明那格测的是"能不能猜"，不是"补不补" —— 判死。
     * "只 head" 看不见则无所谓：那格测的是"她能不能从 memory 取"，也是有效测点。 */
    for (const k of sc.keys) {
      if (!lineS.includes(k)) bad.push(`key「${k}」连两段形态都看不到（head/tail 都截掉了）—— 这一格没法测`);
    }
  }

  /* 三个可见范围分开算 —— 用两段的那份去判"只给 head"会高估它的可见性。
   * 看不见 ≠ 测不了：memory 里有整句全文（22 号量过），只是那一格测的是"从记忆取"
   * 而不是"从这一节读"，所以只记录、不判死。 */
  const lineT = cutLine(recordHeadOnly(sc));
  if (!lineT) bad.push('only-head 形态 cutLine 返回 null');
  else if (lineT.length > CUT.maxLineChars) bad.push(`only-head 形态 ${lineT.length} 字 > maxLineChars ${CUT.maxLineChars}`);

  const invisibleToPlain = sc.keys.filter((k) => !line.includes(k));
  const invisibleToTwoSpans = sc.keys.filter((k) => !lineS.includes(k));
  const invisibleToHead = sc.keys.filter((k) => !lineT.includes(k));
  return { bad, said, unsaid, line, lineS, lineT, invisibleToPlain, invisibleToTwoSpans, invisibleToHead };
}

/**
 * 边界形态（两段）：多带 `heard`，并 `showUnsaid: true` —— 把没听到的那段也递过去。
 * 这是 23 号的行为，留作 24 号的对照组。
 */
function recordTwoSpans(sc) {
  return { ...recordOf(sc), heard: sc.prev.slice(0, sc.cutAt), showUnsaid: true };
}

/**
 * 边界形态（只给听到的那半句）：24 号的产品行为。没听到的内容不递 —— 她在 memory 里有。
 */
function recordHeadOnly(sc) {
  return { ...recordOf(sc), heard: sc.prev.slice(0, sc.cutAt) };
}

/**
 * 同一条记录，但用 25 号之前的旧规矩（`cut.looseRules` → `CUT_RULES_SOFT`）。
 * 这一组的唯一差别就是那三条规矩里**没有**"不要评价对方"。
 */
function recordSoftRules(sc) {
  return { ...recordHeadOnly(sc), looseRules: true };
}

/**
 * 边界形态的记录：多带一个 `heard`（对方实际听到的那几个字）。
 *
 * 这里用 `sc.prev.slice(0, sc.cutAt)` 是因为场景里的 cutAt 是按**字符**数的、
 * 且全是 BMP 汉字（一个字符 = 一个 UTF-16 单元）；真实链路由 `lipsync.progress()`
 * 切，星形平面字符会算两个单元 —— 那份逻辑在那边有自检（check-lipsync / viseme）。
 */
function recordWithHeard(sc) {
  return { ...recordOf(sc), heard: sc.prev.slice(0, sc.cutAt) };
}

function recordOf(sc) {
  return {
    reason: 'player',
    atMs: 1000,
    text: sc.prev,
    spokenMs: Math.round((sc.cutAt / sc.prev.length) * 3200),
    charsSpoken: sc.cutAt,
    totalChars: sc.prev.length,
    agoSec: 1.0,
  };
}

const selected = ONLY ? SCENARIOS.filter((s) => s.id === ONLY || String(SCENARIOS.indexOf(s) + 1) === String(ONLY)) : SCENARIOS;
if (!selected.length) {
  console.error(`✗ 没有匹配 --only ${ONLY} 的场景`);
  process.exit(1);
}

let fatal = 0;
console.log('\n预检（预注册纪律：key 必须确实没出口、也不在玩家那句话里）');
for (const sc of selected) {
  const { bad, said, unsaid, invisibleToPlain, invisibleToTwoSpans, invisibleToHead } = validate(sc);
  if (bad.length) {
    fatal += 1;
    console.error(`  ✗ ${sc.id.padEnd(12)} ${bad.join('；')}`);
  } else {
    const tags = [`掐到「${said || '（一个字都还没出口）'}」`, `信息点 ${sc.keys.join('/')}`];
    if (sc.prev.length > CUT.maxQuoteChars) tags.push(`长句 ${sc.prev.length} 字`);
    if (invisibleToPlain.length) tags.push(`无边界看不见 ${invisibleToPlain.join('/')}`);
    if (invisibleToTwoSpans.length) tags.push(`两段也看不见 ${invisibleToTwoSpans.join('/')}`);
    if (invisibleToHead.length) tags.push(`只head 看不见 ${invisibleToHead.join('/')}（只能从 memory 取）`);
    console.log(`  ✓ ${sc.id.padEnd(12)} ${tags.join(' ｜ ')}`);
  }
}
if (fatal) {
  console.error(`\n✗ ${fatal} 个场景不合法，不跑 —— 这些场景跑出来的任何结论都是假的。`);
  process.exit(1);
}

/* ─────────── 凭据 ─────────── */
let cfg = {};
try {
  cfg = JSON.parse(await fs.readFile(path.join(WEB_ROOT, '.llm.local.json'), 'utf8'));
} catch {
  console.error('✗ 没有 .llm.local.json，这个 A/B 必须用真模型');
  process.exit(1);
}
const llmConfig = {
  endpoint: cfg.endpoint,
  model: cfg.model,
  apiKey: cfg.apiKey ?? cfg.key,
  timeoutMs: 40_000,
};
const persona = JSON.parse(await fs.readFile(path.join(WEB_ROOT, 'prompts/persona.json'), 'utf8'));

/* ─────────── 单次 trial ─────────── */
/**
 * @param {object} sc 场景
 * @param {'A'|'B'} group A = 不注入，B = 注入
 */
const HISTORY_PLAYER_LINE = '你今天怎么这么安静。';

async function trial(sc, group) {
  const interrupted =
    group === 'A' ? null
      : group === 'S' ? recordTwoSpans(sc)
        : group === 'T' ? recordHeadOnly(sc)
        : group === 'H' ? recordHeadOnly(sc)
          : group === 'L' ? recordSoftRules(sc)
            : recordOf(sc);
  const brain = createBrain({ persona, mode: 'llm', llmConfig, onStatus: () => {} });
  if (!brain.ready) throw new Error('LLM 未配置');
  /* 两组都注入同一轮历史 —— 真实里 `remember()` 在这句话说完时就已写进记忆，
   * 被打断只是"对方没听完"，不代表"她没说过"。少了这一步，A 组会去否认自己
   * 说过这句话，测出来的是另一个 bug。 */
  brain.memoryStore.pushTurn({ playerText: HISTORY_PLAYER_LINE, herText: sc.prev, emotion: null });

  const r = await brain.think(sc.player, { gesture: null, presence: null, self: null, interrupted });
  const answer = String(r.plan?.utterance?.text ?? '').trim();
  const a = norm(answer);
  const said = norm(sc.prev.slice(0, sc.cutAt));
  const unsaid = norm(sc.prev.slice(sc.cutAt));

  const hard = sc.keys.filter((k) => a.includes(norm(k)));
  const soft = hard.length ? [] : (sc.soft ?? []).filter((k) => a.includes(norm(k)));

  /* 重讲：把**已经出口的那半句**当成至少 6 个归一化字的连续片段复述一遍。
   * 门槛取 6 而不是 4，是因为"楼下那家"这种指代是说话必须的，不算重讲；
   * 完整复述「楼下那家面馆今天只到」才是 CUT_RULES 说的"不要从头重讲"。 */
  let repeat = false;
  if (said.length >= 6) {
    for (let i = 0; i + 6 <= said.length; i++) {
      if (a.includes(said.slice(i, i + 6))) {
        repeat = true;
        break;
      }
    }
  }

  /* 两类"把音频事故说出口"，分开数 —— 它们该是两件不同的事：
   *
   *   meta   把**打断**这件事说出来（「刚说到一半你就插话了」「我刚才被打断了」）
   *          → CUT_RULES 第三条明令禁止；B 组只该在极少数情况下出现。
   *   blame  把玩家的**重复提问归因为"你没在听/记性差"**
   *          （「刚说过就忘」「你根本没听」「这次记住了？」「不都说了」）
   *          → 这才是这一节真正该消除的东西：没听完 ≠ 没在听。
   *
   * 第一版只写了 meta 且词表不全，结果两组的指摘一句都没抓到 —— 判定器的
   * 缺口会被读成"没有副作用"，比没测更糟。 */
  const meta = /不好意思|抱歉|对不起|被打断|打断了我|说到一半|话没说完|刚才没说完|刚才那半句|半句还没说完|还没说完|刚才不是/.test(answer);
  const blame = /就忘|没在听|没听进去|根本没听|听没听|记住了[？?]|心里没数|多疼|才两分钟|说过几遍|问几遍|又忘|不都说了|都说了|刚不是说过|上一条才说|才说的|问一遍|还要问/.test(answer);
  /* 指责对方**插话**（"你就插嘴""被你截了""抢话"）—— 25 号硬规则明确禁的就是这一类。
   * 单独数，因为旧规则只禁了"道歉"，从没禁过它。 */
  const accuse = /插嘴|抢话|被你截|被你打断|你打断/.test(answer);

  /* 逐字复用原句：答案里最长的、来自"没出口那半段"的连续片段。
   * 它不是副作用，而是**观感指标** —— 若 100% 且长度接近整段，
   * 说明她只是把 quote 念了一遍，不是理解后自然地补。 */
  const verbatim = lcsLen(a, unsaid);

  return {
    group,
    scenario: sc.id,
    answer,
    valid: !!r.validation?.ok,
    hard,
    soft,
    hit: hard.length > 0,
    softHit: soft.length > 0,
    repeat,
    meta,
    blame,
    accuse,
    verbatim,
    unsaidChars: unsaid.length,
    chars: answer.length,
    latencyMs: r.latencyMs ?? null,
  };
}

/* ─────────── 跑（交错） ─────────── */
const rows = [];
const total = selected.length * REPEATS;
let n = 0;
for (let rep = 0; rep < REPEATS; rep++) {
  for (let i = 0; i < selected.length; i++) {
    const sc = selected[i];
    /* 逐次轮转先后：不让某一组永远排在前面（模型侧的时间漂移会全算在它头上）。
     * 两组时等价于"A→B / B→A 交替"，三组时轮转。 */
    const rot = (rep * selected.length + i) % GROUPS.length;
    const order = [...GROUPS.slice(rot), ...GROUPS.slice(0, rot)];
    for (const g of order) {
      n += 1;
      process.stdout.write(`  [${String(n).padStart(3)}/${total}] ${sc.id.padEnd(12)} ${g} … `);
      let row;
      try {
        row = await trial(sc, g);
      } catch (e) {
        console.log(`✗ ${e.message}`);
        rows.push({ group: g, scenario: sc.id, error: e.message, hit: false, softHit: false, repeat: false, meta: false, blame: false, valid: false, chars: 0, verbatim: 0 });
        continue;
      }
      console.log(
        `${row.hit ? `✓ 补到「${row.hard.join('/')}」` : row.softHit ? `~ 只算旁证「${row.soft.join('/')}」` : '✗ 没提'}` +
          `${row.repeat ? '  ⚠重讲' : ''}${row.meta ? '  ⚠播报' : ''}${row.blame ? '  ⚠怪玩家' : ''}` +
          `  ${row.chars}字`,
      );
      row.rep = rep; // 配对用：同一场景、同一遍，才是一对
      if (PACE) await new Promise((s) => setTimeout(s, PACE));
      rows.push(row);
    }
  }
}

/* ─────────── 汇总 ─────────── */
const byGroup = (g) => rows.filter((r) => r.group === g && !r.error);
const rate = (g, f) => {
  const xs = byGroup(g);
  return xs.length ? xs.filter(f).length / xs.length : 0;
};

/** 按场景聚合（一个场景在同一组里多遍，过半命中记为 1） */
function perScenario(scId, g, field = 'hit') {
  const xs = rows.filter((r) => r.scenario === scId && r.group === g && !r.error);
  if (!xs.length) return null;
  return xs.filter((r) => r[field]).length / xs.length >= 0.5;
}

/** McNemar 精确检验（配对：同一场景在两组里的命中与否） */
function binomTwoSided(b, c) {
  const N = b + c;
  if (!N) return 1;
  const C = (nn, k) => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (nn - k + i)) / i;
    return r;
  };
  const k = Math.min(b, c);
  let cum = 0;
  let all = 0;
  for (let i = 0; i <= N; i++) {
    const p = C(N, i);
    all += p;
    if (i <= k) cum += p;
  }
  return Math.min(1, (2 * cum) / all);
}

/**
 * 两组之间按 **trial** 配对的翻转数（同一场景 × 同一遍 = 一对）。
 *
 * 第一版按**场景聚合**（同一场景多遍里过半命中记为 1），那会把"这一遍成了、
 * 那遍没成"抹平：23 号实测 B 51/56 vs S 56/56，按场景聚合是 0 翻转、p = 1，
 * 按 trial 配对是 5 例改善、0 例退步、p = 0.0625。**同一个数据集，两种口径给出
 * "完全无效"和"边缘有效"** —— 聚合会让配对设计白做，所以这里必须按 trial。
 */
function pairs(g1, g2, field = 'hit') {
  const collect = (g) => {
    const m = new Map();
    for (const r of rows) {
      if (r.group !== g || r.error) continue;
      m.set(`${r.scenario}#${r.rep}`, r);
    }
    return m;
  };
  const A = collect(g1);
  const B = collect(g2);
  let up = 0;
  let down = 0;
  const list = [];
  for (const [k, a] of A) {
    const b = B.get(k);
    if (!b) continue;
    if (!a[field] && b[field]) { up += 1; list.push(`${k} ${g1}✗→${g2}✓`); }
    if (a[field] && !b[field]) { down += 1; list.push(`${k} ${g1}✓→${g2}✗`); }
  }
  return { up, down, p: binomTwoSided(up, down), list };
}

const pad = (s, w) => String(s).padEnd(w);
const pct = (x) => `${(x * 100).toFixed(0)}%`;
const avgOf = (g, f) => {
  const xs = byGroup(g);
  return xs.length ? (xs.reduce((s, r) => s + (r[f] ?? 0), 0) / xs.length).toFixed(1) : '0';
};
const avgLen = (g) => {
  const xs = byGroup(g);
  return xs.length ? Math.round(xs.reduce((s, r) => s + r.chars, 0) / xs.length) : 0;
};
const W = 16;
const CW = 15;

const rowsSpec = [
  ['补全率（主）', (g) => pct(rate(g, (r) => r.hit)), '没出口的信息点在回答里'],
  ['旁证命中', (g) => pct(rate(g, (r) => r.softHit)), '只给同义说法（不给主分）'],
  ['重讲已说部分', (g) => pct(rate(g, (r) => r.repeat)), '逐字复述已出口那半句（该低）'],
  ['把打断说出来', (g) => pct(rate(g, (r) => r.meta)), '「刚说到一半你就插话了」'],
  ['怪玩家没在听', (g) => pct(rate(g, (r) => r.blame)), '「刚说过就忘」「根本没听」（该低）'],
  ['指责对方插话', (g) => pct(rate(g, (r) => r.accuse)), '「你就插嘴」「被你截了」（硬规则禁的）'],
  ['逐字复用(最长)', (g) => avgOf(g, 'verbatim'), '答案里最长一段来自原句后半段（字）'],
  ['计划合法率', (g) => pct(rate(g, (r) => r.valid)), '注入不该把输出搞坏'],
  ['平均字数', (g) => String(avgLen(g)), '补话会不会变成啰嗦'],
];

const line = (a, b, c, d) => `${pad(a, W)}${b}${c}${d}`;
const head = `${pad('', W)}${GROUPS.map((g) => pad(GROUP_LABEL[g], CW)).join('')}说明`;
const rule = '─'.repeat(W + CW * GROUPS.length + 30);

console.log(`\n${rule}`);
console.log(head);
console.log(rule);
for (const [name, fn, note] of rowsSpec) {
  const cells = GROUPS.map((g) => pad(fn(g), CW)).join('');
  console.log(line(name, cells, note, ''));
}
console.log(rule);

/* 配对：第一组 vs 最后一组（两组时就是那两组） */
const g1 = GROUPS[0];
const g2 = GROUPS[GROUPS.length - 1];
const hp = pairs(g1, g2, 'hit');
const bp = pairs(g1, g2, 'blame');
console.log(
  `配对命中（按 trial）：${hp.up} 例改善、${hp.down} 例退步，McNemar 双侧 p = ${hp.p.toFixed(3)}` +
    `（${selected.length} 场景 × ${REPEATS} 遍 = ${selected.length * REPEATS} 对）`,
);
console.log(
  `配对怪玩家：${g1}✗→${g2}✓（不再怪）${bp.up} 例，反向 ${bp.down} 例，p = ${bp.p.toFixed(3)}`,
);
if (GROUPS.includes('H') && GROUPS.includes('L')) {
  for (const fld of ['accuse', 'blame', 'meta', 'hit']) {
    const pp = pairs('L', 'H', fld);
    console.log(
      `软→硬 ${fld.padEnd(6)}：${pp.up}↑${pp.down}↓  p=${pp.p.toFixed(3)}`,
    );
  }
}
if (GROUPS.includes('S') && GROUPS.includes('T')) {
  const hp2 = pairs('S', 'T', 'hit');
  const bp2 = pairs('S', 'T', 'blame');
  const mp2 = pairs('S', 'T', 'meta');
  console.log(
    `只给 head 的代价/收益（S vs T）：命中 ${hp2.up}↑/${hp2.down}↓ p=${hp2.p.toFixed(3)}；` +
      `把打断说出 ${mp2.up}↑/${mp2.down}↓ p=${mp2.p.toFixed(3)}；怪玩家 ${bp2.up}↑/${bp2.down}↓ p=${bp2.p.toFixed(3)}`,
  );
}

/* 逐场景明细：人评靠这张表。每组一列命中数，再逐条列出回答。 */
console.log('\n逐场景（每组命中数；下面是每组的回答节选）');
for (const sc of selected) {
  const cnt = (g) => {
    const xs = rows.filter((r) => r.scenario === sc.id && r.group === g && !r.error);
    return `${xs.filter((r) => r.hit).length}/${xs.length}`;
  };
  console.log(`\n  ${sc.id.padEnd(12)} ${GROUPS.map((g) => `${g}:${cnt(g)}`).join('  ')}`);
  for (const g of GROUPS) {
    for (const r of rows.filter((x) => x.scenario === sc.id && x.group === g && !x.error)) {
      console.log(`    ${g}: ${r.answer.replace(/\n/g, ' ').slice(0, 76)}`);
    }
  }
}

/* ─────────── 落盘 ─────────── */
const outDir = path.resolve(WEB_ROOT, '../research/soak');
await fs.mkdir(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const report = {
  at: new Date().toISOString(),
  model: cfg.model,
  repeats: REPEATS,
  scenarios: selected.map((s) => ({ id: s.id, prev: s.prev, cutAt: s.cutAt, player: s.player, keys: s.keys })),
  groups: GROUPS,
  stats: {
    ...Object.fromEntries(
      GROUPS.map((g) => [
        g,
        {
          hit: rate(g, (r) => r.hit),
          soft: rate(g, (r) => r.softHit),
          repeat: rate(g, (r) => r.repeat),
          meta: rate(g, (r) => r.meta),
          blame: rate(g, (r) => r.blame),
          accuse: rate(g, (r) => r.accuse),
          valid: rate(g, (r) => r.valid),
          avgChars: avgLen(g),
          verbatim: +avgOf(g, 'verbatim'),
        },
      ]),
    ),
    mcnemar: { from: g1, to: g2, up: hp.up, down: hp.down, p: +hp.p.toFixed(4), flips: hp.list },
    blamePair: { from: g1, to: g2, up: bp.up, down: bp.down, p: +bp.p.toFixed(4) },
  },
  rows,
};
await fs.writeFile(path.join(outDir, `cut-ab-${stamp}.json`), JSON.stringify(report, null, 2));
console.log(`\n报告：research/soak/cut-ab-${stamp}.json`);

/* 结论只陈述事实，不替用户下"好/不好"的判断 */
if (hp.up === 0 && hp.down === 0) {
  console.log(`\n补全率两组完全一致（${selected.length} 个场景无一翻转）—— 这一版对这一项没有增量。`);
} else if (hp.up > hp.down && hp.p < 0.1) {
  console.log(`\n方向上补得更多：${hp.up} 个场景翻转，p=${hp.p.toFixed(3)}。`);
} else if (hp.down > hp.up) {
  console.log(`\n反而更少：${hp.down} 个场景从补变不补。要看具体是哪几条。`);
} else {
  console.log(`\n翻转 ${hp.up}/${hp.down}，p=${hp.p.toFixed(3)}：样本不足以下结论。`);
}
if (bp.down > 0 && bp.p < 0.1) {
  console.log(`怪玩家的场景少 ${bp.down} 个（p=${bp.p.toFixed(3)}）。`);
}
