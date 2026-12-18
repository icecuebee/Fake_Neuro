/**
 * 提示词构造
 *
 * 两个原则：
 *   1. 规格说明从词表**生成**，不手写。手写的词表迟早和校验器脱节，
 *      然后 LLM 会稳定输出一些校验器不认识的 token。
 *   2. few-shot 里的例子必须是校验器真能通过的。所以这里在开发期会跑一遍
 *      validatePlan 自检（见 scripts/check-plan.js）。
 */

import { planSpecForPrompt } from '../plan/schema.js';
import { GESTURE_TOKENS } from '../compile/gestures.js';
import { EMOTION_TOKENS } from '../compile/emotions.js';
import { gestureLine, GESTURE_RULES } from './gestureContext.js';
import { presenceLine, PRESENCE_RULES } from '../perceive/presence.js';
import { selfLine, SELF_RULES, cutLine, cutRules } from './selfState.js';

/** 至少一条能过校验的示例，给 LLM 定形 */
export const FEW_SHOT = [
  {
    user: '你今天看起来有点累',
    plan: {
      turn_id: 1,
      intent: '不承认累，但用偏头暴露一点疲惫',
      self_check: { want_to_convey: ['嘴硬', '有点累'] },
      utterance: {
        text: '……没有啊，只是没睡好。',
        mind: { state: 'hesitant', intensity: 0.75, to: 'guarded', pivot: '只是' },
        prosody: { rate: 0.92, pitch_shift: -0.08, volume: 0.85 },
      },
      timeline: [
        { t0: 0.0, dur: 0.9, ch: 'head', sem: 'tilt_right', amp: 'small' },
        { t0: 0.5, dur: 1.0, ch: 'torso', sem: 'lean_back', amp: 'small' },
      ],
      gaze: [{ t0: 0.2, dur: 1.4, target: 'away' }],
      expression: [{ t0: 0.0, dur: 1.8, emotion: 'tired', intensity: 0.6 }],
    },
  },
  {
    user: '我昨天跟你说过这件事啊',
    plan: {
      turn_id: 2,
      intent: '表示怀疑，要求对方给证据',
      self_check: { want_to_convey: ['怀疑', '没有印象'] },
      utterance: {
        text: '真的假的，我怎么不记得。',
        mind: { state: 'guarded', intensity: 0.55 },
        prosody: { rate: 1.0, pitch_shift: 0.04, volume: 0.9 },
      },
      timeline: [
        { t0: 0.0, dur: 0.45, ch: 'head', sem: 'tilt_left', amp: 'medium' },
        { t0: 0.52, dur: 0.7, ch: 'head', sem: 'shake', amp: 'small', accent: '不记得', style: 'soft' },
      ],
      gaze: [{ t0: 0.0, dur: 1.6, target: 'player' }],
      expression: [{ t0: 0.0, dur: 1.7, emotion: 'skeptical', intensity: 0.8 }],
    },
  },
];

/**
 * 记忆块的使用规矩。
 *
 * 单独成常量而不是散在 lines.push 里：这些句子是**契约**，不是措辞。
 * 少了「没看见的不许猜」这一条，LLM 会把 `此刻没看见你：…秒` 读成
 * 「玩家在做什么」的暗示，然后编出一句她根本不可能知道的话 ——
 * 具身测试就在 prompt 这一层悄悄假掉了。
 */
export const MEMORY_RULES = Object.freeze([
  '只提你当时真的看见或听见的事；没看见的那段时间里发生了什么，你不知道，不要猜。',
  '标注「没看清 / 不确定 / 把握低」的只能用疑问句，不能当成事实说出口。',
  '记忆会淡：把握低的时候用「好像 / 大概 / 是不是」，别把模糊印象说得很肯定。',
  '不要复述这段记忆本身（别写「我记得刚才…」一大段），把它当成你已经知道的背景。',
  '你只能回忆，不能回忆起新的感知数据；看不见的当下不要凭记忆替自己开口。',
]);

/**
 * 构造 system prompt。
 * @param {object} persona prompts/persona.json 的内容
 * @param {object} [opts]
 * @param {string[]} [opts.memory] S3 工作记忆上下文行（memory.contextLines()）
 * @param {string[]} [opts.recentContext] 旧版对话记忆（纯文本），保留兼容
 * @param {object} [opts.gesture] S3.5 本轮断句窗口里的离散动作结论。
 *        只有真有可见结论时才插入下面那一节；没有的回合 prompt 逐字不变。
 * @param {object} [opts.self] 她自己身体此刻的状态（`player.state`，见 brain/selfState.js）。
 *        同样只在有状态时插一节 —— 第一回合 / 不驱动身体的脚本逐字不变。
 * @param {object} [opts.interrupted] 上一句台词被打断的记录（`interrupt.last()`，
 *        见 brain/selfState.js 的 `cutLine`）。只有**玩家插话**造成的才注入。
 * @param {number} [opts.turnId]
 */
export function buildSystemPrompt(persona, opts = {}) {
  const lines = [];

  lines.push(`你要扮演一个虚拟角色「${persona.name}」，用中文和玩家面对面聊天。`);
  lines.push('');

  lines.push('## 你是谁');
  lines.push(persona.identity);
  lines.push('');
  lines.push('## 性格');
  for (const p of persona.personality ?? []) lines.push(`- ${p}`);
  lines.push('');
  lines.push('## 说话方式');
  if (persona.speech_style) {
    lines.push(`- 长度：${persona.speech_style.length}`);
    if (persona.speech_style.fillers?.length) {
      lines.push(`- 偶尔用的口头语：${persona.speech_style.fillers.join('、')}`);
    }
    for (const t of persona.speech_style.taboos ?? []) lines.push(`- 禁止：${t}`);
    if (persona.speech_style.example_lines?.length) {
      lines.push(`- 语气示例：${persona.speech_style.example_lines.map((s) => `「${s}」`).join('、')}`);
    }
  }
  lines.push('');
  lines.push('## 你习惯的肢体语言');
  if (persona.gesture_style) {
    lines.push(`- ${persona.gesture_style.summary ?? ''}`);
    if (persona.gesture_style.prefer?.length) {
      lines.push(`- 常用动作：${persona.gesture_style.prefer.join('、')}`);
    }
    if (persona.gesture_style.avoid?.length) {
      lines.push(`- 少用动作：${persona.gesture_style.avoid.join('、')}`);
    }
    for (const n of persona.gesture_style.notes ?? []) lines.push(`- ${n}`);
  }
  lines.push('');

  lines.push('## 关于你的身体');
  lines.push(
    '你不是只有文字。你有一副能动的虚拟身体：能偏头、摇头、摊手、抱臂、后仰、移开视线。' +
      '根据情境决定是否用动作表达。' +
      '不要回答「我是 AI 没有身体」—— 你有。',
  );
  lines.push('');

  /* ── S3：工作记忆 ──
   * 放在「输出格式」之前：模型先知道自己记得什么，再被告知怎么输出。
   * 行里带「把握 xx%」和「没看清」，规矩见 MEMORY_RULES —— 让 LLM
   * 把不确定当成信息，而不是当成需要补全的空白。
   */
  if (opts.memory?.length) {
    lines.push('## 你记得的事（可能不完整，也可能记错）');
    for (const c of opts.memory) lines.push(`- ${c}`);
    lines.push('');
    lines.push('用记忆的规矩：');
    for (const r of MEMORY_RULES) lines.push(`- ${r}`);
    lines.push('');
  }

  // 旧接口保留：外部若还传 recentContext，仍按原样渲染，不抛错
  if (opts.recentContext?.length) {
    lines.push('## 最近发生的事');
    for (const c of opts.recentContext) lines.push(`- ${c}`);
    lines.push('');
  }

  /* ── 此刻的方位（presence）──
   * 放在动作那一节**之前**：「你在哪」是比「你做了什么」更基础的一层。
   * 和 gesture 一样的规矩：presenceLine() 产不出中文观测就不插这一节。
   * 注意这一节管的是**当下**，记忆那节管的是**过去**，两者不重叠 ——
   * 「我记得你刚才走开了」和「我现在看不见你」是两件不同的事。
   */
  const pl = presenceLine(opts.presence);
  if (pl) {
    lines.push('## 你此刻的处境');
    lines.push('下面这句是**现在这一秒**的空间关系，不是回忆。');
    for (const r of PRESENCE_RULES) lines.push(`- ${r}`);
    lines.push('');
  }

  /* ── S3.5：动作与对白属于同一轮 ──
   * 放在「输出格式」之前：模型先知道自己这一轮还看见了什么，再被告知怎么输出。
   * 只有 gestureLine() 真的产出中文观测时才插这一节 —— 没看见 / 没认出 /
   * 窗口里没帧的回合，system prompt 和 S3 之前完全一样。
   */
  /* ── 自己的身体（proprioception）──
   * 和 presence 的区别：presence 是**对方**在哪，这里是**你自己**身上在发生什么。
   * 和 memory 的区别：记忆是"过去我知道过什么"，这里是"此刻我的身体在做什么"。
   *
   * 位置放在「这一轮你同时看见的」之前：先知道自己，再看对方，
   * 最后才是"这一轮的新信息"。反过来写的话，模型容易把自己的身体
   * 当成本轮输入的一部分，然后去回应它。
   *
   * 注意这一节**只进 system prompt**，不进 user 消息 —— 它不是玩家给的输入，
   * 是她自己的本体感觉。user 消息的语义是「这一轮玩家给了什么」，
   * 掺进去会让"同一轮"这个约定变模糊。
   */
  const sl = selfLine(opts.self);
  if (sl) {
    lines.push('## 你自己此刻的身体');
    lines.push(sl);
    for (const r of SELF_RULES) lines.push(`- ${r}`);
    lines.push('');
  }

  /* 台词被打断：放在"身体"之后、"对方"之前。
   * 顺序是 我 → 我刚说的那句 → 这一轮的对方；把"上一句没说完"塞在身体那节里
   * 会让她把它读成姿势的一部分（那是 14 号文档里花了一整节才分开的两件事）。 */
  const cl = cutLine(opts.interrupted);
  if (cl) {
    lines.push('## 你上一句话没说完');
    lines.push(cl);
    for (const r of cutRules(opts.interrupted)) lines.push(`- ${r}`);
    lines.push('');
  }

  const gl = gestureLine(opts.gesture);
  if (gl) {
    lines.push('## 这一轮你同时看见的');
    lines.push('玩家说话的同时，你还用眼睛得到了一份观测，它和这句话属于同一轮。');
    for (const r of GESTURE_RULES) lines.push(`- ${r}`);
    lines.push('');
  }

  lines.push('## 输出格式（严格遵守）');
  lines.push(planSpecForPrompt({ behavior: !!opts.behavior }));
  lines.push('');

  lines.push('## 动作与情绪的配合原则');
  if (opts.behavior) lines.push('以下肢体编排要求仅适用于 express，选择其他行为时忽略。');
  lines.push('- 先根据对方的话、动作和上轮关系决定你自己的反应。mind 指你此刻的心态，不能直接照抄玩家的情绪。允许言辞克制、身体流露犹豫。明确限制身体动作时遵守限制，要求不动时仍可用表情表达心态。');
  lines.push('- 找出这句话最想让对方感受到的一个意思，让动作在关键词处到位。允许停顿、留白和收手。');
  lines.push('- 每句先选一种主要表达：通常只用 body，timeline 填 []；需要挥手、摇头等明确动作就只用 timeline。不要重复安排同一部位。');
  lines.push('- 若对方要求只动一侧，另一侧必须放松。只安排指定侧，省略另一侧和肩膀，不要加耸肩、摊手或双臂动作。左右以你自己的身体为准。');
  lines.push('- 台词之后先写动作，以发生顺序输出。第一个重拍给起手留出约半秒。不要为填满时间而加动作。');
  lines.push('- 介绍两个具体选项时，优先让左右手分别托出它们，对应两个重音。安静陪伴时用一次轻微点头或侧倾即可。表情和动作的力度要一致。');
  lines.push('- self_check.want_to_convey 写「你希望对方感受到什么」，这是唯一能检验你表达是否到位的东西，不要糊弄');
  lines.push('');

  // 聊天时只给与任务匹配的格式提示，避免每个示例都用长动作序列。
  if (opts.behavior) {
    lines.push('选择 none 或单一动作时，timeline 为空数组，不写 body。只选 express 时才需要自由编排。');
    lines.push(opts.behavior);
    return lines.join('\n');
  }
  lines.push('## 示例');
  lines.push('先比较两个选择再征求意见时，可以只用 body。左右臂先后打开，最后留出对方接话的位置。');
  lines.push(JSON.stringify({
    turn_id: 1, intent: '比较后询问', self_check: { want_to_convey: ['征询'] },
    utterance: { text: '这边安静，那边热闹。你想去哪？', mind: { state: 'eager', intensity: 0.6 } },
    body: [
      { at: 0.4, accent: '安静', left: { lift: 0.34, open: 0.5, fold: 0.52 }, torso: { turn: -0.36 } },
      { at: 1.3, accent: '热闹', right: { lift: 0.52, open: 0.72, fold: 0.35 }, torso: { turn: 0.45 } },
      { at: 2.3, accent: '你想', head: { tilt: 0.33 }, torso: { lean: 0.32 } },
    ], timeline: [], gaze: [{ t0: 0, dur: 3, target: 'player' }], expression: [],
  }));
  for (const fs of FEW_SHOT) {
    lines.push(`玩家说：「${fs.user}」`);
    lines.push(JSON.stringify(fs.plan, null, 2));
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * 给 LLM 的 user 消息：这一轮的**全部**输入。
 *
 * S3.5 之前只放文字；现在把断句窗口里认出的动作放在**同一条消息**里，
 * 而不是塞进带衰减的记忆 —— 两者是不是同一轮，就看它们在不在一条消息里。
 *
 * 第四参 presence：这一秒你站在她哪、她看不看得见你。同样是**同一条消息**，
 * 只是顺序上比动作更基础（先说你在哪，再说你做了什么）。任何一参为空时
 * 都不产生空行/空段，所以旧调用（含 llm:soak 的 35 条语料）逐字不变。
 *
 * @param {string} playerText
 * @param {number} turnId
 * @param {object} [gesture] pipeline.observeWindow() 的离散结论；没有就完全不带这一段
 * @param {object} [presence] perceive/presence.js 的 presenceOf() 结果；没有就完全不带这一段
 */
export function buildUserMessage(playerText, turnId, gesture, presence, cue) {
  const parts = [`turn_id 用 ${turnId}。玩家说：「${playerText}」`];
  const pl = presenceLine(presence);
  if (pl) parts.push(pl);
  if(gesture?.continuing)parts.push('玩家仍在保持上一轮伸手持杯的姿态。');
  const line = gestureLine(gesture);
  if (line) parts.push(line);
  if (line && gesture?.certainty === 'observed' && gesture.offsets?.length) {
    const times = gesture.offsets.map((pos,i) => {
      if (pos == null) return null;
      const where = pos === 0 ? '开口时' : pos >= playerText.length ? '句末' :
        '说到「' + Array.from(playerText.slice(0,pos)).slice(-10).join('') + '」之后';
      return '第' + (i+1) + '个动作在' + where;
    }).filter(Boolean);
    if (times.length) parts.push(times.join('，') + '。');
  }
  if (line && cue) parts.push(cue.hint);
  return parts.join('\n\n');
}

/** 词汇表快照，用于调试面板展示 */
export const VOCAB = {
  gestures: GESTURE_TOKENS,
  emotions: EMOTION_TOKENS,
};
