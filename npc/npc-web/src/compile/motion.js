import { compileMind, shapePose, shapeStyle } from './mind.js';
import { compileBody } from './body.js';
import { compilePlan, sampleCompiled } from './compile.js';
import { syllabify, MS_PER_SYLLABLE } from './visemes.js';

// 时间均以秒为单位。只在 NPC 侧编译，玩家输入、识别模板和旧计划对照组共用原编译器。
const styles = {
  soft:    { attack: 0.37, release: 0.32, hz: 1.35, energy: 0.68, lag: 0.065 },
  natural: { attack: 0.30, release: 0.27, hz: 1.90, energy: 1, lag: 0.045 },
  brisk:   { attack: 0.24, release: 0.22, hz: 2.50, energy: 1.15, lag: 0.030 },
};
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function inferStyle(plan, at) {
  const mood = plan.expression?.find(e => e.t0 <= at && at < e.t0 + e.dur)?.emotion;
  const rate = plan.utterance?.prosody?.rate ?? 1;
  if (['tired', 'sad', 'worried', 'shy', 'relaxed', 'thinking'].includes(mood) || rate < 0.94) return 'soft';
  if (['happy', 'surprised', 'angry', 'amused'].includes(mood) || rate > 1.1) return 'brisk';
  return 'natural';
}

// 与 speechSynthesis.charIndex 一致，索引用 UTF-16。拉丁词内部共用同一个起点。
function speechGrid({ text, prosody }) {
  const grid = [];
  let ms = 0;
  for (const unit of syllabify(text)) {
    for (let i = 0; i < unit.ch.length; i++) grid.push(ms / (prosody?.rate ?? 1));
    ms += unit.kind === 'syllable' ? MS_PER_SYLLABLE * (unit.syllables ?? 1) : unit.long ? 260 : 90;
  }
  return grid;
}

function nearestWord(text, grid, word, expected) {
  if (!word) return null;
  let best = null;
  for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) {
    const t = grid[i] / 1000;
    if (best == null || Math.abs(t - expected) < Math.abs(best - expected)) best = t;
  }
  return best;
}

function mirror(g) {
  const mirrored = {};
  for (const [name, curves] of Object.entries(g.bones)) {
    const dest = name.replace(/^(left|right)/, s => s === 'left' ? 'right' : 'left');
    // aim 的方位和 bend 已经由骨骼局部系处理。镜像只需反转横滚和偏航。
    mirrored[dest] = curves.map(c => ['forward', 'up'].includes(c.axis) ? { ...c, deg: -c.deg } : c);
  }
  g.bones = mirrored;
  g.ch = g.ch === 'arm_r' ? 'arm_l' : 'arm_r';
  if (g.token === 'wave' || g.token === 'wave_left') g.token = g.ch === 'arm_l' ? 'wave_left' : 'wave';
}

// 给每个关节分配独立的准备、重拍、回收相位。绝不改写共用的模板 keys。
function shape(g, profile) {
  const { energy, hz, lag, attack, release } = profile;
  const wave = ['wave', 'wave_left'].includes(g.token);
  const arms = Object.keys(g.bones).filter(b => b.endsWith('UpperArm'));
  const rise = Math.min(attack, 0.42 / g.dur);
  const fall = Math.min(release, 0.40 / g.dur);
  const free = 1 - rise - fall;
  const strength = Math.min(1.35, g.amp * energy);
  for (const [bone, curves] of Object.entries(g.bones)) {
    const delay = bone.endsWith('LowerArm') ? lag : 0;
    for (const c of curves) {
      if (wave && c.axis === 'forward' && c.role === 'swing') {
        // 摆动次数按可用时间和节奏求解，最后一摆减弱，前臂先立起再挥动。
        const start = rise + lag;
        const end = 1 - fall;
        const n = clamp(1 + Math.round((end - start) * g.dur * hz * 2), 2, 18);
        c.keys = [[0, 0], [start * 0.7, 0]];
        for (let i = 0; i < n; i++) {
          c.keys.push([start + (end - start) * i / (n - 1), (i % 2 ? -1 : 1) * (1 - 0.22 * i / (n - 1))]);
        }
        c.keys.push([1, 0]);
        c.deg = Math.sign(c.deg) * 15 * strength;
        // 前臂摆过中点后，手腕才跟到。末摆减弱，避免手指像直杆一样扫过头顶。
        const hand = bone.replace('LowerArm', 'Hand');
        const phase = Math.min(0.055 / g.dur, fall * 0.45);
        g.bones[hand] = [{
          axis: 'up', deg: -Math.sign(c.deg) * 10 * strength,
          keys: c.keys.map(([p, v]) => [p === 0 || p === 1 ? p : p + phase, v]),
        }];
        g.strokes = n;
      } else {
        // 将原有极值映射到新的时刻，保留摇头、挠头等动作的内部顺序。
        const first = c.keys[1][0], last = c.keys.at(-2)[0];
        c.keys = c.keys.map(([p, v]) => {
          if (p === 0 || p === 1) return [p, v];
          const u = (p - first) / (last - first || 1);
          return [rise + u * free + delay * (1 - u), v];
        });
        if (c.role === 'swing') c.deg *= energy;
        if (wave && c.role === 'pose' && c.axis === 'forward') {
          c.deg = Math.sign(c.deg) * 82;
        }
        if (wave && c.aim) {
          c.aim.elev = 9;
          // 抬臂高度留足余量，防止随机幅度叠加沉肘后跌到肩线下。
          c.amp = Math.max(c.amp, 0.97);
          // 手掌摆动时手肘略微下沉，保持动作的支撑点。
          c.keys = [[0, 0], [rise, 1], [1 - fall, 1 - 0.055 * strength], [1, 0]];
        }
        if (c.aim) {
          // 限制到位度过冲，尤其是高举手的大臂。
          c.amp = clamp(c.amp, 0.83, Math.min(1.15, 160 / Math.max(1, c.aim.elev + 72)));
        }
      }
    }
  }
  // 在屈肘之后沿前臂长轴转掌，保持肘的位置。手掌先于落臂放松。
  if (wave || g.token === 'palm_up') {
    for (const arm of arms) {
      const lower = g.bones[arm.replace('UpperArm', 'LowerArm')];
      lower.push({ axis: 'right', deg: wave ? 83 : 128,
        keys: [[0, 0], [rise + lag, 1], [1 - fall, 0.95], [1, 0]] });
    }
  }
  // 肩先带动上臂，胸口轻微转向，给单臂动作一个身体重心。
  if (arms.length === 1) {
    const right = g.ch === 'arm_r';
    const sign = right ? 1 : -1;
    const lift = clamp((g.bones[arms[0]][0].aim.elev + 72) / 100, 0, 1);
    const keys = [[0, 0], [rise * 0.8, 1], [1 - fall, 0.65], [1, 0]];
    g.bones[right ? 'rightShoulder' : 'leftShoulder'] = [
      { axis: 'forward', deg: sign * (4 - 8 * lift * strength), keys },
    ];
    g.bones.chest = [{ axis: 'up', deg: sign * 4 * strength, keys }];
  }
  if (g.accent && arms.length) {
    // 重音附近轻微下压再回弹，鼓点不依赖预录动画。
    const beat = rise;
    const keys = [[0, 0], [beat * 0.66, -0.28], [beat, 1], [beat + Math.min(0.22, 0.24 / g.dur), 0], [1, 0]];
    (g.bones.chest ??= []).push({ axis: 'right', deg: -3 * strength, keys });
  }
}

export function compileNpcPlan(plan, opts = {}) {
  const out = compilePlan(plan, { ...opts, preserveAimKeys: true });
  const grid = speechGrid(plan.utterance);
  const mind = compileMind(plan.utterance, grid, out.speechMs, opts.distance, plan.expression, opts.availableExpressions);
  out.motion = mind ? { grid, mind } : { grid };
  let end = Math.max(out.speechMs / 1000, ...[...out.gaze, ...out.expressions].map(e => e.t0 + e.dur));
  if (mind) end = Math.max(end, mind.end);
  for (const [i, g] of out.gestures.entries()) {
    const ev = plan.timeline[i];
    if (ev.hand && (ev.hand === 'left') !== (g.ch === 'arm_l')) mirror(g);
    g.style = ev.style ?? inferStyle(plan, ev.t0);
    const style = ev.style ? styles[g.style] : shapeStyle(styles[g.style], mind, ev.t0);
    const arm = g.ch.startsWith('arm');
    const wave = g.token.startsWith('wave');
    g.dur = Math.max(wave ? 1.05 : arm ? 0.85 : 0.36, g.dur);
    const prep = Math.min(style.attack * g.dur, 0.42);
    const at = nearestWord(plan.utterance.text, grid, ev.accent, ev.t0 + prep);
    // 留给跟随滤波约 50ms。句首不足以准备时从零起手，不瞬移到峰值。
    if (at != null) {
      g.accent = ev.accent;
      g.t0 = Math.max(0, at - prep - 0.05);
    } else g.t0 = ev.t0;
    shape(g, style);
    end = Math.max(end, g.t0 + g.dur);
  }
  out.motion.bridges = linkArms(out);
  if (plan.body?.length) {
    out.motion.body = compileBody(plan.body, pose => {
      const at = nearestWord(plan.utterance.text, grid, pose.accent, pose.at) ?? pose.at;
      return { at, style: inferStyle(plan, at), ...shapePose(pose, mind, at) };
    }, opts.distance, out.gestures);
    for (const track of out.motion.body) end = Math.max(end, track.keys.at(-1).t);
  }
  out.durationMs = Math.ceil(end * 1000) + 420;
  return out;
}

// 仅衔接先后使用同一只手的动作。停顿变长时逐渐恢复原本的收手和起手，
// 避免只差一帧就从完全悬停变为完全垂下。大范围同时发力留给原有混合器。
function linkArms(out) {
  const bridges = [];
  const smooth = x => { x = clamp(x,0,1); return x*x*(3-2*x); };
  for (const side of ['left', 'right']) {
    const upper = side + 'UpperArm';
    const gestures = out.gestures.filter(g => g.ch.startsWith('arm') && g.bones[upper]).sort((a,b) => a.t0-b.t0);
    for (let i=1; i<gestures.length; i++) {
      const a = gestures[i-1], b = gestures[i];
      const finish = a.t0 + a.dur;
      const gap = b.t0 - finish;
      const overlap = -gap / Math.min(a.dur,b.dur);
      const weight = (1-smooth((gap-0.12)/0.52)) * (1-smooth((overlap-0.22)/0.22));
      if (!weight) continue;
      // 在相邻动作都没有额外占用时才接管。保留第三段同时进行的动作。
      const start = Math.min(b.t0, a.t0 + a.dur*a.bones[upper][0].keys.at(-2)[0]);
      const end = Math.max(finish, b.t0 + b.dur*b.bones[upper][0].keys[1][0]);
      if (gestures.some(g => g!==a && g!==b && g.t0<end && g.t0+g.dur>start)) continue;
      const from = sampleCompiled(out,start*1000).bones;
      const to = sampleCompiled(out,end*1000).bones;
      const tracks = {};
      for (const suffix of ['Shoulder','UpperArm','LowerArm','Hand']) {
        const bone = side + suffix;
        if (!a.bones[bone] && !b.bones[bone]) continue;
        // 耸肩等独立动作保持原曲线，不能被手臂的端点快照覆盖。
        if (suffix==='Shoulder' && out.gestures.some(g => g!==a && g!==b &&
            g.bones[bone] && g.t0<end && g.t0+g.dur>start)) continue;
        tracks[bone] = { from:from[bone] ?? [], to:to[bone] ?? [] };
      }
      bridges.push({start,end,weight,tracks});
    }
  }
  return bridges;
}
