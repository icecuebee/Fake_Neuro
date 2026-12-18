import { createTravel } from '../src/play/travel.js';
import { Vector3 } from 'three';
import assert from 'node:assert/strict';
import { GESTURES } from '../src/compile/gestures.js';
import { compileNpcPlan } from '../src/compile/motion.js';
import { compilePlan, sampleCompiled } from '../src/compile/compile.js';
import { createPlayer } from '../src/play/player.js';
import { validatePlan } from '../src/plan/validate.js';

let n = 0;
function check(truth, description) {
  assert.ok(truth, description);
  n++;
}
const raw = {
  turn_id: 7, intent: '检查动作', self_check: { want_to_convey: ['自然'] },
  utterance: { text: '你看，前面有棵树，已经开花了。' },
};
const wave = { sem: 'wave', t0: 0, dur: 1.65, amp: 'medium' };
const plan = (...timeline) => validatePlan({ ...raw, timeline }).plan;
const build = (...events) => compileNpcPlan(plan(...events));
const elev = (frame, side = 'right') => frame.gestureBones[side + 'UpperArm']?.[0]?.aim.elev ?? -72;
const before = JSON.stringify(GESTURES);
const reference = compilePlan(plan(wave));
const base = build(wave);
const soft = build({ ...wave, style: 'soft', hand: 'left' });
const brisk = build({ ...wave, style: 'brisk' });
check(soft.gestures[0].strokes < brisk.gestures[0].strokes, '同样时长有不同摆动次数');
check(soft.gestures[0].bones.leftLowerArm[0].deg > 0, '镜像前臂反向');
check(!soft.gestures[0].bones.rightUpperArm, '单臂不串侧');
check(!sampleCompiled(base, 0).bones.rightUpperArm.length, '首帧没有瞬间抬臂');
check(!sampleCompiled(base, 1650).bones.rightUpperArm.length, '落手回到站姿');
const early = build({ ...wave, accent: '前面' });
const late = build({ ...wave, accent: '开花' });
check(late.gestures[0].t0 - early.gestures[0].t0 > 1, '重音改变起手');
const invalid = validatePlan({ ...raw, timeline: [{ ...wave, accent: '错误', style: {}, hand: 0 }] });
check(invalid.ok && invalid.warnings.length === 3 && !invalid.plan.timeline[0].accent, '无效参数降级');
const p = createPlayer();
p.play(base, { startAtMs: 700 });
const initial = elev(p.sample(1/60));
check(initial < -63, '晚到时单帧转角受限');
let frame;
for (let i = 0; i < 20; i++) frame = p.sample(1/60);
check(elev(frame) > 0, '追上抬臂目标');
p.stop();
check(!p.playing && p.state.last.outcome === 'cut', '打断当帧记账');
check(Math.abs(elev(p.sample(1/60)) - elev(frame)) <= 520/60 + 1e-6, '打断无跳变');
for (let i = 0; i < 40; i++) frame = p.sample(1/60);
check(!Object.keys(frame.gestureBones).length, '释放不残留');
p.play(base, { startAtMs: base.durationMs + 50 });
check(!p.sample(1/60).playing, '过期动作不重播');
p.play(late);
p.sample(0.2);
p.word(early, 6);
p.sample(0.1);
check(Math.abs(p.bodyMs - 300) < 1, '过期词边界不影响新计划');
p.word(late, 0);
p.sample(0.1);
check(p.bodyMs > 300 && p.bodyMs < 400 && p.elapsedMs === 400, '词边界校正不倒放、不改口型时钟');
p.word(late, 5);
const t = p.bodyMs;
p.sample(0.1);
check(p.bodyMs - t > 100 && p.bodyMs - t <= 135, '有界追赶');
const linked = build(wave, { ...wave, sem: 'point_forward', t0: 1.75 });
check(linked.motion.bridges.length === 1, '连续用手连接一次');
check(!build(wave, { ...wave, t0: 1.75, hand: 'left' }).motion.bridges.length, '换手不连接');
p.play(linked);
for (let i = 0; i < 102; i++) frame = p.sample(1/60);
check(elev(frame) > -10, '两动作间不放下手臂');
const conflict = build(wave, { ...wave, sem: 'raise_hand' });
p.play(conflict);
for (let i = 0; i < 60; i++) frame = p.sample(1/60);
check(elev(frame) < 90, '重叠动作不叠加抬臂角');
for (const [sem, def] of Object.entries(GESTURES)) {
  for (const style of ['soft', 'natural', 'brisk']) {
    const c = build({ sem, t0: 0, dur: def.dur, style, accent: '前面', amp: 'large' });
    const actor = createPlayer();
    actor.play(c);
    let finite = true, peak = 0;
    for (let i = 0; i < 300; i++) {
      const { gestureBones } = actor.sample(1/60);
      for (const curves of Object.values(gestureBones)) {
        for (const k of curves) {
          const values = k.aim ? Object.values(k.aim) : [k.deg];
          finite &&= values.every(Number.isFinite);
          peak = Math.max(peak, ...values.map(Math.abs));
        }
      }
    }
    check(finite && peak > 0 && peak <= 145 && !actor.playing, sem + '/' + style);
  }
}

// 时间间隔连续变化时，不能在原来的 180ms 临界点突然松手。
const join = gap => build(wave, { ...wave, sem:'point_forward', t0:wave.dur+gap, dur:1.2 });
const weight = gap => join(gap).motion.bridges[0]?.weight ?? 0;
check(weight(-0.2) === 1 && weight(0.26)>0.75 && !weight(0.9), '轻微重叠、短停顿和长停顿');
check(Math.abs(weight(0.181)-weight(0.179)) < 0.01, '间隔在原阈值两侧连续');
const triple = build(wave, {...wave,sem:'point_forward',t0:1.91,dur:1.2},
  {...wave,sem:'hand_chest',t0:3.37,dur:1.4});
check(triple.motion.bridges.length===2 && triple.motion.bridges[0].end<triple.motion.bridges[1].start,
  '三段手势连续衔接且各自保留重拍');
const shrug = build(wave, {...wave,sem:'point_forward',t0:1.91}, {sem:'shrug',t0:1.45,dur:0.7,amp:'medium'});
check(!shrug.motion.bridges[0].tracks.rightShoulder, '独立耸肩不被手臂覆盖');
const point = build({...wave,sem:'point_forward',dur:1.2});
const freeArm = compileNpcPlan(validatePlan({...raw,timeline:[],body:[{at:0.4,right:{lift:0.72,fold:0.35}}]}).plan);
for (const fps of [24,30,60,120]) {
  const dt = 1/fps;
  const actor = createPlayer();
  const frames = sec => Array.from({length:Math.round(sec*fps)},()=>elev(actor.sample(dt)));
  actor.play(join(0.26));
  frames(1.2);
  check(Math.min(...frames(1.1))>-25, '短暂停顿保留抬臂 '+fps);
  actor.stop({reset:true});
  actor.play(join(0.9));
  frames(1.2);
  check(Math.min(...frames(1.1))<-71, '长停顿落臂 '+fps);
  for (const next of [point,freeArm]) {
    actor.stop({reset:true});
    actor.play(base);
    frames(1);
    actor.play(next);
    check(Math.min(...frames(0.5))>-24, '挥手接手势或自由姿态 '+fps);
  }
  actor.play(build({...wave,hand:'left'}));
  check(frames(0.65).at(-1)===-72, '换手时右侧单独归位 '+fps);
  actor.stop({reset:true});
  actor.play(build({...wave,sem:'raise_hand',dur:1.2}));
  const lift = frames(0.2);
  actor.stop();
  const path = [...lift,...frames(0.8)];
  const speeds = path.slice(1).map((x,i)=>(x-path[i])*fps);
  const peak = Math.max(...speeds.slice(1).map((v,i)=>Math.abs(v-speeds[i])*fps));
  check(peak<6450 && path.at(-1)===-72, '打断有界减速并回到站姿 '+fps);
  actor.play(base);
  frames(0.65);
  for (let i=0;i<8;i++) { actor.play(i%2 ? point : base); frames(0.08); }
  actor.stop({reset:true});
  check(!Object.keys(actor.sample(dt).gestureBones).length, '反复打断后强制复位不残留 '+fps);
}
const streamed = createPlayer();
streamed.play(base);
streamed.sample(0.3);
streamed.word(base,0);
streamed.sample(0.1);
const corrected = streamed.bodyMs;
streamed.play(point,{continuationOf:base,startAtMs:400});
check(corrected<400 && streamed.bodyMs===corrected && !streamed.state.last, '同一段流式接管保留已校准的身体时钟');

// 运动路径跨帧率保持同样的加减速时长。连续改向、短距离和复位分别覆盖。
for (const hz of [24,30,60,120]) {
  const dt=1/hz, path=createTravel(0.2);
  const pos=new Vector3(), far=new Vector3(1,0,0);
  let last=0,max=0,first=0;
  for(let i=0;i<Math.round(hz*0.5);i++) {
    path.advance(pos,far,dt,0.5);
    const speed=(pos.x-last)*hz;
    if (!i) first=speed;
    max=Math.max(speed,max);
    last=pos.x;
  }
  check(first>0 && first<0.08 && max<=0.500001 && Math.abs(pos.x-0.2)<1e-6,'起步和匀速 '+hz);
  const back=new Vector3(-0.02,0,0);
  path.advance(pos,back,dt,0.5);
  check(pos.x>last && pos.x-last<=0.500001*dt,'反向时先减速 '+hz);
  let done=false, min=pos.x;
  for(let i=0;i<hz;i++){
    done=path.advance(pos,back,dt,0.5);
    min=Math.min(min,pos.x);
  }
  check(done && min>=back.x-1e-8 && pos.equals(back),'终点不越界、不漂移 '+hz);
  path.advance(pos,far,dt,0.5);
  path.reset(back);
  check(path.advance(pos,back,dt,0.5) && pos.equals(back),'复位不继续滑动 '+hz);
  const tiny=back.clone().addScalar(0.00001);
  for(let i=0;i<hz;i++) path.advance(pos,tiny,dt,0.5);
  check(pos.equals(tiny),'极短路径能停下 '+hz);
}
check(before === JSON.stringify(GESTURES), '共享动作定义未被改写');
assert.deepEqual(compilePlan(plan(wave)), reference);
console.log(n + ' 项通过');
