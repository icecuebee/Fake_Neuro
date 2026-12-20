/**
 * 玩家代理：一具"有位置的身体"
 *
 * 为什么需要它（而不是继续用轨道相机当玩家）：
 *   rig.js 里的 `gaze:'player'` 取自 camera.position —— 那是电影机位。
 *   相机一拖就"瞬移"，门控就没法讲"走"这件事：
 *   没有连续的世界坐标，"她能不能看见你"就退化成了"她看不看得见镜头"。
 *
 * 所以这里做的是**感知接口的第一份实现**，不是临时道具：
 *   对外只暴露 `entity()` → { id, kind, pos, vel, height, speaking }，
 *   也就是 gate.update 唯一需要的东西。
 *   将来换成真人摄像头、第二个 VRM、或 UE 里的玩家角色，只换这一层，
 *   gate.js 一行不改。
 *
 * 约定：pos 是**脚底**（移动系统最自然的锚点），高度单独给。
 *   gate.js 内部会按 focusRatio 抬到脸的高度去测角度和距离 ——
 *   这正是 §11.1 抓到的那个 bug 的修法，别在这里"顺手"把 y 填成 1.7。
 *
 * ══════════════════════════════════════════════════════════════
 * 移动：角色相对（2026-11-25 起）
 * ══════════════════════════════════════════════════════════════
 *   W/S 前后、Q/E 左右平移、A/D 转身、Shift 跑。
 *   **W 不再是世界坐标的 −Z**；它沿 `yaw` 定义的角色正前方走
 *   （forward/right 的定义见 play/heading.js，全身只有那一份）。
 *
 *   朝向是**玩家自己控制的**，不再从位置反推。这里刻意不把 yaw
 *   塞进 entity()：门控只认位置和遮挡，转身不该悄悄改变
 *   「她有没有看见你」—— 那是具身测试里最容易掺假的一处。
 *
 * 视觉：胶囊是可读性的妥协，不是美术资产。
 *   半透明壳体 + 线框 + 脚底圈 + **朝向短线**。朝向现在决定 W 往哪走，
 *   必须画出来，否则玩家没法预判按键结果（胶囊时代它只是装饰，才没画）。
 */

import * as THREE from 'three';
import { D2R, wrapYaw, wishDirOf, forwardOf, faceYawTo } from './heading.js';

const MOVE_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'KeyW', 'KeyS', 'KeyQ', 'KeyE', 'KeyA', 'KeyD', 'ShiftLeft', 'ShiftRight',
]);

/**
 * 纯函数：一帧输入 → 新朝向 + 期望速度。
 *
 * 抽出来是为了能在 node 里断言「A 是不是左转、W 是不是沿面向走」，
 * 不用起浏览器、不用假装有个 window。createBody.update 直接调它。
 *
 * @param {number} yaw 当前朝向（弧度）
 * @param {Set<string>} held 按下的 e.code
 * @param {number} dt 秒
 * @param {{turnSpeed?:number, walkSpeed?:number, runSpeed?:number}} [cfg]
 * @returns {{yaw:number, wish:{x:number, z:number}}}
 */
export function stepMotion(yaw, held, dt, cfg = {}) {
  const turnSpeed = cfg.turnSpeed ?? 150; // 度/秒
  const walkSpeed = cfg.walkSpeed ?? 1.9;
  const runSpeed = cfg.runSpeed ?? 3.5;
  const has = (c) => held.has(c);

  // +yaw = 左转（面朝方向转向 +X，见 heading.js）；A 左 / D 右
  const turn = (has('KeyA') ? 1 : 0) - (has('KeyD') ? 1 : 0);
  const nextYaw = wrapYaw(yaw + turn * turnSpeed * D2R * dt);

  // f = 前(+W) 后(−S)；s = 角色右(+E) 左(−Q)
  const f = ((has('KeyW') || has('ArrowUp')) ? 1 : 0) - ((has('KeyS') || has('ArrowDown')) ? 1 : 0);
  const s = (has('KeyE') ? 1 : 0) - (has('KeyQ') ? 1 : 0);
  const dir = wishDirOf(nextYaw, f, s);
  const speed = (f || s)
    ? (has('ShiftLeft') || has('ShiftRight') ? runSpeed : walkSpeed)
    : 0;
  return { yaw: nextYaw, wish: { x: dir.x * speed, z: dir.z * speed } };
}


/**
 * 胶囊线框：两根环 + 四条母线 + 上下半球各四条经线。
 * 不用 Mesh 的 wireframe —— 那会把三角剖分全画出来，糊成一团。
 *
 * 导出是为了能在 node 里断言包围盒 —— 半球经线是手算的，
 * 少了这一层，画歪了只能靠眼睛发现（而"歪一点"人眼基本看不出来）。
 */
export function capsuleWireGeometry(height, radius, ringSegs = 28, meridianSegs = 7) {
  const r = radius;
  const cylTop = height - r; // 圆柱段上沿
  const pts = [];
  const v = new THREE.Vector3();

  const push = (a, b) => {
    pts.push(a.clone(), b.clone());
  };
  const at = (theta, y, rad) => v.set(Math.cos(theta) * rad, y, Math.sin(theta) * rad).clone();

  // 上下两圈
  for (let i = 0; i < ringSegs; i++) {
    const t0 = (i / ringSegs) * Math.PI * 2;
    const t1 = ((i + 1) / ringSegs) * Math.PI * 2;
    push(at(t0, r, r), at(t1, r, r));
    push(at(t0, cylTop, r), at(t1, cylTop, r));
  }

  // 四条母线
  for (let k = 0; k < 4; k++) {
    const t = (k / 4) * Math.PI * 2;
    push(at(t, r, r), at(t, cylTop, r));
  }

  // 上下半球经线（每 90° 一条）
  for (let k = 0; k < 4; k++) {
    const t = (k / 4) * Math.PI * 2;
    for (let i = 0; i < meridianSegs; i++) {
      const f0 = (i / meridianSegs) * (Math.PI / 2);
      const f1 = ((i + 1) / meridianSegs) * (Math.PI / 2);
      // 下极：φ=0 在赤道，φ=π/2 在脚底
      const a0 = at(t, r - r * Math.sin(f0), r * Math.cos(f0));
      const a1 = at(t, r - r * Math.sin(f1), r * Math.cos(f1));
      push(a0, a1);
      // 上极
      const b0 = at(t, cylTop + r * Math.sin(f0), r * Math.cos(f0));
      const b1 = at(t, cylTop + r * Math.sin(f1), r * Math.cos(f1));
      push(b0, b1);
    }
  }

  return new THREE.BufferGeometry().setFromPoints(pts);
}

/**
 * @param {object} o
 * @param {THREE.Scene} o.scene
 * @param {{x:number, z:number}} [o.spawn] 出生点（脚底，世界坐标）
 * @param {number} [o.height] 身高（米），同时是 gate 的探针基准
 * @param {number} [o.radius] 胶囊半径
 * @param {number} [o.walkSpeed]
 * @param {number} [o.runSpeed]
 * @param {number} [o.turnSpeed] A/D 转身速度（度/秒）
 * @param {number} [o.spawnYaw] 出生朝向（弧度，相对 +Z）。默认在原出生点朝向 NPC，之后由玩家控制。
 * @param {{x:number,z:number}} [o.target] 她站的位置，只用于算默认出生朝向
 * @param {number} [o.bounds] 允许走动的半径（地面圆盘 9 m，留余量）
 */
export function createBody({
  scene,
  // 出生点故意放在她**右前方 33°**：一开始就是 peripheral（余光里有人，但没被注意）。
  // 这不是随便挑的位置 —— 它让"默认状态"就落在那个最容易被删掉的中间态上，
  // 一进页面就能看到 seen=true / attended=false，而不是非黑即白。
  // 距离只有 1.37 m、并且站**画面左侧**也是算过的：
  // 轨道机位只退到 3.2 m、镜头 32°，横向 1 m 就到画面边缘了；
  // 而右侧要留给调试面板，站右边等于站到面板底下（前两版都栽在这）。
  spawn = { x: -0.75, z: 1.15 },
  height = 1.7,
  currentHeight = null,
  radius = 0.26,
  walkSpeed = 1.9,
  runSpeed = 3.5,
  turnSpeed = 150,
  spawnYaw = null,
  target = { x: 0, z: 0 },
  // 允许走动的半径。地面圆盘是 9 m，留 0.4 m 余量；
  // 这个数必须**大于门控的 maxDist(8 m)**，否则"走出她的感知范围"永远演不出来
  // （边界比视野还近，走过去就已经被夹在 8 m 以内了）。
  bounds = 8.6,
} = {}) {
  const group = new THREE.Group();
  group.name = 'playerBody';
  scene.add(group);

  /* ── 外观 ── */
  const shell = new THREE.Mesh(
    new THREE.CapsuleGeometry(radius, Math.max(0.01, height - radius * 2), 8, 20),
    new THREE.MeshStandardMaterial({
      color: 0x5b7cfa,
      roughness: 0.85,
      metalness: 0,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  shell.position.y = height / 2;
  shell.renderOrder = 2;
  group.add(shell);

  const wire = new THREE.LineSegments(
    capsuleWireGeometry(height, radius),
    new THREE.LineBasicMaterial({ color: 0x7fa8ff, transparent: true, opacity: 0.42, depthWrite: false }),
  );
  wire.renderOrder = 3;
  group.add(wire);

  // 脚底圈：把"pos 是脚底"这件事画出来，不然总有人以为锚点在腰上
  const ringPts = [];
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    ringPts.push(new THREE.Vector3(Math.cos(a) * 0.42, 0.004, Math.sin(a) * 0.42));
  }
  const ring = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(ringPts),
    new THREE.LineBasicMaterial({ color: 0x6ea8fe, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  group.add(ring);

  // 朝向短线：+Z 是角色正前方（和 heading.js 的 forward 定义一致）。
  // 整组绕 Y 转 yaw，短线自然指向 forward；其余部件都是旋转对称的，转了看不出来。
  // 画成暖色，和蓝色脚底圈分开 —— 玩家要能一眼看出 W 会往哪走。
  const headingPts = [
    new THREE.Vector3(0, 0.012, 0.20), new THREE.Vector3(0, 0.012, 0.62),
    new THREE.Vector3(-0.10, 0.012, 0.48), new THREE.Vector3(0, 0.012, 0.62),
    new THREE.Vector3(0.10, 0.012, 0.48), new THREE.Vector3(0, 0.012, 0.62),
  ];
  const headingLine = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(headingPts),
    new THREE.LineBasicMaterial({ color: 0xffc46b, transparent: true, opacity: 0.9, depthWrite: false }),
  );
  headingLine.name = 'playerHeading';
  group.add(headingLine);

  /* ── 状态 ── */
  const pos = new THREE.Vector3(spawn.x, 0, spawn.z);
  const vel = new THREE.Vector3();
  const wish = new THREE.Vector3();
  const cfg = { turnSpeed, walkSpeed, runSpeed };
  const EMPTY = new Set();
  /** 朝向（弧度，相对 +Z）。**不进 entity()** —— 门控只认位置 */
  let yaw = Number.isFinite(spawnYaw) ? wrapYaw(spawnYaw) : faceYawTo(spawn, target, 180);

  const held = new Set();
  let t = 0; // 自己的时钟（秒），只用于"saying"窗口，不和播放器/门控共用
  let speakUntil = -1;
  let visible = true;

  const onKeyDown = (e) => {
    if (!MOVE_KEYS.has(e.code)) return;
    const el = e.target;
    // 在输入框里打 "wasd" 不能把人走出去
    if (el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
    if(e.code.startsWith('Arrow'))e.preventDefault();
    held.add(e.code);
  };
  const onKeyUp = (e) => held.delete(e.code);
  const onBlur = () => held.clear(); // 切窗口回来不能一直往前走

  function forwarded(e){
    if(e.origin!=='http://127.0.0.1:4180' || e.source!==window.parent || e.data?.type!=='npc-move')return;
    const {code,down}=e.data;
    if(code==='clear')onBlur();
    else if(MOVE_KEYS.has(code)){if(down)held.add(code);else held.delete(code);}
  }
  window.addEventListener('message',forwarded);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  /**
   * @param {number} dt 秒（主循环夹过 0.05 的 dt，给移动平滑用）
   * @param {{enabled?: boolean, turnDt?: number}} [o]
   *
   * `turnDt` 是**真实**帧间隔（同样夹上限防切标签跳变），只给 A/D 转身用。
   * 转身是输入积分，和动作采样同属「必须跟墙上时钟」的那一类：
   * 软渲染 3fps 时夹过的 dt 只有 0.05，按它积分 150°/s 实际只剩 ~22°/s，
   * 按住 A 两秒人才转 45°。移动平滑继续用 dt（那是既有行为，M2 断言按它写的）。
   *
   * 相机参数已废弃：移动不再相对相机 / 世界轴，只相对 `yaw`。
   */
  function update(dt, o = {}) {
    t += dt;

    // 一帧输入 → 新朝向 + 期望速度。纯函数，方向定义全在 heading.js
    const step = stepMotion(yaw, o.enabled === false ? EMPTY : held, o.turnDt ?? dt, cfg);
    yaw = step.yaw;
    wish.set(step.wish.x, 0, step.wish.z);

    if(o.approach && held.size===0){
      const dx=o.approach.x-pos.x,dz=o.approach.z-pos.z;
      const distance=Math.hypot(dx,dz);
      // 行走中沿弧线转身，到达目标后再对齐物体。
      const heading=distance>.012?Math.atan2(dx,dz):(o.approach.yaw??Math.PI);
      const delta=wrapYaw(heading-yaw);
      yaw=wrapYaw(yaw+THREE.MathUtils.clamp(delta,-3.6*dt,3.6*dt));
      const facing=.10+.90*THREE.MathUtils.smoothstep(Math.cos(delta),-.68,.99);
      const arc=THREE.MathUtils.clamp(delta,-1.15,1.15)*.58*THREE.MathUtils.smoothstep(distance,.09,.48);
      wish.set(dx,0,dz).multiplyScalar(5).clampLength(0,1.08).multiplyScalar(distance>.012?facing:1).applyAxisAngle(new THREE.Vector3(0,1,0),-arc);
    }

    /* 一阶平滑：起步和刹车都有一点惯性，vel 才像"在动"而不是布尔开关 */
    const k = 1 - Math.exp(-dt * 14);
    vel.lerp(wish, k);
    if (o.approach && !held.size && vel.lengthSq() > 0) {
      // 路点突变时惯性可能使脚向侧后方滑动。保留转弯，但限制速度与身体朝向的夹角。
      const drift = wrapYaw(Math.atan2(vel.x, vel.z) - yaw);
      const heading = yaw + THREE.MathUtils.clamp(drift, -Math.PI/5, Math.PI/5);
      const speed = vel.length();
      vel.set(Math.sin(heading)*speed, 0, Math.cos(heading)*speed);
    }
    if (vel.lengthSq() < 1e-6) vel.set(0, 0, 0);

    pos.addScaledVector(vel, dt);

    /* 场地边界：只能在地面圆盘里走 */
    const r = Math.hypot(pos.x, pos.z);
    if (r > bounds) {
      pos.multiplyScalar(bounds / r);
      vel.multiplyScalar(0.4);
    }

    group.position.set(pos.x, 0, pos.z);
    // 朝向短线跟着转；胶囊/脚底圈是旋转对称的，转了看不出来
    group.rotation.y = yaw;
  }

  /** 喂给 gate.update 的实体。每次给新对象，避免下游改到内部状态 */
  function entity() {
    return {
      id: 'player_1',
      kind: 'player',
      pos: { x: pos.x, y: 0, z: pos.z },
      vel: { x: vel.x, y: 0, z: vel.z },
      height: currentHeight?.() ?? height,
      speaking: t < speakUntil,
    };
  }

  /** 说一句话（给音频用）。门控靠它触发 heard —— 听觉是全向的。 */
  function markSpeaking(sec = 2.2) {
    speakUntil = Math.max(speakUntil, t + sec);
  }

  function setVisible(v) {
    visible = !!v;
    group.visible = visible;
  }

  function reset() {
    pos.set(spawn.x, 0, spawn.z);
    vel.set(0, 0, 0);
    yaw = Number.isFinite(spawnYaw) ? wrapYaw(spawnYaw) : faceYawTo(spawn, target, 180);
    group.position.set(pos.x, 0, pos.z);
    group.rotation.y = yaw;
  }

  /**
   * 直接把人放到某处（脚底 xz）。
   * 给自检脚本和"演示时不想走半天"用 —— 键盘走位才是主线，
   * 但截图/复现某个可见性时需要确定性，不能靠按住 W 三秒。
   *
   * **位置和朝向解耦**：不传 yaw 就保持当前朝向。脚本想摆出确定的
   * 侧身/背身姿态就显式传第三个参数（弧度，相对 +Z）。
   */
  function teleport(x, z, nextYaw) {
    pos.set(x, 0, z);
    vel.set(0, 0, 0);
    if (Number.isFinite(nextYaw)) yaw = wrapYaw(nextYaw);
    group.position.set(x, 0, z);
    group.rotation.y = yaw;
  }

  /** 显式设朝向（弧度）。A/D 之外给脚本 / UI 用的唯一入口 */
  function setYaw(rad) {
    if (!Number.isFinite(rad)) return;
    yaw = wrapYaw(rad);
    group.rotation.y = yaw;
  }

  function dispose() {
    window.removeEventListener('message',forwarded);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    scene.remove(group);
    group.traverse((o) => {
      o.geometry?.dispose?.();
      o.material?.dispose?.();
    });
  }

  return {
    object: group,
    update,
    entity,
    markSpeaking,
    setVisible,
    reset,
    teleport,
    setYaw,
    dispose,
    get movingByKey(){return held.size>0;},
    get pos() {
      return pos;
    },
    /** 朝向（弧度，相对 +Z）。门控不读它，但 UI / 脚本要能验 */
    get yaw() {
      return yaw;
    },
    /** 当前正前方的单位向量，给移动方向断言和面板用 */
    get forward() {
      return forwardOf(yaw);
    },
    get vel() {
      return vel;
    },
    get height() {
      return height;
    },
    get visible() {
      return visible;
    },
    get speed() {
      return vel.length();
    },
  };
}
