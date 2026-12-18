/**
 * 感知反射的「台词 + 动作」模板库（大脑侧）
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么是「反射」，不经过 brain.think()
 * ══════════════════════════════════════════════════════════════
 * 你朝一个人挥手，他抬手回一下 —— 这中间没有「组织语言」的时间。
 * 它是 L1 的反射，和眨眼、听见动静转头（play/attention.js）同级，
 * 要求确定、快（<100ms）、可验证。LLM 模式下 brain.think() 要几秒，
 * 等它想完，你的手早就放下了，回声也就没有意义了。
 *
 * 所以这一层**不调用** mock / LLM，两条模式共用同一套反射。
 * 将来要做「思考过后的评价」（比如她事后评论你这一串动作），
 * 那是 S3 的另一条通道，不要塞进这里。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么放在 brain/ 而不是 main.js
 * ══════════════════════════════════════════════════════════════
 * 硬约束「大脑不在引擎里」：引擎可以决定**什么时候**触发一次反应，
 * 但**说什么、做什么**必须有唯一的出处，且不能散在主循环里。
 * 这里只产出和 mock.think() 同形状的合法 plan，一行引擎代码都不碰。
 * 主循环拿到之后走的是老链路：validatePlan → compilePlan → player → tts。
 *
 * ══════════════════════════════════════════════════════════════
 * 台词为什么都带「看见 / 瞧见」
 * ══════════════════════════════════════════════════════════════
 * 用户要的就是「不用翻面板也知道她看没看到」。所以每种结局必须
 * 在角色身上有**可区分**的表现：
 *   认出来了        → 回声动作 + 明说「看见了」
 *   在猜            → 偏头 + 「没太确定」
 *   看见但没看懂    → 摊手 + 「没看懂」
 *   刚才没看见      → 重新看见时补一句「我没瞧见」
 *   看不见（当下）  → **完全没有反应**（由 play/reaction.js 保证）
 *
 * 最后一条是整套具身契约里最要紧的：让她在看不见时说「我没看见」，
 * 等于她凭空知道了一件本不该知道的事。沉默才是正确答案。
 */

import { GESTURES, GESTURE_TOKENS } from '../compile/gestures.js';
import { EMOTIONS } from '../compile/emotions.js';

/** 反射的四种结局。第五种「没看见」不在这里 —— 它没有台词、没有动作 */
export const REFLEX_KIND = Object.freeze({
  RECOGNIZED: 'recognized',
  UNSURE: 'unsure',
  VAGUE: 'vague',
  MISSED_LATE: 'missed_late',
  /* ── 位置类（play/proximity.js 触发）──
   * 这三条**不出声**：位置变化是高频、低信息量的事件。每次有人靠近就
   * 说「你离我太近了」，那是赶人，不是反应。身体先动就够了。 */
  TOO_CLOSE: 'too_close',
  BACKED_AWAY: 'backed_away',
  BLOCKED: 'blocked',
});

/**
 * 回声表：她认出你做了什么，就用身体回一下同一个动作。
 *
 * 为什么用「镜像」而不是随便挑个高兴的动作：镜像本身就是证据 ——
 * 你挥手她也挥手，说明她看见的**就是**这个动作，不是随便动了一下。
 * 具身对等契约在画面上最直白的一种写法。
 *
 * 例外是 thumbs_up：persona 明写 avoid，她不会回竖拇指，改成摊手 + 偏头
 * （「给我比这个？」）。raise_hand 也不回声，改成指一下。
 */
const MIRROR = Object.freeze({
  shake: { lines: ['嗯，看见你摇头了。'], acts: [{ t0: 0, sem: 'nod', amp: 'small' }],
    emo: ['thinking', 0.55], want: ['接住异议'] },
  palm_up: { lines: ['看见你摊手了。'], acts: [{ t0: 0, sem: 'tilt_right', amp: 'small' }],
    emo: ['thinking', 0.5], want: ['等对方解释'] },
  hand_chest: { lines: ['看见你把手放在心口了。'], acts: [{ t0: 0, sem: 'nod', amp: 'small' }],
    emo: ['relaxed', 0.55], want: ['认真听'] },
  lean_forward: { lines: ['你靠过来了一点，我看见了。'], acts: [{ t0: 0, sem: 'tilt_left', amp: 'small' }],
    emo: ['thinking', 0.45], want: ['侧耳倾听'] },
  lean_back: { lines: ['看见了，我给你留点空间。'], acts: [{ t0: 0, sem: 'lean_back', amp: 'small' }],
    emo: ['relaxed', 0.5], want: ['留出空间'] },
  wave: {
    lines: ['……挥手呢，看见了。', '嗯，看见你挥手了。'],
    acts: [
      { t0: 0, sem: 'wave', amp: 'medium' },
      { t0: 0.45, sem: 'nod', amp: 'small' },
    ],
    emo: ['relaxed', 0.55],
    want: ['我看见了', '回个招呼'],
  },
  nod: {
    lines: ['点头我看见了，不用再点。', '嗯，看见了，收到。'],
    acts: [{ t0: 0, sem: 'nod', amp: 'large' }],
    emo: ['relaxed', 0.6],
    want: ['我看见了', '别重复了'],
  },
  thumbs_up: {
    lines: ['……竖拇指？看见了，行吧。', '这个我瞧见了。给我比这个？'],
    acts: [
      { t0: 0, sem: 'palm_up', amp: 'small' },
      { t0: 0.5, sem: 'tilt_left', amp: 'small' },
    ],
    emo: ['amused', 0.5],
    want: ['看见了', '有点好笑'],
  },
  raise_hand: {
    lines: ['举手？看见了，我又没点名。', '……手举那么高干嘛，看见了。'],
    acts: [
      { t0: 0, sem: 'point_forward', amp: 'small' },
      { t0: 0.45, sem: 'tilt_right', amp: 'small' },
    ],
    emo: ['skeptical', 0.5],
    want: ['看见了', '有点纳闷'],
  },
  shrug: {
    lines: ['耸肩我瞧见了。你也不知道啊。', '看见了，摊手是什么意思。'],
    acts: [
      { t0: 0, sem: 'shrug', amp: 'medium' },
      { t0: 0.5, sem: 'tilt_left', amp: 'small' },
    ],
    emo: ['relaxed', 0.55],
    want: ['看见了', '一起不知道'],
  },
});

/** 另外几种结局。它们也都有动作，只是不「回声」 */
const OTHERS = Object.freeze({
  [REFLEX_KIND.UNSURE]: {
    lines: ['……你刚比划的是什么，我没看太清。', '这个我看着有点像……没敢认。'],
    acts: [
      { t0: 0, sem: 'tilt_left', amp: 'medium' },
      { t0: 0.5, sem: 'palm_up', amp: 'small' },
    ],
    emo: ['thinking', 0.6],
    want: ['在看', '没把握'],
    intent: '看见了动作，但两个候选太像，不敢下结论',
  },
  [REFLEX_KIND.VAGUE]: {
    lines: ['……你刚动了一下？没看懂。', '动是动了，我没看出是什么。'],
    acts: [
      { t0: 0, sem: 'tilt_right', amp: 'medium' },
      { t0: 0.5, sem: 'palm_up', amp: 'small' },
    ],
    emo: ['confused', 0.6],
    want: ['注意到你在动', '没认出来'],
    intent: '看得见人在动，但认不出是哪个动作',
  },
  [REFLEX_KIND.MISSED_LATE]: {
    lines: ['……你刚才是不是动了？我没瞧见。', '这个我确实没看见。'],
    acts: [
      { t0: 0, sem: 'look_away', amp: 'small' },
      { t0: 1.05, sem: 'shrug', amp: 'small' },
    ],
    emo: ['confused', 0.45],
    want: ['现在才看见', '刚才不在视野里'],
    intent: '刚才没看见，现在重新看见，补一句「我没瞧见」',
    // 先往别处找一下，再转回来 —— 「刚才没看这边」在身体上也要成立
    gaze: [
      { t0: 0, dur: 0.8, target: 'away' },
      { t0: 0.8, dur: 1.4, target: 'player' },
    ],
  },

  /* ══════════════════════════════════════════════════════════════
   * 位置类三条：**不出声**
   * ══════════════════════════════════════════════════════════════
   * `lines: ['']` 是刻意的空串，不是漏写。走通到 `tts.speak('')` 会
   * 直接被 `!text.trim()` 挡掉（见 play/tts.js），气泡也不会显示
   * （`ui.showSpeech` 里 `hidden = !text`）。
   *
   * 为什么不出声，三条各自的理由不一样：
   *   太近了      说了就是"你离我远点"，像赶人。人只往后仰。
   *   退开了      对方在走，这时候说话会像在拦他。
   *   看不清      偏头换个角度就解决了，不值得用一句话占掉两秒。
   *
   * 这也是「反射表扩张」里唯一新增的能力：**只动身体不出声**。
   * 之前的八条全部是「动作 + 台词」绑定的 —— 因为它们的任务是
   * 回答"我看没看到"，那是必须用语言交付的信息。位置变化不一样，
   * 它本身就是可见的。
   */
  [REFLEX_KIND.TOO_CLOSE]: {
    lines: [''],
    silent: true,
    // 后仰 + 微微偏头：不是"躲"，是"被压到往后让一点"
    acts: [
      { t0: 0, sem: 'lean_back', amp: 'medium' },
      { t0: 0.42, sem: 'tilt_right', amp: 'small' },
    ],
    emo: ['surprised', 0.55],
    want: ['被贴得太近', '让开一点'],
    intent: '对方靠得太近，身体先往后让，不说话',
    /* 反射要**短促**：表情和注视都压到 1.2 s，整段 ~1.6 s。
     * 拉到 1.8 s 会让她维持一个"受惊表情"到对方都退开了还在演。 */
    exprDur: 1.2,
    // 视线不离人 —— 后仰但不躲，这一点和"害怕"要区分开
    gaze: [{ t0: 0, dur: 1.2, target: 'player' }],
  },

  [REFLEX_KIND.BACKED_AWAY]: {
    lines: [''],
    silent: true,
    // 前倾 + 抬头：跟着看，像"你要去哪儿"
    acts: [
      { t0: 0, sem: 'lean_forward', amp: 'small' },
      { t0: 0.45, sem: 'look_up', amp: 'small' },
    ],
    emo: ['thinking', 0.45],
    want: ['注意到你走开', '想跟上看'],
    intent: '对方退开了，身体前倾跟一下，不说话',
    exprDur: 1.2,
    gaze: [{ t0: 0, dur: 1.2, target: 'player' }],
  },

  [REFLEX_KIND.BLOCKED]: {
    lines: [''],
    silent: true,
    // 偏头 + 侧移重心：换个角度绕过挡在前面的东西
    acts: [
      { t0: 0, sem: 'tilt_left', amp: 'medium' },
      { t0: 0.5, sem: 'lean_left', amp: 'small' },
    ],
    emo: ['confused', 0.5],
    want: ['被挡住了', '换个角度看'],
    intent: '视野被挡掉一部分，偏头换个角度，不说话',
    exprDur: 1.2,
    gaze: [{ t0: 0, dur: 1.2, target: 'player' }],
  },
});

/** 词表自检时用：模板里出现的 sem 必须都在编译器认识的动作里 */
export const REFLEX_TOKENS = Object.freeze(
  [...new Set([
    ...Object.values(MIRROR).flatMap((m) => m.acts.map((a) => a.sem)),
    ...Object.values(OTHERS).flatMap((o) => o.acts.map((a) => a.sem)),
  ])],
);

/** 给面板 / 事件滚动条用的一句话标签。不暴露内部 token 之外的技术细节 */
export function describeReflex(decision) {
  if (!decision) return '—';
  switch (decision.kind) {
    case REFLEX_KIND.RECOGNIZED: return `看见你「${decision.sem ?? '某个动作'}」`;
    case REFLEX_KIND.UNSURE: return `在猜「${decision.sem ?? '某个动作'}」`;
    case REFLEX_KIND.VAGUE: return '看见在动 · 没认出';
    case REFLEX_KIND.MISSED_LATE: return '刚才没看见 · 现在才发现';
    case REFLEX_KIND.TOO_CLOSE: return '靠太近了 · 往后让';
    case REFLEX_KIND.BACKED_AWAY: return '你退开了 · 跟一下';
    case REFLEX_KIND.BLOCKED: return '看不清 · 换个角度';
    default: return '—';
  }
}

/** 这一条是不是不出声的（`ui` / 日志 / 自检要区别对待） */
export function isSilentKind(kind) {
  const tpl = kind === REFLEX_KIND.RECOGNIZED ? null : OTHERS[kind];
  return !!tpl?.silent;
}

/**
 * 把一个离散决策展开成**可直接编译的计划**。
 *
 * @param {{kind:string, sem?:string|null, visibility?:string|null,
 *          ambiguous?:boolean, epoch?:number|null}} decision
 *        play/reaction.js 的产出。它只说「发生了哪一类事」，不含任何措辞。
 * @param {number} [turnId] 反射不是对话回合，固定用 0；validatePlan 接受 0
 * @param {() => number} [rand] 可注入，测试里固定成 0 保证台词可预期
 * @returns {{plan: object, label: string, text: string, kind: string}}
 */
export function reactionPlan(decision, turnId = 0, rand = Math.random) {
  const kind = decision?.kind;
  const tpl = kind === REFLEX_KIND.RECOGNIZED
    ? MIRROR[decision.sem]
    : OTHERS[kind];

  // 认出一个词表里没有的动作（换了真输入就可能发生）→ 不当场崩，
  // 退回「看见在动但没认出」。反射层永远要给出一个能播的东西。
  const effective = tpl ?? OTHERS[REFLEX_KIND.VAGUE];
  const effectiveKind = tpl ? kind : REFLEX_KIND.VAGUE;
  const label = describeReflex(tpl ? decision : { ...decision, kind: REFLEX_KIND.VAGUE });

  const lines = effective.lines;
  const text = lines[Math.min(lines.length - 1, Math.floor((rand() || 0) * lines.length))];
  const [emotion, intensity] = effective.emo;
  const silent = !!effective.silent;

  const plan = {
    turn_id: Number.isInteger(turnId) && turnId >= 0 ? turnId : 0,
    intent: effective.intent ?? `看见玩家做「${decision?.sem ?? '某个动作'}」，回一下`,
    self_check: { want_to_convey: [...effective.want] },
    utterance: {
      // 空串是「不出声」的唯一表示法。validatePlan 会给一条 warning
      // 「utterance.text 是空字符串」—— 对静默反射来说那是**预期**，
      // 自检里单独放过这一条（见 check-reflex 的 A6）。
      text,
      prosody: silent
        ? {}
        : {
            rate: 0.96 + intensity * 0.06,
            pitch_shift: (intensity - 0.5) * 0.12,
            volume: 0.88,
          },
    },
    // 不写 ch / dur：让 validatePlan 从词表填，永远不会和 GESTURES 脱节
    timeline: effective.acts.map((a) => ({ ...a })),
    gaze: effective.gaze
      ? effective.gaze.map((g) => ({ ...g }))
      : [{ t0: 0, dur: 2.0, target: 'player' }],
    expression: [{ t0: 0, dur: effective.exprDur ?? 1.8, emotion, intensity }],
    locomotion: null,
  };

  return { plan, label, text, kind: effectiveKind, silent };
}

/** 自检用：模板里所有的动作 / 情绪 token 是否都在词表里 */
export function reflexVocabIssues() {
  const issues = [];
  for (const sem of REFLEX_TOKENS) {
    if (!GESTURE_TOKENS.includes(sem)) issues.push(`动作 token 不在词表：${sem}`);
  }
  for (const tpl of [...Object.values(MIRROR), ...Object.values(OTHERS)]) {
    if (!EMOTIONS[tpl.emo[0]]) issues.push(`情绪 token 不在词表：${tpl.emo[0]}`);
    for (const a of tpl.acts) {
      if (!GESTURES[a.sem]) issues.push(`acts 引用了不存在的动作：${a.sem}`);
    }
  }
  return issues;
}
