/**
 * 朝向探测与自动对齐
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么必须做这件事
 * ══════════════════════════════════════════════════════════════
 * VRM 0.x 的模型朝 −Z，VRM 1.0 朝 +Z。three-vrm 里虽然有
 * `VRMUtils.rotateVRM0()`，但**加载器从不自动调用它**（已核对 3.5.5 源码：
 * 只有定义，没有调用点）。所以同一个加载流程，遇到 VRM0 模型
 * 就会得到「背对相机」的画面，而且动作的前后方向全反。
 *
 * 与其判断版本号，不如直接看几何：脚趾相对脚踝的方向就是「前」。
 * 拿到这个方向后把整个模型绕 Y 转到朝 +Z，后面所有代码就可以
 * 放心假设「角色朝 +Z」。
 *
 * 这个函数同时被 load.js（对齐）和 frame.js（建轴）使用，
 * 保证两处对「前」的理解永远一致。
 */

import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);

function horizontal(v) {
  return new THREE.Vector3(v.x, 0, v.z);
}

/**
 * 从骨骼几何探测角色面朝方向。
 *
 * @param {import('@pixiv/three-vrm').VRM} vrm
 * @returns {{ forward: THREE.Vector3, source: string, detail: Record<string, number[]> }}
 */
export function detectForward(vrm) {
  const h = vrm.humanoid;
  const pos = (name) => {
    const node = h.getNormalizedBoneNode(name);
    return node ? node.getWorldPosition(new THREE.Vector3()) : null;
  };

  const detail = {};

  // ① 脚趾相对脚踝 —— 最可靠
  const toeDirs = [];
  for (const [toeName, footName] of [
    ['leftToes', 'leftFoot'],
    ['rightToes', 'rightFoot'],
  ]) {
    const tp = pos(toeName);
    const fp = pos(footName);
    if (tp && fp) {
      const d = horizontal(tp.clone().sub(fp));
      detail[`${footName}->${toeName}`] = d.toArray().map((x) => +x.toFixed(3));
      if (d.lengthSq() > 1e-6) toeDirs.push(d.normalize());
    }
  }
  if (toeDirs.length) {
    const avg = toeDirs.reduce((a, b) => a.add(b), new THREE.Vector3());
    if (avg.lengthSq() > 1e-6) {
      return { forward: avg.normalize(), source: 'toes', detail };
    }
  }

  // ② 两眼连线给「右」，前 = up × right
  const le = pos('leftEye');
  const re = pos('rightEye');
  if (le && re) {
    const rightDir = horizontal(re.clone().sub(le));
    detail['leftEye->rightEye'] = rightDir.toArray().map((x) => +x.toFixed(3));
    if (rightDir.lengthSq() > 1e-6) {
      rightDir.normalize();
      // right = forward × up  ⇒  forward = up × right
      const fwd = UP.clone().cross(rightDir).normalize();
      return { forward: fwd, source: 'eyes', detail };
    }
  }

  // ③ 兜底：假设 +Z（VRM 1.0 的默认）
  return { forward: new THREE.Vector3(0, 0, 1), source: 'fallback(+Z)', detail };
}

/**
 * 把模型绕 Y 旋转，使其面朝 +Z。
 * 已经朝 +Z 就不动（避免无意义的浮点误差）。
 *
 * @param {import('@pixiv/three-vrm').VRM} vrm
 * @returns {{ rotatedDeg: number, source: string, before: number[], detail: object }}
 */
export function alignToForward(vrm) {
  vrm.humanoid.resetNormalizedPose();
  vrm.scene.updateMatrixWorld(true);

  const { forward, source, detail } = detectForward(vrm);
  const before = forward.toArray().map((x) => +x.toFixed(4));

  // 当前朝向相对 +Z 的偏角（绕 Y）
  const angle = Math.atan2(forward.x, forward.z);
  const deg = (angle * 180) / Math.PI;

  // 小于 2° 就别动了
  if (Math.abs(deg) < 2) {
    return { rotatedDeg: 0, source, before, detail };
  }

  // 绕 Y 转 −angle，让 forward 对齐 +Z
  vrm.scene.rotation.y -= angle;
  vrm.scene.updateMatrixWorld(true);

  return { rotatedDeg: -deg, source, before, detail };
}
