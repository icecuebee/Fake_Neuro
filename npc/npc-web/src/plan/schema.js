import { MOTIVES, CUP_CHOICES, HAND_INTENTS, BEHAVIORS } from './behavior.js';
/**
 * 计划（Plan）的数据契约
 *
 * 这份 schema 就是「LLM 只做离散决策」这条分工的物理载体：
 *   LLM 输出 → 动作 token 或分部位姿态 + 归一化语义强度
 *   编译器   → 连续参数曲线（骨骼角度、表情权重、口型）
 *   执行器   → VRM
 *
 * 为什么不让 LLM 直接输出关节角：它会给出「看起来合理但用不了」的数字，
 * 而且每次抖动。这条线一旦破，后面换小模型、做流式、上多 NPC 全都要返工。
 *
 * ⚠ 时间轴是第一等公民：所有事件都挂在 `t0` 上，不是一段散文。
 *   这样以后做流式时，只需要把同一条时间轴切块提前推演，schema 一行不用改。
 */

import { MIND_SCHEMA } from './mind.js';
import { BODY_SCHEMA } from './body.js';
import { GESTURE_TOKENS, CHANNELS, gesturesByChannel } from '../compile/gestures.js';
import { EMOTION_TOKENS } from '../compile/emotions.js';

/** 数值上限。校验器和提示词共用，避免两处不一致。 */
export const LIMITS = {
  maxTimeline: 8,
  maxExpression: 4,
  maxGaze: 2,
  t0Min: 0,
  t0Max: 30,
  durMin: 0.1,
  durMax: 6,
  textMaxLen: 200,
  intentMaxLen: 120,
  maxWantToConvey: 5,
};

export const MOTION_STYLES = ['soft', 'natural', 'brisk'];
export const HANDS = ['left', 'right'];
/** gaze.target 的闭集（本版没有世界模型，只有抽象的注意对象） */
export const GAZE_TARGETS = ['player', 'away', 'down', 'up'];

/** 本版支持的计划 JSON Schema（draft-07 子集，够用且能被 ajv 校验） */
export const PLAN_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'NPC Turn Plan',
  type: 'object',
  required: ['turn_id', 'intent', 'self_check', 'utterance'],
  anyOf: [{ required: ['timeline'] }, { required: ['body'], properties: { body: { minItems: 1 } } }],
  additionalProperties: false,
  properties: {
    turn_id: { type: 'integer', minimum: 0 },
    intent: { type: 'string', maxLength: LIMITS.intentMaxLen },
    self_check: {
      type: 'object',
      required: ['want_to_convey'],
      additionalProperties: false,
      properties: {
        want_to_convey: {
          type: 'array',
          minItems: 1,
          maxItems: LIMITS.maxWantToConvey,
          items: { type: 'string' },
        },
      },
    },
    utterance: {
      type: 'object',
      required: ['text'],
      additionalProperties: false,
      properties: {
        text: { type: 'string', maxLength: LIMITS.textMaxLen },
        behavior: { type: 'string', enum: Object.keys(BEHAVIORS) },
        waitAction: { type:'string', enum:['wait','withdraw'] },
        motive: { type:'string', enum:Object.keys(MOTIVES) },
        exchange: { type:'string', enum:Object.keys(CUP_CHOICES) },
        reading: { type:'string', enum:Object.keys(HAND_INTENTS) },
        mind: MIND_SCHEMA,
        prosody: {
          type: 'object',
          additionalProperties: false,
          properties: {
            rate: { type: 'number', minimum: 0.5, maximum: 2 },
            pitch_shift: { type: 'number', minimum: -1, maximum: 1 },
            volume: { type: 'number', minimum: 0, maximum: 1 },
            emphasis: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
    body: BODY_SCHEMA,
    timeline: {
      type: 'array',
      maxItems: LIMITS.maxTimeline,
      items: {
        type: 'object',
        required: ['t0', 'sem'],
        additionalProperties: false,
        properties: {
          t0: { type: 'number', minimum: LIMITS.t0Min, maximum: LIMITS.t0Max },
          dur: { type: 'number', minimum: LIMITS.durMin, maximum: LIMITS.durMax },
          ch: { type: 'string', enum: CHANNELS },
          sem: { type: 'string', enum: GESTURE_TOKENS },
          amp: { enum: ['small', 'medium', 'large'] },
          accent: { type: 'string', minLength: 1, maxLength: 12 },
          style: { type: 'string', enum: MOTION_STYLES },
          hand: { type: 'string', enum: HANDS },
          ease: { type: 'string', enum: ['in', 'out', 'inout', 'linear'] },
        },
      },
    },
    gaze: {
      type: 'array',
      maxItems: LIMITS.maxGaze,
      items: {
        type: 'object',
        required: ['t0', 'dur', 'target'],
        additionalProperties: false,
        properties: {
          t0: { type: 'number' },
          dur: { type: 'number' },
          target: { type: 'string', enum: GAZE_TARGETS },
        },
      },
    },
    expression: {
      type: 'array',
      maxItems: LIMITS.maxExpression,
      items: {
        type: 'object',
        required: ['t0', 'dur'],
        additionalProperties: false,
        properties: {
          t0: { type: 'number' },
          dur: { type: 'number' },
          emotion: { type: 'string', enum: EMOTION_TOKENS },
          intensity: { type: 'number', minimum: 0, maximum: 1 },
          keys: { type: 'object', additionalProperties: { type: 'number', minimum: 0, maximum: 1 } },
        },
      },
    },
    locomotion: { type: ['null', 'object'] },
  },
};

/**
 * 生成给 LLM 看的紧凑规格说明。
 * 从同一份词表生成，所以永远不会和校验器脱节。
 *
 * 动作 token 按**通道**分组列出。之前是一串平铺的名字，模型不知道
 * 某个 token 属于哪根骨头，就自己编通道名（`arm` / `hand` / `shoulder`）——
 * 200 回合真 key 压测里 95 条编译 warning，绝大多数都是这一条。
 * 校验器会拿 token 自带通道兜住，所以画面没坏，但那是"改对了"不是"写对了"。
 */
export function planSpecForPrompt({ behavior = false } = {}) {
  const byCh = gesturesByChannel();
  const tokenLines = CHANNELS
    .filter((c) => byCh[c]?.length)
    .map((c) => `  - ${c}：${byCh[c].map((t) => t.name).join('、')}`)
    .join('\n');

  return `输出一个 JSON 对象，字段如下（不要输出 JSON 之外的任何文字）：

{
  "turn_id": <整数>,
  "intent": "<一句话：你这一回合想干什么>",
  "self_check": { "want_to_convey": ["<你想让对方感受到的 1-3 个词>"] },
  "utterance": {
    "text": "<你要说的中文台词，≤${LIMITS.textMaxLen}字>",
    ${behavior ? '"behavior": "<本轮选择>",\n    ' : ''}"mind": { "state": "<当前心态>", "intensity": 0~1 },
    "prosody": { "rate": 0.5~2, "pitch_shift": -1~1, "volume": 0~1 }
  },
  "body": [ { "at": <秒>, "accent": "<重音词>", "torso": { "lean": <强度> }, "left": { "lift": <强度>, "open": <强度>, "fold": <强度> } } ],
  "timeline": [
    { "t0": <秒>, "dur": <秒>, "ch": "<通道名，见下表>", "sem": "<动作token>", "amp": "small|medium|large" }
  ],
  "gaze": [ { "t0": <秒>, "dur": <秒>, "target": "player|away|down|up" } ],
  "expression": [ { "t0": <秒>, "dur": <秒>, "emotion": "<情绪token>", "intensity": 0~1 } ]
}

每句话在 utterance.mind 里给出角色自己的心态。state 选 calm 平静、eager 期待、hesitant 犹豫、guarded 戒备、caring 关切、shy 害羞、firm 坚定、nervous 紧张、excited 兴奋、tired 疲惫。intensity 是表现强度，平常 0.35~0.65，明显时 0.7~1。
若话到一半真的改变了态度，给 mind 增加 to（新心态）和 pivot（台词中的原词，1~12 字），只允许一次转折。例句“我再想想，还是答应你吧”可用 {"state":"hesitant","intensity":0.85,"to":"firm","pivot":"还是"}。心态会自动驱动姿态、节奏和收势，无需用多余动作重复表达。
自由肢体表达优先用 body，按对白的含义、情绪、距离和语气设计 1~3 个关键姿态。平静时可以只动头或留白。用自己的解剖左右。
  - at 是重拍时刻（相对句首秒数，必填），accent 可写台词原文中的重点词，会按该词校时。最多 6 拍。每拍只写需要的部位。
  - head.tilt 偏头、head.turn 转头、torso.shift 侧倾、torso.turn 转身均左负右正。head.nod 低头为正，torso.lean 前倾为正，shoulders.left/right 分别提肩为正。这些强度在 -1~1。
  - left、right 各代表一条手臂，lift 抬高、open 向外展开、fold 屈肘，强度均为 0~1。初始全零为垂臂。省略的部位不插入该拍，同一部位各拍之间自动衔接。无需写复位。
  - body 用语义强度，不输出关节角。用了 body 就让 timeline 为空数组。明确要求挥手等动作时，可省略 body 只用 timeline。

timeline 的单条动作可额外指定：
  - accent 取台词原文中要强调的连续 1~12 字，让动作重拍落在该词。t0 仍给出预计起手时间。只标真正的重点。
  - style 选 soft（轻缓）、natural（自然）、brisk（利落），依据当下语气。
  - 单臂动作可加 hand 选 left 或 right，ch 仍按下表填写。双臂、头、躯干动作省略 hand。

可用「动作 token」（sem），按所属通道分组 —— ch 就是冒号前那个词，照抄即可：
${tokenLines}

可用「通道」（ch）只有这六个，逐字照抄，不要自创 arm / hand / shoulder / face 这类写法：
  ${CHANNELS.join(' / ')}

可用「情绪 token」（emotion）：
${EMOTION_TOKENS.map((t) => `  - ${t}`).join('\n')}

硬约束（违反会被校验器拒绝，等于这一回合白做）：
  - timeline 最多 ${LIMITS.maxTimeline} 条，expression 最多 ${LIMITS.maxExpression} 条，gaze 最多 ${LIMITS.maxGaze} 条
  - t0 在 ${LIMITS.t0Min}~${LIMITS.t0Max} 秒，dur 在 ${LIMITS.durMin}~${LIMITS.durMax} 秒
  - t0 以「这句话开始说」为 0，不是绝对时间
  - 不要输出关节角度、不要输出表情权重数字（expression.keys 只在你确知模型有哪些形态键时才用）
  - 同一个通道上不要放两条时间重叠的动作（比如 look_away 和 tilt_right 同时占着 head），会叠成怪姿势：错开或合并成一条`;
}
