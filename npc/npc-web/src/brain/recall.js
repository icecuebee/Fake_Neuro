/**
 * 回想：把「她记得刚才的事」变成台词和动作（大脑侧）
 *
 * ══════════════════════════════════════════════════════════════
 * 这是 §12 里留的那条「另一条通道」
 * ══════════════════════════════════════════════════════════════
 * brain/reflex.js 顶部写着：「将来要做『思考过后的评价』，那是 S3 的
 * 另一条通道，不要塞进这里」。反射是 L1（你挥手他抬手，没有组织语言的
 * 时间）；回想是**事后**把一段时间里攒下的印象说出来，两者不该共用模板。
 * 所以这里独立成文件，但产物形状完全一致：一个合法的 plan。
 *
 * ══════════════════════════════════════════════════════════════
 * 大脑不在引擎里
 * ══════════════════════════════════════════════════════════════
 * 引擎（main.js）只决定**什么时候**触发，play/recallTrigger.js 决定边沿和
 * 冷却；说什么、做什么的唯一出处是这里。台词库里没有任何 `wave` /
 * `out_of_fov` 这类内部 token —— §12 的契约在 S3 继续生效。
 *
 * ══════════════════════════════════════════════════════════════
 * 「记忆 + 不确定」必须同时成立
 * ══════════════════════════════════════════════════════════════
 * 规划里最像人的一刻是她回来问「你刚才是挥手吗」。这句话要是说成
 * 「你刚才挥手了」，整套具身测试就假了 —— 她当时根本没看清。
 * 所以：
 *   · confidence >= 0.55 → 可以说出具体动作，但**仍是疑问句**（吧？/是不是）
 *   · confidence <  0.55 → 只说「在比划什么」，不点名动作
 *   · 两种情况都明说「没瞧清 / 没瞧见」，把不确定的来源交代出来
 *   · 纯视野外（kind=returned）**永远不提具体动作**
 *
 * confidence 由 memory.js 按 gate 的 `exp(-离开秒数 / tau)` 算出，
 * 不是这里拍脑袋定档 —— 走开越久，她越不敢认，台词自动降级。
 */

import { ACTION_CN, MEMORY } from './memory.js';
import { GESTURE_TOKENS } from '../compile/gestures.js';
import { EMOTIONS } from '../compile/emotions.js';

export const RECALL_KIND = Object.freeze({
  RETURNED: 'returned',
  GLIMPSE: 'glimpse',
});

/**
 * 动作组合刻意沿用 reflex.js 已验证过的形状：
 * head 通道一个 + arms 通道一个，错开 t0，不会触发 validatePlan 的
 * 「同通道时间重叠」warning。回想每几秒可能触发一次，一条 warning
 * 会被放大成常态故障，所以不在这里炫技加动作。
 */
const TEMPLATES = Object.freeze({
  [RECALL_KIND.RETURNED]: {
    lines: [
      '……刚那阵没瞧见你，这会儿又回来了。',
      '刚才走开了？我又没瞧见你去哪。',
    ],
    acts: [
      { t0: 0, sem: 'tilt_left', amp: 'medium' },
      { t0: 0.55, sem: 'palm_up', amp: 'small' },
    ],
    emo: ['skeptical', 0.5],
    want: ['注意到你离开过', '现在才看见'],
    intent: '刚才有一阵没看见对方，现在重新看见，随口提一句',
    /* 全程看玩家，**不能**学 S2.5 MISSED_LATE 的 `gaze:'away'`。
     *
     * rig.apply 的 `switch (p.gaze)` 会改写 `desired`，而 `desired` 同时是
     * ① 头颈跟踪的目标点 ② lookTarget。回想一旦把头拨向别处，
     * 「视野跟着头走」就会把玩家推出检测锥：`circle:check` 从 210° 走到
     * 270° 时头还朝右 +24°，相对角 −114° > 90° → 判 out_of_fov →
     * 意愿掉到 46% → 头更回不来，自激卡死（真浏览器稳定复现）。
     *
     * 语义上也该如此：事后回想时她已经在看着你了，不需要「往别处找一下」；
     * 那个动作属于 S2.5 的即时补话，不属于 S3。 */
    gaze: [{ t0: 0, dur: 2.0, target: 'player' }],
  },
  [RECALL_KIND.GLIMPSE]: {
    // 点名动作的版本由 makeLines() 按 sem 生成；这里只放「不敢认」的兜底
    lines: [
      '刚才你是不是在比划什么？我没瞧见，不敢认。',
      '……刚那边动了一下？没瞧清，不确定。',
    ],
    acts: [
      { t0: 0, sem: 'tilt_right', amp: 'medium' },
      { t0: 0.55, sem: 'palm_up', amp: 'small' },
    ],
    emo: ['thinking', 0.65],
    want: ['记得瞥到一点', '但没把握'],
    intent: '刚才只瞥到半个动作，现在重新看见，用疑问句确认一下',
    gaze: [{ t0: 0, dur: 2.0, target: 'player' }],
  },
});

/** 自检用：模板里出现过的所有动作 token */
export const RECALL_TOKENS = Object.freeze(
  [...new Set(Object.values(TEMPLATES).flatMap((t) => t.acts.map((a) => a.sem)))],
);

/** 面板 / 事件滚动条用的一句话标签 */
export function describeRecall(recall) {
  if (!recall) return '—';
  switch (recall.kind) {
    case RECALL_KIND.RETURNED:
      return `想起你刚才走开 · ${recall.awaySec?.toFixed?.(1) ?? '—'}s`;
    case RECALL_KIND.GLIMPSE:
      return `没看清「${ACTION_CN[recall.sem] ?? '那个动作'}」· 在确认`;
    default:
      return '—';
  }
}

/**
 * 把一次回想决策展开成**可直接编译的计划**（和 reactionPlan 同形状）。
 *
 * @param {{kind:string, sem?:string|null, confidence?:number,
 *          awaySec?:number, visibility?:string|null, heard?:boolean}} recall
 *        memory.takeRecall() / recallTrigger.update() 的产出，只有离散类别
 * @param {number} [turnId] 回想不占用对话回合，固定 0
 * @param {() => number} [rand]
 * @returns {{plan:object, label:string, text:string, kind:string}}
 */
export function recallPlan(recall, turnId = 0, rand = Math.random) {
  const kind = recall?.kind === RECALL_KIND.GLIMPSE
    ? RECALL_KIND.GLIMPSE
    : RECALL_KIND.RETURNED;
  const tpl = TEMPLATES[kind];
  const conf = Number.isFinite(recall?.confidence) ? recall.confidence : 1;
  const cn = ACTION_CN[recall?.sem] ?? null;

  let lines = tpl.lines;
  // 只有「确实瞥到过 + 把握够」才敢点名动作，而且必须是疑问句。
  // 把握不足时退回「在比划什么」，绝不硬猜。
  if (kind === RECALL_KIND.GLIMPSE && cn && conf >= MEMORY.uncertainBelow) {
    lines = [
      `你刚才是……在${cn}吧？我没瞧清。`,
      `刚才在${cn}？我没瞧清，不敢认。`,
    ];
  }

  const idx = Math.min(lines.length - 1, Math.floor((rand() || 0) * lines.length));
  const text = lines[idx];
  const [emotion, intensity] = tpl.emo;

  const plan = {
    turn_id: Number.isInteger(turnId) && turnId >= 0 ? turnId : 0,
    intent: tpl.intent,
    self_check: { want_to_convey: [...tpl.want] },
    utterance: {
      text,
      prosody: {
        rate: 0.95 + intensity * 0.06,
        pitch_shift: (intensity - 0.5) * 0.12,
        volume: 0.88,
      },
    },
    // 不写 ch / dur：让 validatePlan 从词表填，永远不会和 GESTURES 脱节
    timeline: tpl.acts.map((a) => ({ ...a })),
    gaze: tpl.gaze.map((g) => ({ ...g })),
    expression: [{ t0: 0, dur: 1.8, emotion, intensity }],
    locomotion: null,
  };

  // 用**归一化后的** kind 生成标签：遇到不认识的类别时不能返回「—」，
  // 那样面板和日志会失去这一条记录，排查时根本看不出她开口了。
  return { plan, label: describeRecall({ ...recall, kind }), text, kind };
}

/** 自检用：模板里的动作 / 情绪 token 是否都在词表里 */
export function recallVocabIssues() {
  const issues = [];
  for (const sem of RECALL_TOKENS) {
    if (!GESTURE_TOKENS.includes(sem)) issues.push(`动作 token 不在词表：${sem}`);
  }
  for (const tpl of Object.values(TEMPLATES)) {
    if (!EMOTIONS[tpl.emo[0]]) issues.push(`情绪 token 不在词表：${tpl.emo[0]}`);
    for (const a of tpl.acts) {
      if (!GESTURE_TOKENS.includes(a.sem)) issues.push(`acts 引用了不存在的动作：${a.sem}`);
    }
  }
  return issues;
}
