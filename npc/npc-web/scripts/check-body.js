import assert from 'node:assert/strict';
import { validatePlan } from '../src/plan/validate.js';
import { compileNpcPlan } from '../src/compile/motion.js';
import { sampleCompiled } from '../src/compile/compile.js';
import { phrasePoses } from '../src/brain/phrasePoses.js';
import { tokenCn } from '../src/brain/selfState.js';
import { createPlayer } from '../src/play/player.js';

let n = 0;
function check(pass, message) {
  assert.ok(pass, message);
  n++;
}
const text = '先看左边，然后看右边。你觉得呢？';
const raw = { turn_id: 4, intent: '询问', self_check: { want_to_convey: ['选择'] }, utterance: { text } };
const validate = (body, extra) => validatePlan({ ...raw, body, ...extra });
const poses = phrasePoses(text);
const valid = validate(poses);
check(valid.ok && !valid.warnings.length, '纯姿态计划通过');
check(!valid.plan.timeline.length, '不依赖动作词表');
const c = compileNpcPlan(valid.plan);
check(!c.gestures.length && c.motion.body.length === 12, '包含双腕的十二轨独立');
check(poses[0].left.lift > poses[0].right.lift && poses[1].left.lift < poses[1].right.lift, '左右方向');
check(poses[2].torso.lean > poses[1].torso.lean, '征询时前倾');
check(phrasePoses('……').length === 0, '标点不造动作');
check(phrasePoses('试试，'.repeat(30)).length === 6, '限制节拍数量');
check(phrasePoses(text, { energy: 0.2 })[0].left.lift < poses[0].left.lift, '展开幅度生效');
check(!phrasePoses(text, { preview: true })[0].left, '早播不猜手臂');
const malformed = validate([
  { at: -1, torso: { lean: 88, quaternion: [] }, left: { fold: -12 }, head: { tilt: NaN }, hips: {} },
  { at: Infinity }, null, { at: 2, right: { lift: '0.7' } },
]);
check(malformed.ok && malformed.warnings.length > 0 && malformed.plan.body.length === 1, '过滤非法姿态');
check(JSON.stringify(malformed.plan.body[0]) === '{"at":0,"torso":{"lean":1},"left":{"fold":0}}', '只保留范围内语义参数');
check(!validate([{ at: -1, bone: { deg: 90 } }]).ok, '拒绝绕过词表的关节命令');
const track = (compiled, name) => compiled.motion.body.find(t => t.bone === name);
const left = track(c, 'leftUpperArm');
check(left.keys[1].t < track(c, 'leftLowerArm').keys[1].t, '大臂先于小臂');
check(left.keys[1].t < left.keys[2].t, '分句重音排序');
const small = compileNpcPlan(valid.plan, { distance: 0.55 });
check(track(small, 'leftUpperArm').keys[1].curves[0].aim.elev < left.keys[1].curves[0].aim.elev, '近距离缩小伸展');
const solo = compileNpcPlan(validate([{ at: 0.6, head: { tilt: -1 } }, { at: 3, head: { tilt: 1 } }]).plan);
check(!sampleCompiled(solo, 1500).activeTokens.length, '长停顿自然回收');
check(!sampleCompiled(solo, 600).bones.leftUpperArm, '省略部位保留');
const mixed = compileNpcPlan(validate([{ at: 0.6, head: { tilt: -1 } }], {
  timeline: [{ t0: 0, sem: 'wave', dur: 1.65, amp: 'medium' }],
}).plan);
const sample = sampleCompiled(mixed, 550);
check(sample.bones.head.find(k => k.axis === 'forward').deg === -13, '同骨姿态接管');
check(sample.bones.rightUpperArm.some(k => k.aim && k.w > 0.9), '不同部位能并行');
check(tokenCn('body:left') === '左臂动作', '身体回灌转中文');
for (const fps of [24, 60, 120]) {
  const player = createPlayer();
  player.play(c);
  let last = -72, maxSpeed = 0, peak = -72, frame;
  for (let i = 0; i < fps * 6; i++) {
    frame = player.sample(1 / fps);
    const elev = frame.gestureBones.leftUpperArm?.[0]?.aim.elev ?? -72;
    maxSpeed = Math.max(maxSpeed, Math.abs(elev - last) * fps);
    peak = Math.max(peak, elev);
    last = elev;
  }
  check(peak > -45 && maxSpeed < 521, '连续限速 ' + fps);
  check(!player.playing && !Object.keys(frame.gestureBones).length, '释放 ' + fps);
}
// 连续改变抬高意图，测试没有被离散到旧档位。
const heights = new Set();
for (let i = 0; i <= 100; i++) {
  const cc = compileNpcPlan(validate([{ at: 1, left: { lift: i / 100 } }]).plan);
  const sample = sampleCompiled(cc, 1000);
  heights.add(sample.bones.leftUpperArm[0].aim.elev);
}
check(heights.size === 101, '连续调制产生 101 个不同抬臂目标');

// 同方向的三拍要连续经过中点，不能每拍都刹停。折返则不能超过目标值。
const sequence = heights => compileNpcPlan(validate(heights.map((lift, i) => ({
  at: 0.7 + i * 0.36, left: { lift, open: 0.76, fold: 0.25 },
}))).plan);
const rising = sequence([0.15, 0.45, 0.85]);
const turning = sequence([0.15, 0.45, 0.18]);
const elevation = (compiled, t) => sampleCompiled(compiled, t).bones.leftUpperArm[0].aim.elev;
const mid = track(rising, 'leftUpperArm').keys[2].t * 1000;
check(elevation(rising, mid + 10) - elevation(rising, mid - 10) > 1, '同向经过重拍时不刹停');
check(Math.abs(elevation(turning, mid + 10) - elevation(turning, mid - 10)) < 0.05, '反向时减速');
check(Array.from({ length: 71 }, (_, i) => elevation(turning, mid - 350 + i * 10))
  .every(v => v <= -72 + 111 * 0.45 + 1e-6), '折返不越过目标');
const firstPeak = bone => track(rising, 'left' + bone).keys[1].t;
check(firstPeak('Shoulder') < firstPeak('UpperArm') && firstPeak('LowerArm') < firstPeak('Hand'), '肩先行、手腕跟随');
check(!rising.motion.body.some(t => t.bone.startsWith('right')), '单侧姿态不带动对侧');
const explicit = compileNpcPlan(validate([{at: 0.7, left: {lift: 0.8}, shoulders: {left: -0.3}}]).plan);
check(track(explicit, 'leftShoulder').keys[1].curves[0].deg < -4, '尊重主动沉肩');
const calm = compileNpcPlan(validate([{at: 1.3, head: {nod: 0.35}}], {
  expression: [{ t0: 0, dur: 2, emotion: 'relaxed', intensity: 0.8 }],
}).plan);
const lively = compileNpcPlan(validate([{at: 1.3, head: {nod: 0.35}}], {
  expression: [{ t0: 0, dur: 2, emotion: 'happy', intensity: 0.8 }],
}).plan);
check(track(calm, 'head').keys.at(-1).t > track(lively, 'head').keys.at(-1).t, '安静陪伴时收势更慢');
check(calm.motion.body.every(t => t.part === 'head'), '安静点头不擅自抬手');
for (const fps of [24, 60, 120]) {
  const actor = createPlayer();
  actor.play(rising);
  let last = 0, wrist = 0, roll = 0, speed = 0;
  for (let i = 0; i < fps * 5; i++) {
    const frame = actor.sample(1 / fps).gestureBones;
    const current = frame.leftLowerArm?.find(k => k.axis === 'right')?.deg ?? 0;
    speed = Math.max(speed, Math.abs(current - last) * fps);
    roll = Math.max(roll, Math.abs(current));
    wrist = Math.max(wrist, Math.abs(frame.leftHand?.[0]?.deg ?? 0));
    last = current;
  }
  check(wrist > 4 && wrist <= 10 && roll > 70 && roll <= 135, '手腕跟随与前臂翻掌范围 ' + fps);
  check(last === 0 && speed <= 520.01, '翻掌限速并归位 ' + fps);
}
console.log(n + ' 项通过');
