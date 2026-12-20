/**
 * 把「这一轮同时看见的动作」翻成给大脑的一段中文观测
 *
 * ══════════════════════════════════════════════════════════════
 * 大脑不在引擎里 / LLM 输出语义计划
 * ══════════════════════════════════════════════════════════════
 * 输入是 pipeline.observeWindow() 的**离散结论**（sem / conf / 可见性 /
 * 认知档），不是骨骼帧、不是角度、不是连续特征。输出是给 prompt 的
 * 一句话，以及给 system prompt 的几条规矩。她读完照样只吐一个计划 JSON。
 *
 * 这一步是「动作 + 对白综合分析」真正发生的地方：台词在 user message 里，
 * 这段观测跟它**同一条消息**送到，不再是隔了几秒、带衰减的记忆。
 *
 * ══════════════════════════════════════════════════════════════
 * 记忆不许比感知更确定（S3 的契约延续到这里）
 * ══════════════════════════════════════════════════════════════
 *  · 没认出来 / 没看见 / 窗口里没帧 → **不产生这一段**，台词里不会出现动作
 *  · 余光、半遮挡、在猜、把握低、看得少 → 「好像 / 没瞧清 / 不敢认」
 *  · 中文动作名只从 ACTION_CN 取；词表里没有中文名的 token 一律说成
 *    「动了一下」，绝不把 `wave` / `out_of_fov` 这类内部串念给玩家听
 */

import { ACTION_CN, VIS_CN } from './memory.js';
import { GESTURE_TOKENS } from '../compile/gestures.js';
import { TURN_WINDOW } from '../perceive/turnWindow.js';

/**
 * 注入 system prompt 的规矩。只在**本轮真有可见动作结论**时才出现，
 * 没有 gesture 的回合（含全部旧脚本）system prompt 逐字不变。
 */
export const GESTURE_RULES = Object.freeze([
  '那只是一份观测，不是事实；这一轮没看见或没看清时，不许提任何动作。',
  '标注「没看清 / 把握低 / 余光」的只能当疑问或含糊带过，不能当成肯定说出口。',
  '区分看到的动作和揣测的用意。结合当前话题、上轮问答和距离理解动作，言行矛盾时尊重明确拒绝，必要时先确认。动作不能替对方表态。',
  '让表情、视线和动作配合台词重音与轮次交接，近距离减小幅度，不必照搬对方动作或逐个解说。',
  '除非玩家主动询问，别播报自己看到了什么。用行动回应对方，继续当前话题，别编出没看见的事。',
  '只输出计划 JSON。用离散决策选择动作和部位，用归一化语义强度调节幅度，不输出骨骼、关节角度或逐帧数据。',
]);

/**
 * 把离散结论渲染成一行中文观测。
 *
 * @param {object|null} g pipeline.observeWindow() 的输出
 * @returns {string|null} null = 本轮不注入动作上下文
 */
export function gestureLine(g) {
  if (!g || g.reason !== 'ok' || !g.sem || g.sem === 'none') return null;

  const cn = ACTION_CN[g.sem] ?? null;
  const pct = Math.round((g.conf ?? 0) * 100);
  const vis = VIS_CN[g.visibility] ?? '';
  const vague = g.ambiguous || g.certainty === 'glimpsed'
    || g.conf < TURN_WINDOW.uncertainBelow
    || g.seenRatio < TURN_WINDOW.seenRatioBelow;

  if (vague) {
    // 把握够、且有中文名：可以点名，但必须带「好像 / 没看清」
    if (cn && g.conf >= TURN_WINDOW.uncertainBelow && !g.ambiguous) {
      return `同一段时间里，你好像瞥见他在${cn}（把握 ${pct}%${vis ? `，${vis}` : ''}，没瞧清）。`;
    }
    return `同一段时间里，那边好像动了一下，你没瞧清在比划什么（把握 ${pct}%，不敢认）。`;
  }

  if (g.sequence?.length > 1) {
    const actions = g.sequence.map(sem => ACTION_CN[sem] ?? '做了个动作');
    return '这句话里，你先看见他' + actions.join('，接着') + '。请联系上下文回应对方的意思，不要在台词里复述动作顺序。';
  }
  if (!cn) return `同一段时间里，你看见他做了个动作（把握 ${pct}%${vis ? `，${vis}` : ''}）。`;
  return `同一段时间里，你看见他在${cn}（把握 ${pct}%${vis ? `，${vis}` : ''}）。`;
}

/** 面板 / 事件栏 / 日志的一句话标签 */
export function describeGesture(g) {
  if (!g) return '—';
  if (g.reason !== 'ok' || !g.sem) return `未进上下文 · ${g.reason}`;
  const cn = ACTION_CN[g.sem] ?? '动作';
  const label = g.sequence?.length ? g.sequence.map(s => ACTION_CN[s] ?? '动作').join(' → ') : cn;
  if (g.meaning) return label + ' · 可能是' + g.meaning;
  return `${label} · ${Math.round((g.conf ?? 0) * 100)}% · ${g.certainty === 'glimpsed' ? '没看清' : '看清'}`;
}

/** 自检用：把所有可能生成的措辞都列出来，检查有没有漏出内部 token */
export function allGestureLines() {
  const out = [];
  const visList = ['clear', 'peripheral', 'partial', null];
  const sems = [...Object.keys(ACTION_CN), ...GESTURE_TOKENS.filter((t) => !ACTION_CN[t]).slice(0, 3)];
  for (const sem of sems) {
    for (const visibility of visList) {
      for (const certainty of ['observed', 'glimpsed']) {
        for (const conf of [0.9, 0.6, 0.35]) {
          for (const ambiguous of [false, true]) {
            const line = gestureLine({
              reason: 'ok', sem, conf, ambiguous, visibility,
              certainty, seenRatio: 1,
            });
            if (line) out.push(line);
          }
        }
      }
    }
  }
  return [...new Set(out)];
}

/** 台词里不许出现内部 token / 英文可见性档位。返回问题数组，空 = 通过 */
export function gestureVocabIssues(lines = allGestureLines()) {
  const banned = [
    ...GESTURE_TOKENS,
    'out_of_fov', 'occluded', 'peripheral', 'partial', 'too_far', 'too_close',
    'observed', 'glimpsed', 'seenRatio', 'turn_id', 'timeline', 'null', 'undefined',
  ];
  const re = new RegExp(`\\b(${banned.join('|')})\\b`, 'i');
  return lines.filter((l) => re.test(l));
}
