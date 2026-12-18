import { expandEmotion } from './emotions.js';
import { MIND_NAMES, validateMind } from '../plan/mind.js';

// 表演参数为设计取值，描述虚拟角色的动作倾向。开合与能量相对平静可正可负。
// 同一心态可以作用于完全不同的姿势，参数不包含具体手势和骨骼角度。
const profiles = {
  nervous:  { openness: -0.65, energy: -0.12, tension: 1.00, hesitation: 0.38 },
  excited:  { openness:  1.00, energy:  1.00, tension: 0.08, hesitation: 0.00 },
  tired:    { openness: -0.38, energy: -1.00, tension: 0.02, hesitation: 0.04, fatigue: 1 },
  calm:     { openness:  0.00, energy:  0.00, tension: 0.00, hesitation: 0.00 },
  eager:    { openness:  0.95, energy:  0.95, tension: 0.16, hesitation: 0.00 },
  hesitant: { openness: -0.36, energy: -0.42, tension: 0.48, hesitation: 1.00 },
  guarded:  { openness: -0.96, energy: -0.20, tension: 0.98, hesitation: 0.28 },
  caring:   { openness:  0.76, energy: -0.68, tension: 0.04, hesitation: 0.15 },
  shy:      { openness: -0.62, energy: -0.65, tension: 0.38, hesitation: 0.78 },
  firm:     { openness:  0.22, energy:  0.72, tension: 0.66, hesitation: 0.00 },
};
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
function ramp(t, from, to) {
  const u = clamp((t - from) / (to - from));
  return u * u * (3 - 2 * u);
}

export function compileMind(utterance, grid, speechMs, distance, expressions, available) {
  const m = validateMind(utterance.mind, utterance.text);
  if (!m?.intensity) return null;
  const { state, intensity, pivot, to } = m;
  // 同词重复时，转折取后一次。头部先变，重心稍后跟上。
  const index = pivot ? utterance.text.lastIndexOf(pivot) : -1;
  const pivotSec = index >= 0 ? grid[index] / 1000 : null;
  const duration = Math.max(0.85, speechMs / 1000);
  const release = 0.43 + (1 - profiles[to ?? state].energy) * 0.12;
  // 有明确的脸部表演时保留原计划，允许嘴上带笑、身体却很戒备。
  const faces = { nervous: 'worried', excited: 'happy', tired: 'tired', calm: 'relaxed', eager: 'happy', hesitant: 'thinking',
    guarded: 'skeptical', shy: 'shy', caring: 'worried', firm: 'neutral' };
  const face = key => expandEmotion(faces[key], 0.76 * intensity, available).values;
  const fallbackFace = expressions?.length ? null : [face(state), face(to ?? state)];
  return {
    still: utterance.behavior === 'none',
    state, intensity, to, pivot, pivotSec, fallbackFace, duration, end: duration + release,
    space: Number.isFinite(distance) ? 0.48 + 0.52 * clamp((distance - 0.5) / 1.1) : 1,
    label: MIND_NAMES[state] + (to ? ' → ' + MIND_NAMES[to] + '（“' + pivot + '”）' : ''),
  };
}

function transition(m, t) {
  return m.to ? ramp(t, m.pivotSec - 0.18, m.pivotSec + 0.25) : 0;
}

export function traits(m, t) {
  const a = profiles[m.state], b = profiles[m.to ?? m.state];
  const blend = transition(m, t);
  const mix = key => m.intensity * ((a[key] ?? 0) * (1 - blend) + (b[key] ?? 0) * blend);
  return { openness: mix('openness'), energy: mix('energy'),
    tension: mix('tension'), hesitation: mix('hesitation'), fatigue: mix('fatigue') };
}

// 只改变模型本来就用到的手臂。保持原重音时刻，调整预备时长和到位后的停留。
export function shapePose(pose, m, at) {
  if (!m) return { pose, tempo: 1, hold: 1 };
  const { openness, energy, hesitation, tension } = traits(m, at);
  const shaped = { ...pose };
  for (const side of ['left', 'right']) {
    const arm = pose[side];
    if (!arm) continue;
    const lift = arm.lift ?? 0, fold = arm.fold ?? 0;
    const engaged = clamp(2 * lift + fold);
    shaped[side] = {
      lift: clamp(lift * (1 + 0.24 * openness + 0.17 * energy - 0.14 * hesitation)),
      open: clamp((arm.open ?? 0.4) + 0.26 * openness * engaged),
      fold: clamp(fold + engaged * (0.13 * tension - 0.08 * openness)),
    };
  }
  return { pose: shaped, tempo: 1 - 0.14 * energy + 0.08 * hesitation,
    hold: 1 + 0.48 * hesitation - 0.19 * energy };
}

// 已有语义动作保留可辨识的关键形状，显式风格优先。
export function shapeStyle(style, m, at) {
  if (!m) return style;
  const { energy, hesitation, openness } = traits(m, at);
  const pace = 1 + 0.18 * energy - 0.16 * hesitation;
  return { ...style,
    energy: style.energy * (1 + 0.15 * energy + 0.12 * openness),
    hz: style.hz * pace,
    attack: clamp(style.attack / pace, 0.19, 0.39),
    release: clamp(style.release / pace, 0.18, 0.33),
  };
}

// 小幅连续姿态叠加在已编排动作之下。已有同轴动作时降低贡献，不再生成第二个手势。
export function sampleMind(m, t, bones, active, expressions) {
  if (!m || t <= 0 || t >= m.end) return;
  const face = traits(m, t + 0.065), body = traits(m, t - 0.07);
  const settle = 1 - ramp(t, m.duration, m.end);
  const intro = Math.min(0.48, m.duration * 0.36);
  const head = ramp(t, 0, intro) * settle;
  const trunk = ramp(t, 0.06, intro + 0.13) * settle;
  // 开口时视线略偏，组织好措辞后重新面对对方。避免整句话保持同一歪头姿态。
  const opening = 1 - ramp(t, intro, Math.min(m.duration, intro + 0.85));
  const later = m.to ? transition(m, t) * (1 - ramp(t, m.pivotSec + 0.36, m.pivotSec + 1.04)) : 0;
  const pause = Math.max(opening, later);
  if (m.fallbackFace) {
    const [a, b] = m.fallbackFace;
    const k = transition(m, t + 0.065);
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      expressions[key] = ((a[key] ?? 0) * (1 - k) + (b[key] ?? 0) * k) * head;
    }
  }
  if (m.still) return;
  const beat = m.pivotSec ?? Math.min(m.duration * 0.58, 1.25);
  const emphasis = ramp(t, beat - 0.19, beat + 0.10) * (1 - ramp(t, beat + 0.10, beat + 0.42));
  const lean = body.openness * (body.openness > 0 ? m.space : 1);
  const engaged = Math.max(0, face.energy);
  const add = (bone, axis, delta) => {
    if (Math.abs(delta) < 0.001) return;
    const list = bones[bone] ??= [];
    const occupied = list.reduce((v, c) => c.axis === axis ? v + Math.abs(c.deg * c.w) / 10 : v, 0);
    list.push({ axis, deg: delta * (1 - 0.70 * clamp(occupied)), w: 1 });
    const token = bone === 'head' || bone === 'neck' ? 'body:head' : 'body:torso';
    if (!active.includes(token)) active.push(token);
  };
  add('spine', 'right', (-5.5 * lean - 8 * body.fatigue) * trunk);
  add('chest', 'right', (-4 * lean + 2 * body.hesitation * pause) * trunk);
  add('chest', 'up', (4.8 * body.tension + 2 * body.hesitation * pause) * trunk);
  // 犹豫时自由手势微微收住，再顺着下一拍展开。没有主动抬臂时不添加手势。
  const retreat = 0.28 * body.hesitation * ramp(t, intro, intro + 0.22)
    * (1 - ramp(t, intro + 0.24, intro + 0.53));
  if (retreat > 0) for (const side of ['left', 'right']) {
    if (!active.includes('body:' + side)) continue;
    for (const curve of bones[side + 'UpperArm'] ?? []) {
      if (curve.aim) curve.amp *= 1 - retreat;
    }
  }
  const down = face.hesitation * (0.32 + 0.68 * pause);
  const pitch = (3.5 * face.energy - 7 * face.fatigue - 11 * down - 7 * emphasis * engaged) * head;
  add('neck', 'right', 0.32 * pitch);
  add('head', 'right', 0.68 * pitch);
  add('head', 'up', (-13 * face.hesitation * pause - 3 * face.tension) * head);
  add('head', 'forward', (7 * face.hesitation * pause - 6 * Math.max(0, -face.energy) * Math.max(0, face.openness)) * head);
}
