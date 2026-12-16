/**
 * 用「世界坐标」做手臂重定向（IK/瞄准），而不是套欧拉角。
 *
 * 为什么这样做：
 *   套四元数要求“模型骨头的坐标系”和发数据那边完全一致，差一点就甩手臂；
 *   而瞄准只关心“这根骨头该指向哪个方向”，
 *   方向来自 MediaPipe 的三维关键点（米），对谁都一样。
 *
 * 数学：
 *   1. 记下骨头在初始姿态下指向子骨骼的方向（局部坐标）r
 *   2. 每帧知道目标世界方向 d
 *   3. 让 (父世界旋转 · 本地旋转) · r == d
 *      → 本地旋转 q = 父世界⁻¹ · A · 父世界，A 是把 r 转到 d 的最小旋转
 */

import * as THREE from "three";

/** 把整条骨骼链缓存下来，避免每帧分配 */
export interface BoneChain {
  name: string;
  node: THREE.Object3D;
  /** 初始姿态下“指向子骨骼”的局部方向 */
  restDir: THREE.Vector3;
}

const _parentQuat = new THREE.Quaternion();
const _baseDir = new THREE.Vector3();
const _aim = new THREE.Quaternion();
const _desired = new THREE.Quaternion();

/**
 * 让 node 指向 targetWorldDir。
 * @param node         要摆的骨头
 * @param restDir      初始姿态下它指向子骨骼的方向（局部）
 * @param targetWorldDir 目标世界方向（会被归一化）
 * @param slerp        0~1，越小越平滑
 */
export function aimBone(
  node: THREE.Object3D,
  restDir: THREE.Vector3,
  targetWorldDir: THREE.Vector3,
  slerp: number,
): void {
  const parent = node.parent;
  if (!parent) return;
  if (targetWorldDir.lengthSq() < 1e-8) return;

  parent.getWorldQuaternion(_parentQuat);
  _baseDir.copy(restDir).applyQuaternion(_parentQuat).normalize();
  _aim.setFromUnitVectors(_baseDir, targetWorldDir.clone().normalize());

  // q_local = parent⁻¹ · A · parent
  _desired.copy(_parentQuat).invert().multiply(_aim).multiply(_parentQuat);
  node.quaternion.slerp(_desired, Math.min(1, Math.max(0, slerp)));
}

/** 量出某根骨头在初始姿态下指向子骨骼的局部方向 */
export function measureRestDir(
  bone: THREE.Object3D,
  child: THREE.Object3D,
): THREE.Vector3 {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  bone.getWorldPosition(a);
  child.getWorldPosition(b);
  const dir = b.sub(a);
  if (dir.lengthSq() < 1e-10) return new THREE.Vector3(0, 1, 0);
  dir.normalize();
  // 换到骨头自己的局部坐标系（初始姿态下归一化骨骼的本地旋转是单位四元数，
  // 但为了稳，还是用世界旋转的逆来转一次）
  const q = new THREE.Quaternion();
  bone.getWorldQuaternion(q);
  return dir.applyQuaternion(q.invert());
}
