import { applyLive } from '../link/live.js';
/**
 * 控制层：把「基础姿态 + 手势 + idle 扰动」合成最终的骨骼旋转与表情权重
 *
 * ══════════════════════════════════════════════════════════════
 * 三层怎么叠
 * ══════════════════════════════════════════════════════════════
 *   基础姿态   T-pose → 站着的人（手臂放下）。绝对值。
 *   手势       从 T-pose 算起的绝对角度，按权重 w 从「基础姿态」插值过去：
 *                final = base + (g.deg - base) * w
 *              这样「举手」不会被「手臂放下 68°」抵消掉，
 *              同时起手/收手是平滑过渡，不会突跳。
 *    idle       加法扰动，±3° 量级，永远叠加在最上层。
 *    头颈跟踪   也是加法扰动，但只作用于 neck / head 两根骨（S1b）。
 *              必须叠在 idle 之上而不是替换 —— idle 的呼吸微摆是"活着"的底噪，
 *              跟踪是"看着谁"，两件事同时成立才对。
 *
 * 表情同理：计划给的权重按包络淡入淡出，眨眼单独由 idle 驱动。
 */

import * as THREE from 'three';
import { createBodyProfile } from '../avatar/bodyProfile.js';
import { buildFrame, applyBoneRotations, sideOfBone } from '../avatar/frame.js';
import { compileBasePose } from '../compile/compile.js';
import { MOUTH_PRESETS } from '../compile/emotions.js';
import { setEyeRange } from './eyeRange.js';
import { createReachStance } from './reachStance.js';
import { expressPosture } from './posture.js';
import { createMotor } from './motor.js';
import { createArmReach } from './armReach.js';
import { createHeadTurn } from './headTurn.js';

const D2R = Math.PI / 180;

/** 单轴角度硬上限，防止重叠手势叠加出爆炸姿势 */
const MAX_DEG = 165;

/**
 * @param {import('@pixiv/three-vrm').VRM} vrm
 * @param {{ scene?: THREE.Scene, headTurn?: boolean, reach?: boolean, playerControlled?: boolean }} [opts]
 *   scene    视线目标要挂在这个场景下（世界坐标）
 *   headTurn 传 false 关掉头颈跟踪，退回 M2 行为（只有眼球动），用于 A/B 对照
 */
export function createRig(vrm, opts = {}) {
  const frame = buildFrame(vrm);
  const profile = createBodyProfile(vrm);
  const motor = opts.reach && !opts.playerControlled ? createMotor() : null;
  const reach = opts.reach ? createArmReach(vrm, frame, profile, motor) : null;
  const stance = reach ? createReachStance({vrm,frame,reach,arms:profile.arms,playerControlled:opts.playerControlled}) : null;
  const basePose = compileBasePose(); // { bone: [{axis, deg}] }

  // base 查表：bone → axis → deg，另外单独存 aim
  const baseMap = {};
  for (const [bone, list] of Object.entries(basePose)) {
    baseMap[bone] = {};
    for (const r of list) {
      if (r.aim) {
        baseMap[bone].aim = r.aim;
      } else {
        baseMap[bone][r.axis] = (baseMap[bone][r.axis] ?? 0) + r.deg;
      }
    }
  }

  const em = vrm.expressionManager;
  // 部分导出器会写入全套预设名，只有绑定到网格、材质等目标的通道才能执行。
  const declared = em ? [...Object.keys(em.presetExpressionMap), ...Object.keys(em.customExpressionMap)] : [];
  const availableExpressions = new Set(declared.filter(name => em.getExpression(name)?.binds?.length));
  const unboundExpressions = declared.filter(name => !availableExpressions.has(name));
  const hasMouth = MOUTH_PRESETS.some((m) => availableExpressions.has(m));

  // 视线目标（一个挂进场景的空对象，lookAt 追它）
  // 位置用世界坐标写，所以必须挂在场景根下，不能挂在模型下面
  const lookTarget = new THREE.Object3D();
  lookTarget.name = 'lookTarget';
  const hostScene = opts.scene ?? vrm.scene.parent ?? vrm.scene;
  hostScene.add(lookTarget);
  if (vrm.lookAt) {
    vrm.lookAt.target = lookTarget;
    vrm.lookAt.autoUpdate = true;
  }

  // 眼骨行程：必须在 autoUpdate 开始跑之前写死，否则第一帧还是旧行程。
  // 默认 10° 是"人偶感"的物理来源 —— 目标算得再对，眼球也只有 10° 的可动空间。
  // 详细语义与为什么是 25/20 见 eyeRange.js 顶部。
  const eyeRange = vrm.lookAt ? setEyeRange(vrm.lookAt.applier) : null;
  if (eyeRange && !eyeRange.ok) {
    console.warn('[rig] 眼睛行程未生效：', eyeRange.reason);
  }

  const tmpV = new THREE.Vector3();
  const headWorld = new THREE.Vector3();
  const tmpOffset = new THREE.Vector3();

  /**
   * 头颈跟踪（S1b）。`opts.headTurn === false` 可关掉，用于 A/B 对照测。
   * 关掉之后行为退回到 M2：头不动，只剩 lookAt 驱动眼球。
   */
  const headTurn = opts.headTurn === false ? null : createHeadTurn();
  let headTurnOn = !!headTurn;

  /**
   * 上一帧门控给的意愿系数（S1c）。只用于调试面板和探针对账 ——
   * 「她没转头」时要能一眼分出是"门控说看不见"还是"头颈算错了"。
   * -1 表示这一帧根本没走头颈分支。
   */
  let lastWant = -1;

  /**
   * 这一帧写进骨骼的头颈合计 yaw（度，骨骼角：负 = 向她的右手边）。
   *
   * 为什么要单独记：门控要知道"她**现在**朝哪"，而不是"模型加载时朝哪"。
   * 头颈转了 34°，她的视野就跟着转 34° —— 少了这一层，转头只是装饰，
   * 你站在她侧前方永远是"余光"，哪怕她正对着你。
   *
   * 不直接从 head 骨的世界四元数反推，是因为 VRM 的 head 骨局部朝向约定
   * 由模型决定（+Z / −Z 都可能），换算要多一层 rest pose 的逆；
   * 而这里恰好有"这一帧写进去多少度"的精确值，用它不会有歧义。
   */
  let lastYaw = 0;

  /** 眼睛目标的当前平滑位置 */
  const currentLook = new THREE.Vector3();
  let lookInitialized = false;
  const neckTarget=new THREE.Vector3();
  let neckReady=false;

  /** 上一帧实际写进骨骼的角度，给调试面板看 */
  let lastApplied = {};

  /**
   * @param {object} p
   * @param {Record<string, Array<{axis:string, deg:number, w:number}>>} p.gestureBones  取样后的手势（绝对值 + 权重）
   * @param {Record<string, Array<{axis:string, deg:number}>>} [p.idleBones]            idle 加法扰动
   * @param {Record<string, number>} [p.expressions]                                    表情权重
   * @param {number} [p.blink]                                                          眨眼（会与表情取较大者）
   * @param {{shape:string, open:number}|null} [p.mouth]                                口型
   * @param {string} [p.gaze]                                                           player / away / down / up
   * @param {{x:number,y:number,z:number}} [p.gazeTarget]                               `player` 具体看谁：玩家实体的脸。
   *                                                                                    不给才退回看镜头（旧行为，仅作兜底）
   * @param {THREE.Vector3} [p.saccade]                                                 视线微跳偏移
   * @param {THREE.Camera} [p.camera]                                                   兜底用：没有 gazeTarget 时看镜头
   * @param {number} [p.headWant]                                                       0..1，门控给的"要不要转"。
   *                                                                                    不传 = 1 = 无条件跟踪（S1b 行为，用于 A/B 对照）
   * @param {number} p.dt
   */
  function apply(p) { vrm.roomMotion?.restore(); vrm.bodyDirector?.restore();
    const dt = p.dt ?? 1 / 60;
    const gestureBones = p.gestureBones ?? {};
    const idleBones = p.idleBones ?? {};

    /* ── 1. 这一帧她该看哪 ── */
    // 头部世界坐标取一次就够。视线和头颈跟踪必须用同一个点，
    // 否则会变成"眼睛看着脸、可见性判着胸口"两套基准。
    // 用上一帧的骨骼结果（vrm.update 之前），误差一帧可接受。
    const headNode = frame.bones.head?.node;
    if (headNode) headNode.getWorldPosition(headWorld);

    const cam = p.camera;
    const desired = tmpV.set(0, 0, 0);

    switch (p.gaze ?? 'player') {
      case 'away':
        // 看向自己侧前方一点 —— 回避但不完全脱离
        desired.copy(headWorld)
          .addScaledVector(frame.right, -0.9)
          .addScaledVector(frame.forward, 0.5);
        desired.y += 0.1;
        break;
      case 'down':
        desired.copy(headWorld).addScaledVector(frame.forward, 0.55);
        desired.y -= 0.45;
        break;
      case 'up':
        desired.copy(headWorld).addScaledVector(frame.forward, 0.5);
        desired.y += 0.55;
        break;
      case 'player':
      default:
        // 看「人」，不看「镜头」。
        // 镜头是观察者的眼睛，永远正对着她的脸；人是会走到侧面、走到背后的对象。
        // 这两者在体感上是两件事 —— 盯着镜头看的人偶，和会跟着你转的人，差别就在这一行。
        // 旧实现取 camera.position，"她看你"其实是"她看镜头"，场景里从来没有玩家实体。
        if (p.gazeTarget) {
          desired.set(p.gazeTarget.x, p.gazeTarget.y, p.gazeTarget.z);
        } else if (cam) {
          desired.copy(cam.position);
        } else {
          desired.copy(headWorld).addScaledVector(frame.forward, 1.5);
        }
        break;
    }

    /* ── 2. 头颈跟踪：把「还差多少度」拆成 颈 + 头 ── */
    let track = null;
    // 没走头颈分支（关掉 / 本帧没给）时，头就是正的 —— 视野也必须跟着回正
    lastYaw = 0;
    if (headTurn && headTurnOn) {
      // 眼睛先转向新目标，颈部只跟随低频方向。微跳仍然只传给眼睛。
      if(!neckReady || !idleBones.head)neckTarget.copy(desired);
      else neckTarget.lerp(desired,1-Math.exp(-dt/0.060));
      neckReady=true;
      const dx = neckTarget.x - headWorld.x;
      const dy = neckTarget.y - headWorld.y;
      const dz = neckTarget.z - headWorld.z;

      // 投影到**身体**坐标系，不是头部当前朝向。
      // 用当前朝向会形成反馈：头一转，算出来的角变小，头又转回去 —— 来回抖。
      const f = dx * frame.forward.x + dz * frame.forward.z;
      const r = dx * frame.right.x + dz * frame.right.z;
      const geoYaw = Math.atan2(r, f) / D2R;
      const geoPitch = Math.atan2(dy, Math.hypot(r, f)) / D2R;

      // ── S1c：门控决定要不要转 ──
      // 乘在**目标**上，不乘输出。want=0 → 目标回到她自己正前方，头回正；
      // 乘输出会把已经平滑好的骨骼瞬间打折，那是另一种抖。
      // 门控说"看不见"时这里就是 0 —— 但眼球仍由 lookAt 追着玩家，
      // 这是刻意的：眼睛和头现在是两件事（看不见也还有一个方向感）。
      const wantRaw = p.headWant;
      const want = wantRaw === undefined || !Number.isFinite(wantRaw)
        ? 1
        : Math.min(1, Math.max(0, wantRaw));
      lastWant = want;

      const s = headTurn.update(geoYaw * want, geoPitch * want, dt);
      // 记下总计（= 这一帧真正写进 neck/head 的 up 轴角度之和）
      lastYaw = s.neckYaw + s.headYaw;
      track = {
        neck: [
          { axis: 'up', deg: s.neckYaw },
          { axis: 'right', deg: s.neckPitch },
        ],
        head: [
          { axis: 'up', deg: s.headYaw },
          { axis: 'right', deg: s.headPitch },
        ],
      };
    }

    /* ── 3. 合并骨骼角度 ── */
    // 收集所有涉及的骨骼
    const allBones = new Set([
      ...Object.keys(baseMap),
      // 手腕没有基础曲线，动作结束后也要写回静息姿态。
      'leftHand', 'rightHand', 'spine', 'neck',
      'leftShoulder','rightShoulder','leftLowerArm','rightLowerArm',
      ...Object.keys(gestureBones),
      ...Object.keys(idleBones),
      ...Object.keys(track ?? {}),
    ]);

    const applied = {};

    for (const boneName of allBones) {
      const entry = frame.bones[boneName];
      if (!entry) continue; // 模型缺这根骨，静默跳过（frame.missing 里已经记了）

      const base = baseMap[boneName] ?? {};
      const ges = gestureBones[boneName] ?? [];
      const idle = idleBones[boneName] ?? [];

      // 按轴聚合
      const axisAcc = {};

      // 基础姿态
      let baseAim = null;
      for (const [axis, deg] of Object.entries(base)) {
        if (axis === 'aim') baseAim = deg;
        else axisAcc[axis] = deg;
      }

      // 手势：从 base 插值到绝对目标；多条同类贡献按权重叠加差值
      let aimElev = baseAim?.elev ?? 0;
      let aimAzim = baseAim?.azim ?? 0;
      let aimTwist = baseAim?.twist ?? 0;
      let hasAim = !!baseAim;

      for (const g of ges) {
        if (g.aim) {
          const bElev = baseAim?.elev ?? 0;
          const bAzim = baseAim?.azim ?? 0;
          const bTwist = baseAim?.twist ?? 0;
          // 这里拿到的是「姿势到位度」（编译器已把全局 amp 拆成 pose/swing）。
          // >1 会略微过冲，像人主动伸手；不会因为「小声挥手」就把手放下来。
          const w = g.w * (g.amp ?? 1);
          aimElev += (g.aim.elev - bElev) * w;
          aimAzim += (g.aim.azim - bAzim) * w;
          aimTwist += ((g.aim.twist ?? 0) - bTwist) * w;
          hasAim = true;
        } else {
          const b = base[g.axis] ?? 0;
          const delta = (g.deg - b) * g.w;
          axisAcc[g.axis] = (axisAcc[g.axis] ?? 0) + delta;
        }
      }

      // idle：纯加法
      for (const d of idle) {
        axisAcc[d.axis] = (axisAcc[d.axis] ?? 0) + d.deg;
      }

      // 头颈跟踪：也是纯加法，叠在 idle 之上。
      // 不能替换 idle —— 呼吸微摆是"活着"的底噪，跟踪是"看着谁"，两件事要同时成立。
      for (const d of track?.[boneName] ?? []) {
        axisAcc[d.axis] = (axisAcc[d.axis] ?? 0) + d.deg;
      }

      // 夹紧并组装
      const rots = [];
      const record = {};
      for (const [axis, deg] of Object.entries(axisAcc)) {
        if (!Number.isFinite(deg)) continue;
        const d = Math.max(-MAX_DEG, Math.min(MAX_DEG, deg));
        if (Math.abs(d) < 1e-3) continue;
        rots.push({ axis, deg: d });
        record[axis] = +d.toFixed(1);
      }

      if (rots.length || hasAim) {
        applyBoneRotations(
          entry.node,
          entry.restLocal,
          entry.axes,
          rots,
          hasAim ? { side: sideOfBone(boneName), elev: aimElev, azim: aimAzim, twist: aimTwist } : null,
        );
        if (hasAim) {
          record.aim = `${aimElev.toFixed(0)}/${aimAzim.toFixed(0)}${aimTwist ? `/t${aimTwist.toFixed(0)}` : ''}`;
        }
        applied[boneName] = record;
      } else {
        // 没有任何旋转时要复位，否则上一帧的姿势会留着
        entry.node.quaternion.copy(entry.restLocal);
      }
    }
    lastApplied = applied;

    /* ── 4. 表情 ── */
    if (em) {
      const exp = { ...(p.expressions ?? {}) };

      // 眨眼与计划里的眨眼取较大者（计划可以要求「闭眼」）
      if (p.blink !== undefined) {
        exp.blink = Math.max(exp.blink ?? 0, p.blink);
      }

      // 口型：一次只驱动一个元音通道，其它归零
      if (p.mouth && hasMouth && availableExpressions.has(p.mouth.shape)) {
        for (const m of MOUTH_PRESETS) {
          exp[m] = 0;
        }
        exp[p.mouth.shape] = p.mouth.open;
      }

      for (const name of availableExpressions) {
        const v = exp[name];
        if (v === undefined) continue;
        em.setValue(name, Math.min(1, Math.max(0, v)));
      }
    }

    /* ── 5. 视线：把 lookTarget 挪到目标点上 ── */
    if (vrm.lookAt) {
      // 视线微跳（saccade）。
      //
      // ⚠ 2026-11-25 修：saccade 的数值是**角度**（±1.4° 量级），必须乘距离换成米。
      // 旧实现直接 `desired.add(p.saccade)` 当米加 —— 在 1.6 m 距离上，
      // ±1.4 m 的横向偏移相当于 ±41° 的视线漂移。后果是 lookTarget 一直在
      // 玩家周围 0.9 m 的圈子里乱飘，实测她站着不动时目标点 y 从 1.57 荡到 2.29
      // （玩家脸高 1.4）。眼睛看起来"没在看你"，很大一部分是这个，不是眼骨行程。
      //
      // 也不能加在 headTurn 之前：那会让头跟着 ±1.4° 的高频噪声一起抖。
      if (p.saccade) {
        const dist = Math.max(0.3, desired.distanceTo(headWorld));
        desired.addScaledVector(p.saccade, dist * D2R);
      }

      if (!lookInitialized) {
        currentLook.copy(desired);
        lookInitialized = true;
      } else {
        // 眼睛比头快：约 120ms 收敛
        currentLook.lerp(desired, idleBones.head?1-Math.exp(-dt/0.068):Math.min(1, dt * 8));
      }
      lookTarget.position.copy(currentLook);
      lookTarget.updateMatrixWorld(true);
    }

    /* ── 6. 推进 VRM（spring bone / 表情 / humanoid 回写） ── */
    stance?.apply(dt,gestureBones);
    if(motor && reach.active)expressPosture(frame,reach,stance,gestureBones);
    reach?.apply(dt,p.restHands,gestureBones);
    p.lowerBody?.apply(dt,p.lowerBody.seat || 0);
    if(vrm.embrace?.posing)vrm.embrace.pose();else vrm.bodyDirector?.frame(dt,reach?.active || vrm.bodyLocked);
    vrm.roomMotion?.apply(dt);
    if (opts.playerControlled) applyLive(vrm,reach?.active,Object.keys(gestureBones).length>0);
    vrm.update(dt); vrm.embrace?.measure();
    reach?.measure();
  }

  /** 复位到基础姿态 */
  function reset() {
    if (!opts.playerControlled) stance?.reset();
    reach?.reset();
    motor?.reset();
    for (const entry of Object.values(frame.bones)) {
      entry.node.quaternion.copy(entry.restLocal);
    }
    if (em) em.resetValues();
    headTurn?.reset();
    neckReady=lookInitialized=false;
    lastYaw = 0;
    vrm.update(1 / 60);
  }

  /**
   * 开关头颈跟踪。关掉后行为退回 M2（只有 lookAt 驱动眼球），用于 A/B 对照。
   * @param {boolean} on
   */
  function setHeadTurn(on) {
    headTurnOn = !!on && !!headTurn;
    if (!headTurnOn) headTurn?.reset();
    return headTurnOn;
  }

  return {
    vrm,
    frame,
    reach,
    motor,
    stance,
    baseMap,
    arms: profile.arms,
    readPalm: profile.readPalm,
    fingerJoints: profile.fingerJoints,
    availableExpressions,
    hasMouth,
    unboundExpressions,
    apply,
    reset,
    setHeadTurn,
    /** 头颈跟踪器的实时状态（几何需求、颈/头分配、残差）。探针与面板读它 */
    headTurn,
    /** 眼骨行程的写入结果（含 before/after）。探针与调试面板靠它回答"到底改成了多少" */
    eyeRange,
    get headTurnOn() {
      return headTurnOn;
    },
    /** 上一帧门控给的意愿系数（0..1；-1 = 没走头颈分支） */
    get headWant() {
      return lastWant;
    },
    get lastApplied() {
      return lastApplied;
    },
    /** 供外部取头部世界坐标（比如让摄像机跟随） */
    getHeadWorld(target) {
      const node = frame.bones.head?.node;
      if (node) return node.getWorldPosition(target ?? headWorld);
      return target ? target.copy(headWorld) : headWorld;
    },
    /**
     * 她的「眼睛 + 视线」—— 喂给门控的 self。
     *
     * 和 `getHeadWorld` 的区别只在 forward：这里返回的是**头颈转过之后**的朝向，
     * 而不是模型加载时探测到的身体朝向。这一行就是"视野跟着头走"：
     * 她转到哪，锥体就转到哪，余光里的人在转头之后会真的变成看清。
     *
     * @param {THREE.Vector3} [eyeOut]
     * @param {THREE.Vector3} [fwdOut]
     * @returns {{eye: THREE.Vector3, forward: THREE.Vector3}}
     */
    getHeadGaze(eyeOut, fwdOut) {
      const eye = eyeOut ?? new THREE.Vector3();
      const node = frame.bones.head?.node;
      if (node) node.getWorldPosition(eye);
      else eye.copy(headWorld);

      const fwd = fwdOut ?? new THREE.Vector3();
      // 绕她的 up 轴转 lastYaw。角度符号与写进骨骼的完全一致，
      // 所以这里不需要再猜"正负"——它已经是同一份数。
      fwd.copy(frame.forward).applyAxisAngle(frame.up, lastYaw * D2R+(vrm.roomMotion?.scanYaw||0)).normalize();
      return { eye, forward: fwd };
    },
    /** 门控当前用的头朝向偏了多少度（相对身体；负 = 她的右手边） */
    get headYaw() {
      return lastYaw;
    },
  };
}
