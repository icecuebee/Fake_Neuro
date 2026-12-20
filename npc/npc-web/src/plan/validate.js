import { BEHAVIORS } from './behavior.js';
/**
 * 计划校验器（零依赖，浏览器和 Node 共用）
 *
 * 设计原则：
 *   1. 报错要能直接指出「哪一条、哪个字段、错在哪」——LLM 重试时要用这句话
 *   2. 能修的自己修（比如中文 token、缺省字段），修过的记 warning
 *   3. 修不了才报 error，不要「宁枉勿纵」，否则 200 回合统计会被噪声淹没
 *
 * 为什么不用 ajv：这个 schema 的约束比 JSON Schema 表达的更细
 * （跨字段、词表、手写归一化），引一个库反而要写两遍。
 */

import { validateMind } from './mind.js';
import { validateBody } from './body.js';
import { GESTURES, CHANNELS, resolveAmp } from '../compile/gestures.js';
import { EMOTIONS } from '../compile/emotions.js';
import { LIMITS, GAZE_TARGETS, MOTION_STYLES, HANDS } from './schema.js';

/** 中文 / 近义词 → 标准 token。LLM 输出中文时自动纠正，而不是直接判错。 */
const SEM_ALIASES = {
  点头: 'nod', 點點頭: 'nod', 颔首: 'nod',
  摇头: 'shake', 搖頭: 'shake',
  偏头: 'tilt_left', 歪头: 'tilt_left', 歪頭: 'tilt_left',
  抬头: 'look_up', 仰头: 'look_up',
  低头: 'look_down',
  移开视线: 'look_away', 移开目光: 'look_away', 回避: 'look_away', 侧头: 'look_away',
  耸肩: 'shrug', 聳肩: 'shrug',
  挥手: 'wave', 招手: 'wave', 擺手: 'wave', 拜拜: 'wave',
  左手挥手: 'wave_left',
  举手: 'raise_hand', 舉手: 'raise_hand',
  摊手: 'palm_up', 攤手: 'palm_up',
  指: 'point_forward', 指向: 'point_forward', 指着: 'point_forward',
  双手交叠: 'hands_clasp', 手叠在身前: 'hands_clasp', 拘谨: 'hands_clasp',
  挠头: 'scratch_head', 摸头: 'scratch_head', 扶额: 'scratch_head',
  竖拇指: 'thumbs_up', 点赞: 'thumbs_up', 大拇指: 'thumbs_up',
  手放胸口: 'hand_chest', 按胸口: 'hand_chest',
  前倾: 'lean_forward', 靠近: 'lean_forward',
  后仰: 'lean_back', 后靠: 'lean_back',
  左倾: 'lean_left', 右倾: 'lean_right',
};

const EMOTION_ALIASES = {
  平静: 'neutral', 平常: 'neutral', 无所谓: 'neutral',
  开心: 'happy', 高兴: 'happy', 愉快: 'happy',
  好笑: 'amused', 被逗乐: 'amused', 觉得好笑: 'amused',
  难过: 'sad', 伤心: 'sad', 失落: 'sad',
  生气: 'angry', 不满: 'angry', 愤怒: 'angry',
  惊讶: 'surprised', 吃惊: 'surprised', 意外: 'surprised',
  放松: 'relaxed', 轻松: 'relaxed',
  怀疑: 'skeptical', 质疑: 'skeptical', 将信将疑: 'skeptical',
  思考: 'thinking', 斟酌: 'thinking', 沉思: 'thinking',
  害羞: 'shy', 不好意思: 'shy', 脸红: 'shy',
  担心: 'worried', 紧张: 'worried', 忧虑: 'worried',
  困惑: 'confused', 疑惑: 'confused', 没听懂: 'confused',
  疲惫: 'tired', 累了: 'tired', 敷衍: 'tired',
};

function normToken(raw, table, aliases) {
  if (typeof raw !== 'string') return { value: null, fixed: false };
  const s = raw.trim();
  if (table[s]) return { value: s, fixed: s !== raw };
  const alias = aliases[s];
  if (alias && table[alias]) return { value: alias, fixed: true, from: s };
  // 大小写 / 下划线 / 连字符归一化
  const canon = s.toLowerCase().replace(/[-\s]/g, '_');
  if (table[canon]) return { value: canon, fixed: canon !== raw };
  return { value: null, fixed: false };
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 校验并归一化一个计划。
 *
 * @param {any} input   LLM / mock 的原始输出（可以是已 parse 的 JSON）
 * @param {object} [opts]
 * @param {Set<string>} [opts.availableExpressions] 模型实际拥有的表达式名
 * @returns {{ ok: boolean, errors: string[], warnings: string[], plan: object|null }}
 */
export function validatePlan(input, opts = {}) {
  const errors = [];
  const warnings = [];

  /** @type {any} */
  let raw = input;

  // 有时候 LLM 会把 JSON 包在 markdown 代码块里
  if (typeof raw === 'string') {
    const stripped = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    try {
      raw = JSON.parse(stripped);
    } catch (e) {
      return {
        ok: false,
        errors: [`不是合法 JSON：${e.message}`],
        warnings,
        plan: null,
      };
    }
    warnings.push('输入是字符串，已自动解析 JSON');
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['计划必须是一个 JSON 对象'], warnings, plan: null };
  }

  /* ── turn_id ── */
  let turnId = raw.turn_id;
  if (!Number.isInteger(turnId) || turnId < 0) {
    warnings.push(`turn_id 缺失或非法（${JSON.stringify(raw.turn_id)}），已归零`);
    turnId = 0;
  }

  /* ── intent ── */
  let intent = '';
  if (typeof raw.intent !== 'string' || !raw.intent.trim()) {
    warnings.push('intent 缺失，已留空');
  } else {
    intent = raw.intent.trim().slice(0, LIMITS.intentMaxLen);
  }

  /* ── self_check.want_to_convey ── */
  const wantRaw = raw.self_check?.want_to_convey;
  let wantToConvey = [];
  if (!Array.isArray(wantRaw) || wantRaw.length === 0) {
    warnings.push('self_check.want_to_convey 缺失或为空 —— 没有它就无法测 H3 保真度，建议提示词里强制要求');
  } else {
    wantToConvey = wantRaw
      .filter((s) => typeof s === 'string' && s.trim())
      .map((s) => s.trim().slice(0, 24))
      .slice(0, LIMITS.maxWantToConvey);
    if (wantToConvey.length === 0) warnings.push('want_to_convey 里没有有效字符串');
  }

  /* ── utterance ── */
  let text = '';
  let prosody = { rate: 1, pitch_shift: 0, volume: 0.9, emphasis: [] };
  if (!raw.utterance || typeof raw.utterance !== 'object') {
    errors.push('缺少 utterance 对象');
  } else {
    if (typeof raw.utterance.text !== 'string') {
      errors.push('utterance.text 必须是字符串');
    } else {
      text = raw.utterance.text.trim();
      if (text.length > LIMITS.textMaxLen) {
        warnings.push(`utterance.text 超长（${text.length} > ${LIMITS.textMaxLen}），已截断`);
        text = text.slice(0, LIMITS.textMaxLen);
      }
      if (!text) warnings.push('utterance.text 是空字符串 —— 这一回合不会出声');
    }
    const p = raw.utterance.prosody;
    if (p && typeof p === 'object') {
      if (isNum(p.rate)) prosody.rate = clamp(p.rate, 0.5, 2);
      if (isNum(p.pitch_shift)) prosody.pitch_shift = clamp(p.pitch_shift, -1, 1);
      if (isNum(p.volume)) prosody.volume = clamp(p.volume, 0, 1);
      if (Array.isArray(p.emphasis)) {
        prosody.emphasis = p.emphasis.filter((s) => typeof s === 'string').slice(0, 8);
      }
    }
  }

  /* ── timeline ── */
  const mind = validateMind(raw.utterance?.mind, text, warnings);
  let behavior = opts.behavior ?? raw.utterance?.behavior;
  if (behavior !== undefined && (typeof behavior !== 'string' || !Object.hasOwn(BEHAVIORS, behavior))) {
    warnings.push('行为无法识别，保留对白');
    behavior = 'none';
  }
  const automatic = behavior !== undefined && behavior !== 'express';
  const body = automatic ? [] : validateBody(raw.body, text, warnings);
  const timeline = [];
  const events = automatic
    ? (Object.hasOwn(GESTURES,behavior) ? [{sem:behavior, t0:0, amp:'medium'}] : [])
    : raw.timeline ?? (body.length ? [] : null);
  if (!Array.isArray(events)) {
    errors.push('timeline 必须是数组');
  } else {
    if (events.length > LIMITS.maxTimeline) {
      warnings.push(`timeline 有 ${events.length} 条，超过上限 ${LIMITS.maxTimeline}，多余已丢弃`);
    }
    events.slice(0, LIMITS.maxTimeline).forEach((ev, i) => {
      const at = `timeline[${i}]`;
      if (!ev || typeof ev !== 'object') {
        errors.push(`${at} 不是对象`);
        return;
      }
      const semRes = normToken(ev.sem, GESTURES, SEM_ALIASES);
      if (!semRes.value) {
        errors.push(
          `${at}.sem 不认识：${JSON.stringify(ev.sem)}。可用：${Object.keys(GESTURES).join(' / ')}`,
        );
        return;
      }
      if (semRes.fixed) {
        warnings.push(`${at}.sem 已归一化：${JSON.stringify(ev.sem)} → "${semRes.value}"`);
      }

      const def = GESTURES[semRes.value];

      let t0 = ev.t0;
      if (!isNum(t0)) {
        warnings.push(`${at}.t0 非数字，已设为 0`);
        t0 = 0;
      }
      if (t0 < LIMITS.t0Min || t0 > LIMITS.t0Max) {
        warnings.push(`${at}.t0=${t0} 越界，已夹到 ${LIMITS.t0Min}~${LIMITS.t0Max}`);
        t0 = clamp(t0, LIMITS.t0Min, LIMITS.t0Max);
      }

      let dur = ev.dur ?? def.dur;
      if (!isNum(dur)) {
        warnings.push(`${at}.dur 非数字，用 token 默认 ${def.dur}s`);
        dur = def.dur;
      }
      if (dur < LIMITS.durMin || dur > LIMITS.durMax) {
        warnings.push(`${at}.dur=${dur} 越界，已夹到 ${LIMITS.durMin}~${LIMITS.durMax}`);
        dur = clamp(dur, LIMITS.durMin, LIMITS.durMax);
      }

      // 通道：给了就必须和 token 自带的通道一致；不一致以 token 为准并警告
      let ch = def.ch;
      if (ev.ch !== undefined) {
        if (!CHANNELS.includes(ev.ch)) {
          warnings.push(`${at}.ch "${ev.ch}" 不是合法通道，已用 token 自带通道 "${def.ch}"`);
        } else if (ev.ch !== def.ch) {
          warnings.push(
            `${at}.ch "${ev.ch}" 与 token "${semRes.value}" 所属通道 "${def.ch}" 不一致，已用后者`,
          );
        }
      }

      let amp;
      try {
        amp = resolveAmp(ev.amp);
      } catch (e) {
        warnings.push(`${at}.amp ${e.message}，已用 medium`);
        amp = { swing: 1, pose: 1 };
      }

      const event = { t0, dur, ch, sem: semRes.value, amp, ease: ev.ease ?? 'inout' };
      if (ev.accent != null) {
        const word = typeof ev.accent === 'string' ? ev.accent.trim() : '';
        if (word && word.length <= 12 && text.includes(word) && /[\p{L}\p{N}]/u.test(word)) event.accent = word;
        else warnings.push(at + '.accent 无法对应台词，沿用 t0');
      }
      if (ev.style != null) {
        if (MOTION_STYLES.includes(ev.style)) event.style = ev.style;
        else warnings.push(at + '.style 未知，按语气推断');
      }
      if (ev.hand != null) {
        if (HANDS.includes(ev.hand) && ['arm_l', 'arm_r'].includes(ch)) event.hand = ev.hand;
        else warnings.push(at + '.hand 不适用，沿用原动作');
      }
      timeline.push(event);
    });

    // 同一通道上时间重叠会互相打架，提示一下
    const byCh = {};
    for (const ev of timeline) {
      const channel = ev.hand ? (ev.hand === 'left' ? 'arm_l' : 'arm_r') : ev.ch;
      (byCh[channel] ||= []).push(ev);
    }
    for (const [ch, evs] of Object.entries(byCh)) {
      evs.sort((a, b) => a.t0 - b.t0);
      for (let i = 1; i < evs.length; i++) {
        if (evs[i].t0 < evs[i - 1].t0 + evs[i - 1].dur * 0.8) {
          warnings.push(
            `通道 "${ch}" 上 "${evs[i - 1].sem}" 和 "${evs[i].sem}" 时间重叠，会叠加成奇怪姿势；建议错开或合并`,
          );
        }
      }
    }
  }

  /* ── gaze ── */
  const gaze = [];
  if (raw.gaze !== undefined) {
    if (!Array.isArray(raw.gaze)) {
      warnings.push('gaze 不是数组，已忽略');
    } else {
      raw.gaze.slice(0, LIMITS.maxGaze).forEach((ev, i) => {
        const at = `gaze[${i}]`;
        if (!ev || typeof ev !== 'object') {
          warnings.push(`${at} 不是对象，已忽略`);
          return;
        }
        if (!GAZE_TARGETS.includes(ev.target)) {
          warnings.push(
            `${at}.target "${ev.target}" 不合法，可用 ${GAZE_TARGETS.join(' / ')}，已忽略该条`,
          );
          return;
        }
        gaze.push({
          t0: isNum(ev.t0) ? clamp(ev.t0, 0, LIMITS.t0Max) : 0,
          dur: isNum(ev.dur) ? clamp(ev.dur, LIMITS.durMin, LIMITS.durMax) : 1.2,
          target: ev.target,
        });
      });
    }
  }

  /* ── expression ── */
  const expression = [];
  const available = opts.availableExpressions ?? null;
  if (raw.expression !== undefined) {
    if (!Array.isArray(raw.expression)) {
      warnings.push('expression 不是数组，已忽略');
    } else {
      raw.expression.slice(0, LIMITS.maxExpression).forEach((ev, i) => {
        const at = `expression[${i}]`;
        if (!ev || typeof ev !== 'object') {
          warnings.push(`${at} 不是对象，已忽略`);
          return;
        }
        const t0 = isNum(ev.t0) ? clamp(ev.t0, 0, LIMITS.t0Max) : 0;
        const dur = isNum(ev.dur) ? clamp(ev.dur, LIMITS.durMin, LIMITS.durMax) : 1.4;
        const intensity = isNum(ev.intensity) ? clamp(ev.intensity, 0, 1) : 0.85;

        if (ev.emotion !== undefined) {
          const emo = normToken(ev.emotion, EMOTIONS, EMOTION_ALIASES);
          if (!emo.value) {
            warnings.push(
              `${at}.emotion 不认识：${JSON.stringify(ev.emotion)}。可用：${Object.keys(EMOTIONS).join(' / ')}，已忽略`,
            );
            return;
          }
          if (emo.fixed) {
            warnings.push(`${at}.emotion 已归一化：${JSON.stringify(ev.emotion)} → "${emo.value}"`);
          }
          if (available && !available.size) {
            warnings.push('模型没有任何表情通道，表情事件将被跳过');
          }
          expression.push({ t0, dur, emotion: emo.value, intensity });
          return;
        }

        if (ev.keys && typeof ev.keys === 'object') {
          const keys = {};
          for (const [name, v] of Object.entries(ev.keys)) {
            if (!isNum(v)) {
              warnings.push(`${at}.keys["${name}"] 不是数字，已忽略`);
              continue;
            }
            if (available && !available.has(name)) {
              warnings.push(`${at}.keys["${name}"] 模型没有这个表达式，已忽略`);
              continue;
            }
            keys[name] = clamp(v, 0, 1);
          }
          if (Object.keys(keys).length) expression.push({ t0, dur, keys });
          else warnings.push(`${at} 没有任何有效 keys，已忽略`);
          return;
        }

        warnings.push(`${at} 既没有 emotion 也没有 keys，已忽略`);
      });
    }
  }

  /* ── locomotion ── */
  let locomotion = null;
  if (raw.locomotion !== undefined && raw.locomotion !== null) {
    warnings.push('locomotion 本版未实现（根位移），已忽略。请填 null');
  }

  /* ── 额外字段 ── */
  const known = new Set([
    'turn_id', 'intent', 'self_check', 'utterance',
    'timeline', 'body', 'gaze', 'expression', 'locomotion',
  ]);
  for (const k of Object.keys(raw)) {
    if (!known.has(k)) warnings.push(`多余字段 "${k}" 已忽略`);
  }

  const plan = {
    turn_id: turnId,
    intent,
    self_check: { want_to_convey: wantToConvey },
    utterance: { text, prosody, ...(behavior ? { behavior } : {}), ...(mind ? { mind } : {}) },
    timeline,
    ...(body.length ? { body } : {}),
    gaze,
    expression,
    locomotion,
  };

  return { ok: errors.length === 0, errors, warnings, plan };
}
