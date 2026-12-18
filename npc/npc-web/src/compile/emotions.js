/**
 * 情绪语义 → 表情权重
 *
 * 只依赖 VRM 标准预设（18 个），这样任何合规 VRM 都能跑。
 * 如果模型还带 ARKit 风格的形态键（VRoid 混合、RigLogic 那边常见），
 * ARKIT_ENHANCE 会被自动叠加，让微表情更细一层。
 *
 * ⚠ 重要：表情是「决定画面像不像人」的第一权重项。动作幅度可以小，
 *   表情一旦整体套模板就会立刻露馅 —— 所以这里只给「意图」，
 *   具体曲线由 play/idle.js 的低频振荡 + 事件驱动去完成。
 */

/** VRM 1.0 标准预设（three-vrm 会同时暴露 VRM0 的等价物） */
export const VRM_PRESETS = [
  'happy', 'angry', 'sad', 'relaxed', 'surprised', 'neutral',
  'aa', 'ih', 'ou', 'ee', 'oh',
  'blink', 'blinkLeft', 'blinkRight',
  'lookUp', 'lookDown', 'lookLeft', 'lookRight',
];

/** 口型通道（和情绪通道互不干扰，靠 VRM 的 overrideMouth 机制共存） */
export const MOUTH_PRESETS = ['aa', 'ih', 'ou', 'ee', 'oh'];

/** 不参与「情绪混合」的通道 */
const NON_EMOTION = new Set([...MOUTH_PRESETS, 'blink', 'blinkLeft', 'blinkRight',
  'lookUp', 'lookDown', 'lookLeft', 'lookRight', 'neutral']);

/**
 * 情绪 → 预设权重
 * value 是「满强度」时的目标权重，实际播放再乘情绪强度 intensity。
 */
export const EMOTIONS = {
  neutral:   { desc: '平静 / 无特别情绪',                          w: { neutral: 1.0 } },
  happy:     { desc: '开心 / 高兴',                                w: { happy: 0.85 } },
  amused:    { desc: '被逗到 / 觉得好笑',                          w: { happy: 0.62, relaxed: 0.3 } },
  sad:       { desc: '难过 / 失落',                                w: { sad: 0.8 } },
  angry:     { desc: '生气 / 不满',                                w: { angry: 0.75 } },
  surprised: { desc: '惊讶 / 没想到',                              w: { surprised: 0.85 } },
  relaxed:   { desc: '放松 / 舒服',                                w: { relaxed: 0.7 } },
  skeptical: { desc: '怀疑 / 将信将疑',                            w: { angry: 0.18, surprised: 0.12, relaxed: 0.15 } },
  thinking:  { desc: '思考 / 斟酌',                                w: { relaxed: 0.25, sad: 0.08 } },
  shy:       { desc: '害羞 / 不好意思',                            w: { happy: 0.45, relaxed: 0.45 } },
  worried:   { desc: '担心 / 紧张',                                w: { sad: 0.4, angry: 0.1 } },
  confused:  { desc: '困惑 / 没听懂',                              w: { surprised: 0.3, sad: 0.15 } },
  tired:     { desc: '疲惫 / 敷衍',                                w: { sad: 0.3, relaxed: 0.5 } },
};

export const EMOTION_TOKENS = Object.keys(EMOTIONS);

/**
 * 如果模型带 ARKit 形态键，叠一层更细的微表情。
 * 只在模型真的有该表达式时生效（compile 期按可用列表过滤）。
 */
export const ARKIT_ENHANCE = {
  happy:     { mouthSmileLeft: 0.5, mouthSmileRight: 0.5, cheekSquintLeft: 0.35, cheekSquintRight: 0.35 },
  amused:    { mouthSmileLeft: 0.4, mouthSmileRight: 0.4, eyeSquintLeft: 0.3, eyeSquintRight: 0.3 },
  sad:       { browInnerUp: 0.6, mouthFrownLeft: 0.4, mouthFrownRight: 0.4 },
  angry:     { browDownLeft: 0.6, browDownRight: 0.6, noseSneerLeft: 0.2, noseSneerRight: 0.2 },
  surprised: { browInnerUp: 0.5, browOuterUpLeft: 0.5, browOuterUpRight: 0.5, jawOpen: 0.3 },
  skeptical: { browDownLeft: 0.45, browOuterUpRight: 0.5, mouthPucker: 0.2 },
  thinking:  { browInnerUp: 0.3, mouthPucker: 0.25 },
  shy:       { cheekSquintLeft: 0.4, cheekSquintRight: 0.4, mouthDimpleLeft: 0.3, mouthDimpleRight: 0.3 },
  worried:   { browInnerUp: 0.55, mouthFrownLeft: 0.3, mouthFrownRight: 0.3 },
  confused:  { browInnerUp: 0.4, browDownLeft: 0.3 },
  tired:     { eyeSquintLeft: 0.35, eyeSquintRight: 0.35 },
  relaxed:   { eyeSquintLeft: 0.15, eyeSquintRight: 0.15 },
};

/**
 * 把情绪展开成 { 表达式名: 权重 }。
 *
 * @param {string} emotion  情绪 token
 * @param {number} intensity 0..1
 * @param {Set<string>} [available] 模型实际拥有的表达式名；给了就过滤，丢了记 warning
 * @returns {{ values: Record<string, number>, dropped: string[], warnings: string[] }}
 */
export function expandEmotion(emotion, intensity = 1, available = null) {
  const def = EMOTIONS[emotion];
  if (!def) {
    return {
      values: {},
      dropped: [],
      warnings: [
        `未知情绪 "${emotion}"，可用：${EMOTION_TOKENS.join(' / ')}`,
      ],
    };
  }

  const k = Math.max(0, Math.min(1, intensity));
  const raw = { ...def.w };

  // 叠 ARKit 增强
  const enh = ARKIT_ENHANCE[emotion];
  if (enh) {
    for (const [name, v] of Object.entries(enh)) {
      raw[name] = Math.max(raw[name] ?? 0, v * 0.9);
    }
  }

  const values = {};
  const dropped = [];
  for (const [name, v] of Object.entries(raw)) {
    if (available && !available.has(name)) {
      dropped.push(name);
      continue;
    }
    values[name] = Math.max(0, Math.min(1, v * k));
  }

  const warnings = [];
  // 只在「一个通道都没剩下」时才报警。
  // ARKit 增强被丢掉是常态（多数 VRM 没有 ARKit 52 形态键），
  // 每次都说一遍会把调试面板刷满。
  if (dropped.length && Object.keys(values).length === 0) {
    warnings.push(
      `情绪 "${emotion}" 需要的表达式模型都没有（缺 ${[...new Set(dropped)].join(', ')}），这条表情事件无效`,
    );
  }
  return { values, dropped, warnings };
}

/** 这个表达式算不算「情绪」通道（用于混音时区分优先级） */
export function isEmotionChannel(name) {
  return !NON_EMOTION.has(name);
}
