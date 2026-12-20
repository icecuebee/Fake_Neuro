/**
 * 把「她自己的身体此刻在做什么」翻成给大脑的一句话
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要它（闭环里缺的那一段）
 * ══════════════════════════════════════════════════════════════
 * 到 2026-12-09 为止，感知那一侧是通的：她看得见玩家在哪、在做什么，
 * 这些都进 prompt（presence / gesture）。**但她看不见自己** ——
 * `player` 把动作推给 rig 之后就再也不回头看一眼，LLM 每一轮都是
 * 从"我刚站起来"开始重新想，对自己身上正在发生什么完全无感。
 *
 * 三个能观察到的后果：
 *   ① 每一轮都做同一个动作。没有自己身体的记忆，`tilt_right` 会连着
 *      出现四五轮 —— 人不会这样，这是"卡住了"的观感。
 *   ② 上一轮的计划被打断（玩家连发两句）时，她以为演完了。
 *   ③ 新动作从"静止"假设出发，实际接的是一个还没收的姿势。
 *
 * 这一段就是把 player 的状态回灌进 prompt。它**不是**给她的观测，
 * 是她自己的本体感觉（proprioception）—— 和"看见玩家"是两回事，
 * 所以单独一节、单独一套规矩。
 *
 * ══════════════════════════════════════════════════════════════
 * 三条不许越的线
 * ══════════════════════════════════════════════════════════════
 *  1. **不许变成台词**。最容易坏的版本是她开口说「我刚才偏了下头」。
 *     人不会播报自己的姿势，这条靠 SELF_RULES 第 2 条挡。
 *  2. **不许把"身体被占了"读成"这轮不用动"**。回灌是背景，不是
 *     免做理由；该点头时还得点头（SELF_RULES 第 3 条）。
 *  3. **不许拿它冒充感知**。「我知道我手在腰际」≠「我看见他在挥手」。
 *     这一节的措辞里不出现"看见/看见你"这类词。
 *
 * 没有身体状态时返回 null —— 第一回合、以及所有不驱动身体的脚本，
 * system prompt 和 user 消息逐字不变（和 presence / gesture 同一个契约）。
 */

import { BODY_NAMES } from '../plan/body.js';
import { GESTURES } from '../compile/gestures.js';

/** 上限。这三条都是为了不让这一节把 prompt 撑起来 */
export const SELF = Object.freeze({
  /** 上一轮的动作超过这个年纪就不再提（提了只是噪声，她也不会拿它说话） */
  ttlSec: 12,
  /** 一行里最多点几个动作名 */
  maxTokens: 3,
  /** 单行硬上限（自检会验） */
  maxLineChars: 150,
});

/**
 * 注入 system prompt 的规矩。只在**真有身体状态**时才出现。
 *
 * 第 3 条写得最长，因为它是这一节唯一会**降低**表现力的地方：
 * 回灌的副作用是她可能开始"避免重复"，于是该点头的时候不点头。
 * 这条明确说：意思优先，重复只是别原样再来一遍同一组。
 */
export const SELF_RULES = Object.freeze([
  '这一节讲的是**你自己**身上正在发生什么，不是对方的观测：别把它读成「他刚才做了什么」。',
  '别复述它，也别说「我刚才偏了下头」这种话 —— 人不会播报自己的姿势，把它当成你已经知道的背景。',
  '身体上有动作不等于这一轮不用动，也不要为了不重复而该点头时不点头：要表达的意思优先，只是别把同一组动作原样再来一遍。',
  '标着「被打断 / 只演到」的动作对方只看到开头，别当成已经表达完整，必要时接着说。',
  '新动作是从身体当前这个姿势接上去的，不要假设自己还站着不动。',
]);

/* ══════════════════════════════════════════════════════════════
 * 台词被打断：她自己知道"话没说完"
 * ══════════════════════════════════════════════════════════════
 * 上一个版本只有**动作**的回灌（`selfLine`）。玩家插话把台词掐掉时，
 * 她知道"动作只演到一半"，却不知道自己那句话没说完 —— 于是下一轮会
 * 从"上一句已经交代完了"出发回答，把没说的信息永远丢掉。
 *
 * 这一节补的就是那一半：一句事实（说到第几 / 共几字、原句是什么）+
 * 三条规矩（补完、别重说、别道歉播报）。
 */
export const CUT = Object.freeze({
  /** 超过这个年纪就不再提：8 秒后还在讲"上一句没说完"就不像人了 */
  ttlSec: 8,
  /** 原句最多引多少字（再长就截断，prompt 不是存档）—— 只用于"没有边界"的旧形态 */
  maxQuoteChars: 40,
  /** 「对方听到的那半句」最多引多少字。超了保留**靠近边界**的尾部（那才是接头的地方） */
  maxHearChars: 28,
  /** 「对方没听到的那半句」最多引多少字。超了截掉尾部 */
  maxTailChars: 32,
  /**
   * 要不要把**没听到的那段**也递给她。
   *
   * 默认 `false`：只给"对方听到的「…」"，剩下的让她从 memory 取（那边有整句全文，
   * 22 号量过）。理由见 24 号文档：把 tail 递过去，她会照着念（逐字复用 6.5 → 8.1 字），
   * 而且边界越具体越容易招一句"刚才说到一半你就插嘴"（播报 3.6% → 16.1%）。
   *
   * 留这个开关是因为"给不给 tail"是个可测的产品选择，A/B 需要能造对照组；
   * cut 记录里的 `showUnsaid` 可以逐条覆盖（同一份数据、同一轮跑，配对比较）。
   */
  showUnsaid: false,
  /** 整行硬上限（自检会验） */
  maxLineChars: 120,
  /** 少于这么多字被打断就不算"有信息没说完"（"嗯""好"被掐掉不值得提） */
  minChars: 4,
});

/**
 * 只在**玩家插话**打断时才注入。手动打断 / 反射抢（本版没有）是调试或内部事件，
 *  把它们说成"对方插了你一句"是在骗模型。
 *
 * 第三条在 25 号改硬了。原来只写了"不要播报它（别说「不好意思我刚才被打断了」）"，
 * 挡的是**道歉**，没挡**指摘** —— 而实测跑出来的正是指摘（24 号：8/84）：
 *
 *   刚说完就忘，你这耳朵是摆设。
 *   刚才那半句你压根没往心里去吧。
 *   刚说到一半就被你截了。
 *
 * 这几句比道歉更糟：道歉是把自己放低，指摘是把对方按低。所以第三条拆成两条：
 * 一条划出"可以说什么"（中性自述），一条把"评价对方"和"说成因果"明确禁掉。
 */
export const CUT_RULES = Object.freeze([
  '这一节讲的是你**上一句话**：它说到一半就被对方插话打断了，跟身上动作是不是演完不是一回事。',
  '如果那句话里还有对方需要的信息，就用一两句把没说完的补上；「对方只听到」之前的部分不要从头重讲。',
  /* 这一条试过三版（25 号文档）：
   *   ① 正面许可 + 禁语例句 → 指摘归零，但 84.5% 的回答都拿那句许可当口头禅；
   *   ② 只写抽象禁令（"不要评价对方"）→ 几乎无效（blame 3→2，accuse 反而 2→5）；
   *   ③ 只留**禁语例句**、不给任何正面句式 → 这一版。
   * 结论：模型靠例句学"什么不能说"，也靠例句学"什么可以说" —— 所以只给前者。 */
  '不要评价对方：不说「你没在听」「刚说完就忘」，也不说「你就插嘴」「被你截了」—— 那些是在怪他。',
  '不必为被打断道歉（别说「不好意思我刚才被打断了」）—— 对方插话是常事，补完就接他那句。',
]);

/**
 * 25 号之前的旧三条。只留作 A/B 对照 —— 产品不再用它，
 * 但"改硬到底有没有用"必须能和改之前比，而跨轮拿历史数据比不算数（模型侧会漂）。
 */
export const CUT_RULES_SOFT = Object.freeze([
  '这一节讲的是你**上一句话**：它说到一半就被对方插话打断了，跟身上动作是不是演完不是一回事。',
  '如果那句话里还有对方需要的信息，就用一两句把没说完的补上；「对方只听到」之前的部分不要从头重讲。',
  '不必为被打断道歉，也不要播报它（别说「不好意思我刚才被打断了」）—— 对方插话是常事，补完就接他那句。',
]);

/**
 * 这一轮该用哪套规矩。
 * @param {object|null} cut
 * @returns {readonly string[]}
 */
export function cutRules(cut) {
  return cut?.looseRules ? CUT_RULES_SOFT : CUT_RULES;
}

/**
 * 渲染「上一句没说完」那一行。
 * @param {object|null} cut `interrupt.last()`：
 *        `{reason, text, spokenMs, charsSpoken, totalChars, agoSec}`
 * @returns {string|null} null = 这一轮不注入
 */
export function cutLine(cut) {
  if (!cut) return null;
  // 只有玩家插话才算"对话事件"；manual/reflex 不注入（见 CUT_RULES 上方注释）
  if (cut.reason !== 'player') return null;

  const text = String(cut.text ?? '');
  const total = Number.isFinite(cut.totalChars) && cut.totalChars > 0 ? cut.totalChars : text.length;
  const spoken = Math.max(0, Math.min(total, sec(cut.charsSpoken)));
  if (!text || total < CUT.minChars) return null;
  if (sec(cut.agoSec) > CUT.ttlSec) return null;

  const age = sec(cut.agoSec) >= 3 ? `（约 ${sec(cut.agoSec).toFixed(0)} 秒前）` : '';

  /* 边界只在**真拿到了** `heard` 时才用。
   *
   * `heard` 由 `play/lipsync.progress()` 切（它同时握着 text 与出口位置，且知道
   * 星形平面字符占两个单元），`interrupt` 存进 lastCut。selfState 不自己切 ——
   * 措辞层重新算一遍"第 N 个字是哪个字"就是第二个真相来源，迟早不一致。
   *
   * 没有 `heard` 的记录（旧日志、手写的自检样本）退回"第几个字"，措辞与 21 号一致 ——
   * 这一节不能因为缺一个可选字段就整段消失。 */
  const heard = typeof cut.heard === 'string' ? cut.heard : null;
  if (heard !== null && heard.length === spoken) {
    /* ① 一个字都没出口（只有引擎的 pre-roll 就挨了插话）。
     * 这一条以前不存在：旧措辞会说"说到 0 / 21 个字就停了，对方没听到后面"，
     * 读起来像"对方还是听到了一点"。 */
    if (spoken === 0) {
      return (
        `你上一句话刚开口就被对方插话了${age}：一个字都还没出口，` +
        `原句是「${quoteOf(text)}」。对方什么都没听到。`
      );
    }
    /* ② 整句都出口了（打断落在句尾那截静音里）。
     * 以前这也是错的：旧措辞最高档只到"快说完了"，到 100% 时仍然说"对方没听到后面"——
     * 那是假话。她会跑去补一句对方其实全听见的话，反而显得没在听。 */
    if (spoken >= total) {
      return (
        `你上一句话其实说完了${age}（${total} 个字都出口了），` +
        '对方是在你话音刚落下时插的话。'
      );
    }
    /* ③ 精确边界：只说"对方听到的是哪几个字"。
     *
     * 默认**不**把没听到的那段递过去（`showUnsaid`）。剩下的内容在 memory 里
     * （`remember()` 记整句全文），她取得到；递过去反而会被照着念 ——
     * 24 号实测：给了 tail，逐字复用 6.5 → 8.1 字，把打断说出口 3.6% → 16.1%。 */
    const head = clampQuote(heard, CUT.maxHearChars, 'head');
    if (cut.showUnsaid ?? CUT.showUnsaid) {
      const tail = clampQuote(text.slice(heard.length), CUT.maxTailChars, 'tail');
      return `你上一句话被打断了${age}：对方只听到「${head}」，后面「${tail}」他没听到。`;
    }
    return `你上一句话被打断了${age}：对方只听到「${head}」，剩下的他没听到。`;
  }

  /* ④ 没有边界：只能给进度（21 号的措辞，保留） */
  const quote = quoteOf(text);
  const where =
    spoken / total >= 0.85
      ? `快说完了（${spoken} / ${total} 个字）`
      : `说到 ${spoken} / ${total} 个字就停了`;

  return `你上一句话被打断了${age}：${where}，原句是「${quote}」。对方没听到后面。`;
}

/** 引用时去掉原文末尾的标点 —— 引号外已经有「」。不处理就会出现「别迟到。」。 */
const trimEndPunct = (s) => s.replace(/[。．.！!？?]+$/u, '');

/** 引整句：超长截断并注明 */
function quoteOf(text) {
  return text.length > CUT.maxQuoteChars
    ? `${text.slice(0, CUT.maxQuoteChars)}…（后略）`
    : trimEndPunct(text);
}

/**
 * 引片段：超长时按方向截断，并注明略去多少。
 *
 * `head`（对方听到的那半句）保留**尾部** —— 紧贴边界的字才是"接到哪儿"的锚点，
 * 开头那几个字（"我今天"）略掉不影响她补话。
 * `tail`（没听到的那半句）保留**开头** —— 要补的正是紧接着边界的那一段。
 */
function clampQuote(s, max, side) {
  if (s.length <= max) return trimEndPunct(s);
  if (side === 'head') {
    const cut = s.slice(s.length - max);
    return `…（前 ${s.length - max} 字略）${cut}`;
  }
  return `${s.slice(0, max)}…（后 ${s.length - max} 字略）`;
}

/** 面板 / 日志一句话标签 */
export function describeCut(cut) {
  if (!cut) return '—';
  if (cut.reason !== 'player') return `（${cut.reason} 打断，不注入）`;
  const spoken = sec(cut.charsSpoken);
  const total = Number.isFinite(cut.totalChars) ? cut.totalChars : 0;
  const done = total > 0 && spoken >= total ? '（其实已说完）' : '';
  return `上一句被打断 ${spoken.toFixed(0)}/${total} 字${done} · ${sec(cut.agoSec).toFixed(1)}s 前`;
}

/**
 * token → 中文短名。
 *
 * 从 `GESTURES[token].desc` 里取「（」之前那段，**不另写一份表**：
 * 手写的名字迟早和词表脱节，然后 prompt 里会冒出词表里没有的动作。
 * desc 的写法是「点头（认同 / 打招呼）」，所以截出来正好是「点头」。
 */
function bodyName(token) {
  if (typeof token !== 'string' || !token.startsWith('body:')) return null;
  const part = token.slice(5);
  return Object.hasOwn(BODY_NAMES, part) ? BODY_NAMES[part] : null;
}

export function tokenCn(token) {
  if (bodyName(token)) return bodyName(token);
  const d = GESTURES[token]?.desc ?? '';
  const i = d.indexOf('（');
  const name = i > 0 ? d.slice(0, i) : d;
  return name || '动了一下';
}

function namesOf(tokens, max = SELF.maxTokens) {
  const out = [];
  for (const t of tokens ?? []) {
    if (!t || (!GESTURES[t] && !bodyName(t))) continue;
    const cn = tokenCn(t);
    if (!out.includes(cn)) out.push(cn);
    if (out.length >= max) break;
  }
  return out;
}

const sec = (n) => (Number.isFinite(n) ? Math.max(0, n) : 0);

/**
 * 渲染成一行中文。
 *
 * @param {object|null} s
 *   `player.state`，形状见 play/player.js：
 *   `{ playing, tokens, active, elapsedSec, durationSec, source,
 *      last: { tokens, outcome:'finished'|'cut', playedSec, durationSec, agoSec } }`
 * @returns {string|null} null = 本轮不注入身体状态
 */
export function selfLine(s) {
  if (!s) return null;

  /* ── 此刻还在演 ──
   * 这一支最常见：LLM 要两秒，上一轮的动作通常还没收。
   *
   * 关键的一点是**要提前说它会被打断**，不能等它真被掐了再说。
   * 原因是时序：prompt 在提交那一刻定格，而"被顶掉"发生在两秒后
   * 新计划起播的时候 —— 等玩家看到「被打断」这条记录，已经是下一轮了。
   * 所以这里说「会被顶掉，剩下那部分对方看不到」，是唯一来得及的说法。
   *
   * 只说「新动作会从它接上去」是不够的：`player.play` 虽然会把旧姿势
   * 用 220 ms 释放掉（看起来是软的），但**后半段动作观众确实没看到**。
   * 这正是她需要知道的那件事 —— 因为她可能要在台词里把它说完。
   */
  const p = s.playing ? s : null;
  if (p && sec(p.durationSec) > 0.05) {
    const cn = namesOf(p.tokens);
    if (!cn.length) return null;
    const left = sec(p.durationSec) - sec(p.elapsedSec);
    const prog = `${sec(p.elapsedSec).toFixed(1)} / ${sec(p.durationSec).toFixed(1)} 秒`;
    const from = p.source === 'reflex' || p.source === 'recall'
      ? '那是你先前的反应，不是你这一轮想好的；'
      : '';
    const tail = left > 0.15
      ? '这一轮的新动作会把它顶掉，剩下的对方看不到'
      : '它快收尾了';
    return `你此刻身体上还在做：${cn.join('、')}（做到 ${prog}）。${from}${tail}。`;
  }

  /* ── 上一轮做完了 / 被打断 ── */
  const l = s.last;
  if (!l || !(sec(l.agoSec) <= SELF.ttlSec)) return null;
  const cn = namesOf(l.tokens);
  if (!cn.length) return null;

  if (l.outcome === 'cut') {
    const played = sec(l.playedSec).toFixed(1);
    const dur = sec(l.durationSec).toFixed(1);
    return `你上一轮的动作被打断了：${cn.join('、')} 只演到 ${played} / ${dur} 秒，对方只看到开头。`;
  }

  const ago = sec(l.agoSec) < 1 ? '刚刚' : `约 ${sec(l.agoSec).toFixed(1)} 秒前`;
  return `你上一轮（${ago}）身体上做过：${cn.join('、')}，已经做完了。`;
}

/** 面板 / 日志的一句话标签 */
export function describeSelf(s) {
  if (!s) return '—';
  if (s.playing) {
    const cn = namesOf(s.tokens);
    return cn.length
      ? `在做 ${cn.join('+')} · ${sec(s.elapsedSec).toFixed(1)}/${sec(s.durationSec).toFixed(1)}s`
      : '在做动作';
  }
  if (s.last) {
    const cn = namesOf(s.last.tokens);
    const tail = s.last.outcome === 'cut' ? '被打断' : '已完成';
    return cn.length ? `上一轮 ${cn.join('+')} · ${tail} · ${sec(s.last.agoSec).toFixed(1)}s 前` : `上一轮 ${tail}`;
  }
  return '静止';
}

/** 自检用：把所有可能生成的措辞列出来，检查漏词 / 超长 */
export function allSelfLines() {
  const out = [];

  /* 台词被打断的形态。三轴：有没有边界（heard）/ 出口到哪儿 / 年纪。
   * 少了哪一轴，自检就会漏掉那一档的措辞（19 号那样"某个韵母整批掉进兜底"
   * 的错，在措辞层就是"某个边界整批说错话"）。 */
  const SHORT = '你今天看起来有点累，是不是没睡好要不要先坐一会儿再说';
  const LONG = '上次你说想换工作那件事，我后来又想了想，其实你手上那个项目要是能撑到年底，年终奖就稳了';
  for (const reason of ['player', 'manual']) {
    for (const base of [SHORT, LONG]) {
      for (const [spoken, ago] of [[0, 0.4], [3, 0.2], [7, 1.1], [base.length - 1, 2.4], [base.length, 0.6]]) {
        for (const withHeard of [true, false]) {
          for (const showUnsaid of [false, true]) {
            const line = cutLine({
              reason,
              text: base,
              charsSpoken: spoken,
              totalChars: base.length,
              agoSec: ago,
              ...(withHeard ? { heard: base.slice(0, spoken), showUnsaid } : {}),
            });
            if (line) out.push(line);
          }
        }
      }
    }
  }
  const tokenSets = [[], ['nod'], ['tilt_right', 'lean_back'], ['palm_up', 'hands_clasp', 'look_away', 'nod']];
  for (const tokens of tokenSets) {
    // 正在演
    for (const source of ['dialogue', 'reflex', 'recall']) {
      for (const [e, d] of [[0, 1.4], [1.4, 1.4], [0.6, 2.2]]) {
        const line = selfLine({
          playing: true, tokens, active: tokens, elapsedSec: e, durationSec: d, source,
        });
        if (line) out.push(line);
      }
    }
    // 上一轮
    for (const outcome of ['finished', 'cut']) {
      for (const agoSec of [0.2, 3.2, 40]) {
        const line = selfLine({
          playing: false, tokens, active: [],
          last: { tokens, outcome, playedSec: 0.5, durationSec: 1.6, agoSec },
        });
        if (line) out.push(line);
      }
    }
  }
  return [...new Set(out)];
}

/** 台词里不许出现内部 token / 英文档位。返回问题数组，空 = 通过 */
export function selfVocabIssues(lines = allSelfLines()) {
  const banned = [
    ...Object.keys(GESTURES),
    'playing', 'active', 'source', 'outcome', 'cut', 'finished',
    'elapsedSec', 'durationSec', 'dialogue', 'reflex', 'recall', 'null', 'undefined',
  ];
  const re = new RegExp(`\\b(${banned.join('|')})\\b`, 'i');
  const out = [];
  for (const l of lines) {
    if (re.test(l)) out.push(`含内部 token：${l}`);
    if (l.length > SELF.maxLineChars) out.push(`超过 ${SELF.maxLineChars} 字：${l}`);
  }
  return out;
}
