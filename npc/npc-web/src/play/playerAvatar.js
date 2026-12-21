import { restoreLive } from '../link/live.js';
/**
 * 玩家人形：把「胶囊」换成第二具 VRM，并让它真的做动作
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么是第二具**独立** VRM，而不是 clone 第一具
 * ══════════════════════════════════════════════════════════════
 * three-vrm 的 VRM 实例里 humanoid / expressionManager / lookAt /
 * springBoneManager 全都持有**归一化骨骼节点的引用**。`vrm.scene.clone(true)`
 * 只复制 Object3D 树，那些引用仍然指向原模型的骨头 —— 结果是你给"玩家"
 * 写手臂，动的却是"她"的手臂。要 clone 就得手工重建整个 humanoid 映射，
 * 比重新 parse 一遍脆得多。
 *
 * 所以：`loadVRM()` 调两次，拿两个完全独立的实例。同一个 .vrm 文件两次
 * 解析的开销（约 17MB、几百毫秒）远小于一个"看起来对、实际串了骨头"的 bug。
 *
 * ══════════════════════════════════════════════════════════════
 * 手势先经这里写入 VRM，感知侧再测量蒙皮骨。换动作时的淡出也参与观测。
 *
 * 三个刻意的约束
 * ══════════════════════════════════════════════════════════════
 * ① `headTurn: false` —— 玩家不需要"看见才转头"那套门控。会转头看人的
 *    是**她**，那是被测试的对象；玩家只是做动作的人。给玩家也装一套
 *    attention 会把两个角色变成互相测量，本演示就没法回答"她看见了吗"。
 *
 * ② 朝向由 **body.yaw** 给，不再从位置反推。2026-11-25 起 A/D 转身、
 *    W/S 沿人物面向走，朝向是玩家自己控制的状态；本模块只负责把它
 *    画出来（root.rotation.y = alignY + yaw）。允许转到背对相机 ——
 *    那是「正常 3D 游戏」该有的自由，取景靠 A/D 自己调回来。
 *    门控依旧不读实体朝向，所以转身不会改变「她有没有看见你」。
 *
 *    原 `faceYawTo()` 仍导出（一批纯模块断言依赖它），但只作为
 *    「出生朝向 / 取景建议值」用，运行时不再每帧夹取。
 *
 * ③ ghost 用**绝对时钟**（now，秒）而不是 dt 累积 —— 之前踩过：软渲染
 *    掉到 3fps 时主循环的 dt 被夹到 0.05，用 dt 累加会让 1.5s 的动作播上
 *    9 秒。动作采样早就改成 `performance.now()/1000` 了，淡出必须跟着用
 *    同一个时钟，否则"手放下的速度"会和"手举起的速度"对不上。
 *
 * 视觉区分：只给玩家材质叠一层冷色。NPC 的材质一个字节都不动 —— M2
 * 六档可见性基线是拿她的画面拍的，改了就得重拍。
 */

import * as THREE from 'three';
import { createRig } from './rig.js';
import { faceYawTo } from './heading.js';

// 保留导出：check-player-avatar.js 的 A 节（17 条朝向断言）从这个路径 import。
// 定义已挪到 play/heading.js —— 前后/左右/转身全项目只有一份符号约定。
export { faceYawTo };

export const PLAYER_AVATAR = Object.freeze({
  /** 取景建议上限（度）。**运行时不再夹取**，只用于默认出生朝向 */
  maxFaceDeg: 75,
  /** 换动作 / 动作结束时，旧姿态淡出时长（秒，绝对时钟） */
  releaseSec: 0.22,
  /** 玩家材质叠的冷色（只改玩家）。强光 + ACES 会把浅色洗掉，得够饱和 */
  tint: 0x3f6fc0,
  tintAmount: 0.6,
  /** 玩家眼睛看她身上的高度（米）。她固定站在原点 */
  lookHeight: 1.32,
});

/** 两条骨骼贡献是不是"同一个动作"（决定 ghost 是并入还是追加） */
function sameContrib(a, b) {
  if (a.aim || b.aim) {
    if (!a.aim || !b.aim) return false;
    return a.aim.elev === b.aim.elev
      && a.aim.azim === b.aim.azim
      && (a.aim.twist ?? 0) === (b.aim.twist ?? 0);
  }
  return a.axis === b.axis && a.deg === b.deg;
}

/**
 * 纯函数：把旧姿态 `ghost` 按权重 k 叠进 `base`，返回**新对象**。
 *
 * 和 `play/player.js` 的打断释放是同一套规则（同项取 max，不同项追加），
 * 这里不能污染入参，否则补采样与渲染会重复累加同一段淡出。
 *
 * @param {Record<string, Array<object>>} base
 * @param {Record<string, Array<object>>} ghost
 * @param {number} k 0..1
 */
export function mergeBones(base, ghost, k) {
  const out = {};
  for (const [bone, list] of Object.entries(base ?? {})) {
    out[bone] = list.map((r) => ({ ...r }));
  }
  const w = Math.max(0, Math.min(1, k));
  if (w <= 0) return out;

  for (const [bone, list] of Object.entries(ghost ?? {})) {
    const target = (out[bone] ||= []);
    for (const r of list) {
      const hit = target.find((x) => sameContrib(x, r));
      const gw = (r.w ?? 1) * w;
      if (hit) hit.w = Math.max(hit.w ?? 1, gw);
      else target.push({ ...r, w: gw });
    }
  }
  return out;
}

/** 深拷贝一帧骨骼（ghost 要留到下一帧用，不能留引用） */
function cloneBones(bones) {
  const out = {};
  for (const [bone, list] of Object.entries(bones ?? {})) {
    out[bone] = list.map((r) => ({ ...r }));
  }
  return out;
}

/**
 * 给整具人形叠一层冷色，用来区分"哪个是你"。
 *
 * 材质必须 clone 后再改：VRM 的多个 mesh 常共享同一个 material 实例，
 * 直接改 color 会一次染掉头发/衣服/皮肤，而且改的是原对象。
 * 只处理带 `color` 的材质（MToon / Standard / Basic 都有），描边之类
 * 没有 color 的原样放过。
 *
 * @param {THREE.Object3D} root
 * @param {number} tintHex
 * @param {number} amount 0..1
 * @returns {number} 实际染了几个材质
 */
export function tintMaterials(root, tintHex = PLAYER_AVATAR.tint, amount = PLAYER_AVATAR.tintAmount) {
  const tint = new THREE.Color(tintHex);
  const a = Math.max(0, Math.min(1, amount));
  let count = 0;

  const apply = (m) => {
    if (!m || !m.color) return m;
    const c = m.clone();
    c.color.lerp(tint, a);
    count += 1;
    return c;
  };

  root.traverse((o) => {
    if (!o.isMesh) return;
    if (Array.isArray(o.material)) o.material = o.material.map(apply);
    else o.material = apply(o.material);
  });
  return count;
}

/**
 * @param {import('@pixiv/three-vrm').VRM} vrm **第二具**独立 VRM 实例
 * @param {{ scene: THREE.Scene, tint?: number, tintAmount?: number,
 *           maxFaceDeg?: number, lookHeight?: number }} opts
 */
export function createPlayerAvatar(vrm, opts = {}) {
  const scene = opts.scene;
  const cfg = {
    ...PLAYER_AVATAR,
    ...(opts.tint !== undefined ? { tint: opts.tint } : {}),
    ...(opts.tintAmount !== undefined ? { tintAmount: opts.tintAmount } : {}),
    ...(opts.maxFaceDeg !== undefined ? { maxFaceDeg: opts.maxFaceDeg } : {}),
    ...(opts.lookHeight !== undefined ? { lookHeight: opts.lookHeight } : {}),
  };

  const root = vrm.scene;
  // alignToForward 在 loadVRM 里已经把模型转到朝 +Z，并把这个旋转写在
  // root.rotation.y 上。之后的"面向她"要**叠加**在它上面，不能覆盖。
  const alignY = root.rotation.y;
  // Euler XYZ has two representations beyond 90 degrees. Never retain old X/Z
  // components after the reach stance restores a quaternion.
  const alignment=root.quaternion.clone(), upAxis=new THREE.Vector3(0,1,0);
  function orient(yaw){root.quaternion.setFromAxisAngle(upAxis,yaw).multiply(alignment);}

  const tinted = tintMaterials(root, cfg.tint, cfg.tintAmount);

  // 必须先把 root 挂进 scene 再建 rig：rig 的 lookTarget 要挂场景根，
  // 而 buildFrame 要读骨骼的世界矩阵来探测朝向。
  scene.add(root);

  // headTurn:false —— 见文件头约束①。玩家不做"看见才转头"那套。
  const rig = createRig(vrm, { scene, headTurn: false, reach: true, playerControlled:true });
  // VRM 手指骨是可选的。四指各节分别内扣，保留拇指的自然伸展。
  const fingers = [];
  for (const finger of ['Index', 'Middle', 'Ring', 'Little']) {
    for (const [joint, factor] of [['Proximal', 0.9], ['Intermediate', 1.13], ['Distal', 0.65]]) {
      const node = vrm.humanoid.getNormalizedBoneNode('right' + finger + joint);
      if (node) fingers.push({ node, factor, rest: node.quaternion.clone() });
    }
  }
  const curlQ = new THREE.Quaternion();
  function setCurl(deg) {
    for (const { node, rest, factor } of fingers) {
      curlQ.setFromAxisAngle(rig.frame.bones.rightHand.axes.forward, factor * deg * Math.PI / 180);
      node.quaternion.copy(rest).premultiply(curlQ);
    }
  }

  // 脚底圈：胶囊退场之后，得有个东西标出"这具是你"。
  // 挂在场景根、不跟人形的 rotation.y 转（圆的东西转了也看不出来，
  // 但挂进去就会跟着 yaw 一起被写，多一层没必要的矩阵）。
  const ringPts = [];
  for (let i = 0; i < 48; i += 1) {
    const a = (i / 48) * Math.PI * 2;
    ringPts.push(new THREE.Vector3(Math.cos(a) * 0.42, 0.004, Math.sin(a) * 0.42));
  }
  const footRing = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(ringPts),
    new THREE.LineBasicMaterial({ color: 0x6ea8fe, transparent: true, opacity: 0.7, depthWrite: false }),
  );
  footRing.name = 'playerFootRing';
  scene.add(footRing);

  /** 眼睛看她：她固定在原点，只要高度对得上就行 */
  const gazeTarget = new THREE.Vector3(0, cfg.lookHeight, 0);

  /** 上一帧的手势（用来在换动作时留 ghost） */
  let prev = null;
  /** 正在淡出的旧姿态 */
  let ghost = null;
  let visible = true;
  let lastBones = {};
  let lastYaw = 0;

  function setVisible(v) {
    visible = !!v;
    root.visible = visible;
    footRing.visible = visible;
  }

  function reset() {
    prev = null;
    ghost = null;
    lastBones = {};
    setCurl(0);
    rig.reset();
  }

  /**
   * 推进一帧。
   *
   * @param {object} p
   * @param {number} p.now       绝对时钟（performance.now()/1000，秒）
   * @param {number} p.dt        这一帧的 dt（秒，只给 vrm.update 用）
   * @param {{x:number,z:number}} p.pos  玩家脚底位置（body.pos）
   * @param {number} p.yaw       朝向（弧度，相对 +Z，来自 body.yaw）
   * @param {Record<string, Array<object>>} p.gestureBones 这一帧的骨骼，来自 gestureInput.sample()
   * @param {number|null} p.gestureEpoch 同一次起播的编号；换动作就换号
   * @param {{x:number,z:number}} [p.target] 兼容旧参数；朝向已改为吃 p.yaw，不再从位置反推
   */
  function frame(p) {
    restoreLive(vrm);
    rig.legs?.restore();
    const pos = p.pos;
    // 朝向的唯一来源是 body.yaw。老调用方没传就退回"面向她"的取景值，
    // 不让画面突然朝 +Z（会像人瞬间转了 75°）—— 但这个分支只作兜底。
    const yaw = Number.isFinite(p.yaw)
      ? p.yaw
      : faceYawTo(pos, p.target ?? { x: 0, z: 0 }, cfg.maxFaceDeg);
    lastYaw = yaw;
    const sit=rig.legs?.seat || 0;
    root.position.set(pos.x, 0, rig.legs?.worldSeat?pos.z:pos.z+.36*sit*sit*sit*(sit*(sit*6-15)+10));
    orient(yaw);
    footRing.position.set(pos.x, 0, pos.z);

    if (!visible) return;

    const src = p.gestureBones ?? {};
    const has = Object.keys(src).length > 0;
    const epoch = p.gestureEpoch ?? null;

    if (has) {
      // 连按两次：新动作起手权重还很小，旧动作还举在半空 —— 不留淡出会瞬移。
      if (prev && prev.epoch !== epoch) {
        ghost = { bones: cloneBones(prev.bones), at: p.now };
      }
      prev = { epoch, bones: cloneBones(src), at: p.now };
    } else {
      // 动作播完：留一次淡出，让手收得干净（包络末尾已接近 0，幅度很小）
      if (prev && !ghost) ghost = { bones: cloneBones(prev.bones), at: p.now };
      prev = null;
    }

    let bones = has ? cloneBones(src) : {};
    if (ghost) {
      const k = 1 - (p.now - ghost.at) / cfg.releaseSec;
      if (k <= 0) ghost = null;
      else bones = mergeBones(bones, ghost.bones, k * k);
    }
    lastBones = bones;
    const curl = (bones.rightHand ?? []).reduce((v, c) => v + (c.axis === 'curl' ? c.deg * c.w : 0), 0);
    setCurl(Math.min(80, Math.max(0, curl)));

    opts.lookAtRig?.getHeadWorld(gazeTarget);
    rig.apply({
      dt: p.dt,
      lowerBody:rig.legs,
      gestureBones: bones,
      // 不传 expressions / mouth / blink / saccade：玩家不说话、不做表情，
      // 只做动作。表情管理器收到空对象就是全 0，不会留下上一帧的笑。
      gaze: 'player',
      gazeTarget,
    });
  }

  function dispose() {
    scene.remove(root);
    scene.remove(footRing);
    footRing.geometry.dispose();
    footRing.material.dispose();
    root.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) m?.dispose?.();
    });
  }

  return {
    vrm,
    rig,
    root,
    frame,
    setVisible,
    reset,
    dispose,
    get visible() {
      return visible;
    },
    get tinted() {
      return tinted;
    },
    orient,
    get alignY() {
      return alignY;
    },
    get faceYaw() {
      return lastYaw;
    },
    /** 这一帧真正写进骨骼的数据（端到端断言"手真的动了"用） */
    get lastBones() {
      return lastBones;
    },
    get state() {
      return {
        prev: prev ? { epoch: prev.epoch, at: prev.at } : null,
        ghost: ghost ? { at: ghost.at } : null,
      };
    },
  };
}
