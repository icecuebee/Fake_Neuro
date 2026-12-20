import { BODY_PARTS } from '../plan/body.js';

const clamp = x => Math.max(0, Math.min(1, x));
const ease = x => x * x * x * (10 + x * (6 * x - 15));
const axis = (axis, deg) => ({ axis, deg });

// 将归一化的意图投影到本项目局部坐标系。正偏航指向人物左侧。
// 分解胸椎/颈椎的贡献，避免所有转动挤在一个关节上。
function solve(part, v, space) {
  if (part === 'head') {
    const { tilt = 0, turn = 0, nod = 0 } = v;
    return {
      neck: [axis('up', -7 * turn), axis('right', -4 * nod), axis('forward', 3 * tilt)],
      head: [axis('up', -16 * turn), axis('right', -13 * nod), axis('forward', 13 * tilt)],
    };
  }
  if (part === 'torso') {
    const { lean = 0, shift = 0, turn = 0 } = v;
    const forward = lean > 0 ? lean * space : lean;
    return {
      spine: [axis('right', -6 * forward), axis('forward', 6 * shift), axis('up', -5 * turn)],
      chest: [axis('right', -5 * forward), axis('forward', 4 * shift), axis('up', -10 * turn)],
    };
  }
  if (part === 'shoulders') {
    const bones = {};
    for (const side of ['left', 'right']) {
      if (v[side] != null) bones[side + 'Shoulder'] = [axis('forward', (side === 'left' ? 1 : -1) * (-4 + 13 * v[side]))];
    }
    return bones;
  }
  // 抬高与外展共同决定方向。肘越弯，越限制朝身体中线内收，减小穿身风险。
  const { lift = 0, open = 0.4, fold = 0 } = v;
  const rest = part === 'left' ? 17 : 14;
  const h = lift * space, activation = clamp(3 * h + fold);
  const aim = {
    elev: -72 + h * 111,
    azim: (part === 'left' ? 7 : 6) + activation * (1 - open) * (68 - 28 * fold),
    twist: -25 * fold * open,
  };
  // 伸手解释时适当翻掌，手臂靠近休息位则自然垂下。掌心转动在屈肘之后。
  const offer = clamp((h * 1.35 + fold * 0.7) * (0.6 + 0.7 * open));
  const sign = part === 'left' ? 1 : -1;
  return {
    [part + 'UpperArm']: [{ aim, amp: 1 }],
    [part + 'LowerArm']: [
      axis('forward', sign * 28 * offer * (1 - h)),
      axis('bend', rest + (112 - rest) * fold),
      axis('right', 133 * offer),
    ],
    [part + 'Hand']: [axis('up', -sign * 10 * offer)],
  };
}

// 长停顿要留够最慢动作的收势、短暂静止与再次准备时间。
const restGap = 1.95;
export function compileBody(poses, timing, distance, gestures = []) {
  // 模型给出的肩部姿态优先。没有指定时，由同侧举臂带动肩胛，静止侧不参与。
  const follow = new Set(['left', 'right'].filter(side =>
    !poses?.some(p => p.shoulders?.[side] != null) && !gestures.some(g => g.bones[side + 'Shoulder'])));
  const byBone = new Map();
  const space = Number.isFinite(distance) ? 0.65 + 0.35 * clamp((distance - 0.5) / 1.1) : 1;
  for (const raw of poses ?? []) {
    const { at, style, pose = raw, tempo: speed = 1, hold: dwell = 1 } = timing(raw);
    const tempo = Math.min(1.32, (style === 'soft' ? 1.22 : style === 'brisk' ? 0.81 : 1) * speed);
    for (const part of Object.keys(BODY_PARTS)) {
      if (!pose[part]) continue;
      const solved = solve(part, pose[part], space);
      if (follow.has(part)) {
        const lift = (pose[part].lift ?? 0) * space;
        solved[part + 'Shoulder'] = [axis('forward', (part === 'left' ? 1 : -1) * (-4 + 8 * lift))];
      }
      for (const [bone, curves] of Object.entries(solved)) {
        const arm = part === 'left' || part === 'right';
        const lead = bone.endsWith('Shoulder') ? 0.085 : bone.endsWith('UpperArm') ? 0.045
          : bone.endsWith('Hand') ? -0.05 : bone === 'spine' ? 0.045 : bone === 'neck' ? 0.028 : 0;
        // 大幅抬臂给更多准备时间。柔和动作停得略久，收势比发力慢。
        const reach = (arm ? 0.38 + 0.19 * (pose[part].lift ?? 0) : 0.31) * tempo;
        const t = Math.max(reach * 0.8, at - 0.05) - lead * tempo;
        const hold = (arm ? 0.30 : 0.21) * tempo * dwell;
        const release = reach * (arm ? 1.18 : 1.12);
        const track = byBone.get(bone) ?? { bone, part, points: [] };
        track.points.push({ t, reach, hold, release, curves });
        byBone.set(bone, track);
      }
    }
  }
  for (const track of byBone.values()) {
    const points = [];
    for (const p of track.points.sort((a, b) => a.t - b.t)) {
      const prev = points.at(-1);
      // 几乎同时指定同一骨，后者覆盖；避免生成只有几毫秒的折返。
      if (prev && p.t - prev.t < 0.095) points.pop();
      points.push(p);
    }
    track.keys = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i], prev = points[i - 1], next = points[i + 1];
      // 大停顿回到休息位。两侧的准备与回收必须留有空隙。
      if (!prev || p.t - prev.t > restGap) track.keys.push({ t: Math.max(0, p.t - p.reach) });
      track.keys.push({ t: p.t, curves: p.curves });
      if (!next || next.t - p.t > restGap) {
        // 两段慢动作相接时，压缩静止时间，避免回收和下一段准备的时间倒置。
        const hold = next ? Math.min(p.hold, next.t - next.reach - p.t - p.release - 0.04) : p.hold;
        track.keys.push({ t: p.t + hold, curves: p.curves }, { t: p.t + hold + p.release });
      } else {
        // 重拍相距较远时先稳住姿态，再向下一拍过渡。
        const dwell = next.t - p.t - next.reach * 1.55;
        if (dwell > 0.12) track.keys.push({ t: p.t + Math.min(0.48, dwell), curves: p.curves });
      }
    }
    delete track.points;
  }
  return [...byBone.values()];
}

// 相邻两段同向时按实际间隔衔接速度，折返和停留处速度归零。
// 使用相邻斜率的调和平均，限制在两拍的目标之间，避免越过关节上限。
function slope(a, b) {
  return a * b > 0 ? 2 * a * b / (a + b) : 0;
}
function between(keys, i, u) {
  const before = keys[i - 2], a = keys[i - 1], b = keys[i], after = keys[i + 1];
  const dt = b.t - a.t;
  return a.curves.map((curve, j) => {
    const interpolate = field => {
      const value = k => field ? k.curves[j].aim[field] : k.curves[j].deg;
      const x = value(a), y = value(b), v = (y - x) / dt;
      if (v === 0) return x;
      const start = before?.curves ? slope((x - value(before)) / (a.t - before.t), v) : 0;
      const end = after?.curves ? slope(v, (value(after) - y) / (after.t - b.t)) : 0;
      return x + (y - x) * u * u * (3 - 2 * u)
        + dt * u * (1 - u) * ((1 - u) * start - u * end);
    };
    if (!curve.aim) return { axis: curve.axis, deg: interpolate(), w: 1 };
    const aim = { elev: interpolate('elev'), azim: interpolate('azim'), twist: interpolate('twist') };
    return { aim, amp: 1, w: 1 };
  });
}

// 姿态在重拍点间平滑插值。与 timeline 同时控制一根骨时，以占用权重淡入淡出，
// 同一根骨的目标角不会简单相加，没被指定的部位保留原有动作。
export function sampleBody(tracks, t, bones, active) {
  for (const { bone, keys, part } of tracks) {
    if (t <= keys[0].t || t >= keys.at(-1).t) continue;
    const i = keys.findIndex(p => p.t > t);
    const a = keys[i - 1], b = keys[i];
    if (!a.curves && !b.curves) continue;
    const token = 'body:' + part;
    if (!active.includes(token)) active.push(token);
    const u = clamp((t - a.t) / (b.t - a.t));
    if (a.curves && b.curves) {
      bones[bone] = between(keys, i, u);
      continue;
    }
    const f = ease(u);
    const wa = a.curves ? 1 - f : 0, wb = b.curves ? f : 0;
    if (wa + wb < 0.0001) continue;
    const result = [];
    if (wa + wb < 1) for (const c of bones[bone] ?? []) result.push({ ...c, w: c.w * (1 - wa - wb) });
    if (wa) for (const c of a.curves) result.push({ ...c, w: wa });
    if (wb) for (const c of b.curves) result.push({ ...c, w: wb });
    bones[bone] = result;
  }
}
