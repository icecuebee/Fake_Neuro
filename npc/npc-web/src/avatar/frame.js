/**
 * 角色坐标系 + 骨骼旋转轴（加载时算一次，之后不再碰几何）
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么不能硬编码「模型朝 +Z」
 * ══════════════════════════════════════════════════════════════
 * VRM 0.x 朝 −Z，VRM 1.0 朝 +Z，three-vrm 对 v0 会做 180° 校正，
 * 但「到底哪个方向是前」还受模型本身的眼睛/脚趾朝向影响。
 * 写死一个方向，遇到半个库的模型就会变成「她在向后仰」。
 *
 * 所以：用几何自己判断 —— 脚趾相对脚踝的方向就是前。
 * 探测失败才退回注视方向 / +Z，并把来源记下来显示在调试面板。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么把所有轴换算到「父骨的静息坐标系」
 * ══════════════════════════════════════════════════════════════
 * 如果每帧都用世界轴去转骨骼，那么父骨（比如脊柱）动了之后，
 * 子骨（手臂）不会跟着走对 —— 会变成「绝对朝向」，看起来像脱臼。
 * 把轴存在父骨的静息坐标系里，轴会跟着父骨一起转，
 * 层级关系自动正确，而且不需要每帧读世界矩阵。
 *
 * normalized bone 的静息旋转本身是 identity（VRM 规范），
 * 但这里不依赖这一点：restLocal 是从实际节点上读的，规范变了也不会错。
 */

import * as THREE from 'three';
import { collectBonesUsed } from '../compile/gestures.js';
import { detectForward } from './orient.js';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * 骨骼 → 顺着肢体方向的子骨。
 * 用来算两样东西：
 *   axes.limb —— 这根骨「指向哪」，瞄准式姿势（aim）靠它定基准
 *   axes.bend —— 肘/膝的弯曲轴（只有下臂/小腿需要）
 */
const LIMB_CHILD = {
  rightShoulder: 'rightUpperArm',
  leftShoulder: 'leftUpperArm',
  rightUpperArm: 'rightLowerArm',
  leftUpperArm: 'leftLowerArm',
  rightLowerArm: 'rightHand',
  leftLowerArm: 'leftHand',
  rightUpperLeg: 'rightLowerLeg',
  leftUpperLeg: 'leftLowerLeg',
  rightLowerLeg: 'rightFoot',
  leftLowerLeg: 'leftFoot',
};

/** 只有这些骨头需要「弯曲轴」 */
const BEND_BONES = new Set(['rightLowerArm', 'leftLowerArm', 'rightLowerLeg', 'leftLowerLeg']);

/**
 * 建立角色坐标系并预计算所有需要的骨骼轴。
 *
 * @param {import('@pixiv/three-vrm').VRM} vrm
 * @returns {{
 *   forward: THREE.Vector3,
 *   up: THREE.Vector3,
 *   right: THREE.Vector3,
 *   source: string,
 *   detail: object,
 *   hipsNode: THREE.Object3D | null,
 *   bones: Record<string, {
 *     name: string,
 *     node: THREE.Object3D,
 *     restLocal: THREE.Quaternion,
 *     axes: Record<string, THREE.Vector3>,
 *   }>,
 *   missing: string[],
 * }}
 */
export function buildFrame(vrm) {
  const h = vrm.humanoid;

  // 从规范静息姿态开始算，否则读到的会是被上一次姿势污染的值
  h.resetNormalizedPose();
  vrm.scene.updateMatrixWorld(true);

  const { forward, source, detail } = detectForward(vrm);
  const up = UP.clone();
  // right = forward × up
  const right = new THREE.Vector3().crossVectors(forward, up).normalize();
  // 重新正交化 up = right × forward，消除 forward 带 Y 分量引起的漂移
  const upOrtho = new THREE.Vector3().crossVectors(right, forward).normalize();
  // 安全阀：万一探测出的前方向带了垂直分量，保证 up 仍然朝上
  if (upOrtho.dot(UP) < 0) upOrtho.negate();

  const charAxesWorld = { right, up: upOrtho, forward };

  // NPC 动作在原始词表之外还会驱动手腕。
  const wanted = new Set([...collectBonesUsed(), 'leftHand', 'rightHand']);
  const bones = {};
  const missing = [];

  for (const name of wanted) {
    const node = h.getNormalizedBoneNode(name);
    if (!node) {
      missing.push(name);
      continue;
    }

    const restLocal = node.quaternion.clone();

    // 父骨的世界朝向（静息）—— 用来把世界轴换到父骨坐标系里
    const parent = node.parent;
    const parentWorld = parent.getWorldQuaternion(new THREE.Quaternion());
    const parentWorldInv = parentWorld.clone().invert();

    const axes = {};
    for (const [axisName, worldVec] of Object.entries(charAxesWorld)) {
      axes[axisName] = worldVec.clone().applyQuaternion(parentWorldInv).normalize();
    }

    // 肢体朝向（aim 的基准）+ 肘/膝弯曲轴
    const childName = LIMB_CHILD[name];
    if (childName) {
      const child = h.getNormalizedBoneNode(childName);
      if (child) {
        const selfPos = node.getWorldPosition(new THREE.Vector3());
        const childPos = child.getWorldPosition(new THREE.Vector3());
        const limbDir = childPos.sub(selfPos).normalize();

        if (limbDir.lengthSq() > 1e-9) {
          // axes.limb：这根骨在父骨静息系里指向哪
          axes.limb = limbDir.clone().applyQuaternion(parentWorldInv).normalize();

          if (BEND_BONES.has(name)) {
            let bendWorld = new THREE.Vector3().crossVectors(limbDir, charAxesWorld.forward);
            if (bendWorld.lengthSq() < 1e-6) {
              // 肢体和前方向平行（少见），改用上方向
              bendWorld = new THREE.Vector3().crossVectors(limbDir, charAxesWorld.up);
            }
            if (bendWorld.lengthSq() > 1e-6) {
              axes.bend = bendWorld.normalize().applyQuaternion(parentWorldInv).normalize();
            }
          }
        }
      }
    }

    // 没有 limb 的骨（头、脊柱等）不需要，aim 会退化成无操作

    // 缺 bend 轴时给个占位，避免下游崩（会在 missing 里提示）
    if (!axes.bend && BEND_BONES.has(name)) {
      axes.bend = charAxesWorld.right.clone().applyQuaternion(parentWorldInv).normalize();
      missing.push(`${name}:bend`);
    }

    bones[name] = { name, node, restLocal, axes };
  }

  return {
    forward,
    up: upOrtho,
    right,
    source,
    detail,
    hipsNode: h.getNormalizedBoneNode('hips') ?? null,
    bones,
    missing,
  };
}

/** 骨骼名 → 身体侧 */
export function sideOfBone(name) {
  if (name.startsWith('right')) return 'right';
  if (name.startsWith('left')) return 'left';
  return 'center';
}

const D2R = Math.PI / 180;

/**
 * 「瞄准式」姿势：把骨骼的肢体方向转到目标方向的四元数（父骨坐标系内）。
 *
 * 为什么手臂不能靠「绕两个固定轴各转多少度」：
 *   大臂放下之后再绕竖直轴转，几何上只是原地打转（转轴与肢体几乎平行），
 *   肘的位置就完全失控 —— 结果「抱臂」会变成「捂嘴」。
 *   改成「从体侧方向起算的仰角 elev + 朝前偏角 azim」之后，
 *   参数和画面里看到的轮廓就一一对应了。
 *
 * @param {Record<string, THREE.Vector3>} axes
 * @param {'left'|'right'|'center'} side
 * @param {number} elevDeg + = 向上
 * @param {number} azimDeg + = 向前
 * @returns {THREE.Quaternion|null}
 */
export function aimQuat(axes, side, elevDeg, azimDeg, twistDeg = 0) {
  if (!axes.limb) return null;

  const e = Math.max(-170, Math.min(170, elevDeg)) * D2R;
  const a = Math.max(-170, Math.min(170, azimDeg)) * D2R;

  // 体侧方向：右臂沿 +R，左臂沿 −R
  const s = axes.right.clone();
  if (side === 'left') s.negate();

  const dir = new THREE.Vector3()
    .addScaledVector(s, Math.cos(e) * Math.cos(a))
    .addScaledVector(axes.forward, Math.cos(e) * Math.sin(a))
    .addScaledVector(axes.up, Math.sin(e))
    .normalize();

  const qAlign = new THREE.Quaternion().setFromUnitVectors(axes.limb, dir);

  if (!twistDeg) return qAlign;

  // twist 绕「瞄准之后的肢体方向」转，不是绕静息方向 ——
  // 所以必须后乘（左乘到 qAlign 之前），否则等于没转。
  // 左右符号取反，这样表里写正数就表示「两侧都向内旋」。
  const angle = (side === 'left' ? -twistDeg : twistDeg) * D2R;
  const qTwist = new THREE.Quaternion().setFromAxisAngle(dir, angle);
  return qTwist.multiply(qAlign);
}

/**
 * 把「轴 → 角度」列表和可选的瞄准目标写成四元数增量，叠加到骨骼静息旋转上。
 * 轴存在父骨静息系里，所以父骨一动子骨自动跟随。
 *
 * @param {THREE.Object3D} node
 * @param {THREE.Quaternion} restLocal
 * @param {Record<string, THREE.Vector3>} axes
 * @param {Array<{axis: string, deg: number}>} rots
 * @param {{side: string, elev: number, azim: number, twist?: number}|null} [aim]
 */
export function applyBoneRotations(node, restLocal, axes, rots, aim = null) {
  const q = new THREE.Quaternion();
  const tmp = new THREE.Quaternion();

  // 先瞄准（决定肢体朝向 + 扭转），再叠局部轴旋转（弯曲等）
  if (aim) {
    const qa = aimQuat(axes, aim.side, aim.elev, aim.azim, aim.twist ?? 0);
    if (qa) q.multiply(qa);
  }

  for (const r of rots) {
    if (!r.deg || Math.abs(r.deg) < 1e-5) continue;
    const axis = axes[r.axis];
    if (!axis) continue;
    tmp.setFromAxisAngle(axis, (r.deg * Math.PI) / 180);
    q.multiply(tmp);
  }

  // newLocal = q * restLocal
  node.quaternion.copy(restLocal).premultiply(q);
}
