import { GESTURES, GESTURE_TOKENS, resolveAmp } from './gestures.js';
import { compileNpcPlan } from './motion.js';

// 键位只负责选择动作。识别侧可以独立渲染同一套标准姿态作参考，不接收按键。
export const PLAYER_ACTIONS = Object.freeze([
  { key: '1', token: 'wave', label: '挥手' },
  { key: '2', token: 'nod', label: '点头', dur: 0.82 },
  { key: '3', token: 'thumbs_up', label: '竖拇指' },
  { key: '4', token: 'raise_hand', label: '举手' },
  { key: '5', token: 'shrug', label: '耸肩' },
  { key: '6', token: 'shake', label: '摇头', dur: 1.02 },
  { key: '7', token: 'palm_up', label: '摊手' },
  { key: '8', token: 'hand_chest', label: '手放心口' },
  { key: '9', token: 'lean_forward', label: '前倾' },
  { key: '0', token: 'lean_back', label: '后仰' },
]);

// 仅用于玩家感知模板，不向 NPC 的动作生成词表增加可绕过目标校验的指令。
export const OBSERVED_GESTURES = Object.freeze([...GESTURE_TOKENS,'reach_out']);

export function playerGestureDuration(token, rate = 1) {
  const duration = token === 'reach_out' ? 1.35 : PLAYER_ACTIONS.find(a => a.token === token)?.dur ?? GESTURES[token]?.dur;
  return duration / (Number.isFinite(rate) ? Math.max(0.75,Math.min(1.3,rate)) : 1);
}

export function compilePlayerGesture(token, seed, { rate = 1, strength = 1 } = {}) {
  const base = token === 'reach_out' ? 'point_forward' : token;
  const def = GESTURES[base];
  if (!Object.hasOwn(GESTURES, base)) return null;
  const dur = playerGestureDuration(token);
  const compiled = compileNpcPlan({
    turn_id: 1, intent: '玩家动作', self_check: { want_to_convey: ['示意'] },
    utterance: { text: '' },
    timeline: [{ t0: 0, dur, ch: def.ch, sem: base, amp: resolveAmp('medium') }],
  }, { seed });
  const { bones } = compiled.gestures[0];
  const hold = [[0, 0], [0.34, 1], [0.66, 0.93], [1, 0]];
  const late = [[0, 0], [0.10, 0], [0.42, 1], [0.72, 0.97], [1, 0]];
  const curve = (axis, deg, keys = hold) => ({ axis, deg, keys });
  if (token === 'reach_out') {
    // 低于指向动作，肘部留余量，手腕与肩错峰起落。
    compiled.gestures[0].token = token;
    bones.rightUpperArm = [{aim:{elev:-36,azim:77,twist:-12},amp:1,keys:hold}];
    bones.rightLowerArm = [curve('bend',32),curve('right',16,late)];
    bones.rightHand = [curve('up',-10,late),curve('forward',-13,late)];
    bones.rightShoulder = [curve('up',-7)];
    bones.spine = [curve('right',-4)];
  } else if (token === 'thumbs_up') {
    // 肘在身前，拇指朝上。curl 是四指实际弯曲角，按掌部可见性进入识别。
    bones.rightUpperArm[0].aim = { elev: -39, azim: 60, twist: 12 };
    bones.rightUpperArm[0].amp = 1;
    bones.rightLowerArm = [curve('forward', -51), curve('bend', 60), curve('right', 15)];
    bones.rightHand = [curve('forward', -24, late), curve('up', 10, late), curve('curl', 76, late)];
  } else if (token === 'raise_hand') {
    bones.rightUpperArm[0].aim.elev = 65;
    bones.rightLowerArm = [curve('forward', -22), curve('bend', 11), curve('right', 84, late)];
    bones.rightHand = [curve('up', 7, late)];
  } else if (token === 'hand_chest') {
    // 以胸前为落点的动作不加随机抬臂偏移，避免手掌穿过衣服。
    bones.rightUpperArm[0].aim = { elev: -47, azim: 20, twist: -59 };
    bones.rightUpperArm[0].amp = 1;
    const settle = [[0, 0], [0.35, 1], [0.68, 1], [1, 0]];
    bones.rightLowerArm = [curve('forward', -32, settle), curve('bend', 133, settle), curve('right', 74, settle)];
    bones.rightHand = [curve('forward', 28, late), curve('up', -30, late)];
    bones.head = [curve('right', -5, late)];
  } else if (token === 'palm_up') {
    bones.leftHand = [curve('up', -9, late)];
    bones.rightHand = [curve('up', 12, hold)];
  } else if (token === 'shrug') {
    bones.leftShoulder = [curve('forward', 9)];
    bones.rightShoulder = [curve('forward', -6, late)];
    bones.head = [curve('forward', 7, late)];
  } else if (token === 'nod' || token === 'shake') {
    // 头部先启动，颈部随后跟进。结尾减弱，避免匀速往返。
    const nod = token === 'nod';
    const axis = nod ? 'right' : 'up';
    const beats = nod ? [[0,0],[0.12,0.1],[0.43,-1],[0.78,0.18],[1,0]]
      : [[0,0],[0.22,1],[0.53,-0.9],[0.82,0.38],[1,0]];
    bones.head = [curve(axis, nod ? 14 : 16, beats)];
    bones.neck = [curve(axis, 5, beats.map(([p, v]) => [p && p < 1 ? p + 0.04 : p, v]))];
  } else if (token === 'lean_forward' || token === 'lean_back') {
    const s = token === 'lean_forward' ? 1 : -1;
    bones.spine = [curve('right', -8 * s)];
    bones.chest = [curve('right', -6 * s, late)];
    bones.head = [curve('right', 6 * s, late)];
  }
  // 先完成各部位的姿态修正，再调整节奏和开放程度。胸前落点和手指抓形保持不变。
  const clip = compiled.gestures[0];
  if (rate !== 1) {
    const adjusted = playerGestureDuration(token, rate);
    compiled.durationMs += Math.round((adjusted-clip.dur)*1000);
    clip.dur = adjusted;
  }
  if (Number.isFinite(strength) && strength !== 1) {
    const factor = Math.max(0.74, Math.min(1.22, strength));
    for (const [bone, curves] of Object.entries(bones)) {
      if (token === 'hand_chest' && bone !== 'head') continue;
      for (const curve of curves) {
        if (curve.aim) curve.amp = Math.min(1.15, (curve.amp ?? 1) * (1 + (factor-1) * 0.55));
        else if (curve.axis !== 'curl') {
          const scale = /Arm|Hand/.test(bone) ? 0.48 : 1;
          curve.deg *= 1 + (factor-1) * scale;
        }
      }
    }
  }
  return compiled;
}
