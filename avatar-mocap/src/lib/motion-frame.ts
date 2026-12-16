/**
 * 从 VRM 模型身上「拍一张数字照片」：把此刻的骨骼角度、手臂抬起角度、
 * 头部朝向、表情系数，打包成一个 MotionFrame。
 *
 * 打光、渲染都不用管，这里只读数字 —— 读一帧只要零点几毫秒。
 */

import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import type { TFace } from "kalidokit";

import { getFaceMetrics, getHandGestures, isPersonVisible } from "@/lib/motion-bus";
import type { MotionFrame, MotionMetrics } from "@/lib/motion-types";

const RAD2DEG = 180 / Math.PI;
const round1 = (v: number) => Math.round(v * 10) / 10;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 我们要抄下来的骨骼（VRM 标准人形骨架的名字，全世界的 VRM 都一样） */
const BONE_NAMES: VRMHumanBoneName[] = [
  "hips",
  "spine",
  "chest",
  "neck",
  "head",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
  "leftUpperLeg",
  "leftLowerLeg",
  "rightUpperLeg",
  "rightLowerLeg",
];

const DOWN = new THREE.Vector3(0, -1, 0);
const _p1 = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _p3 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _euler = new THREE.Euler();

function worldOf(vrm: VRM, name: VRMHumanBoneName, out: THREE.Vector3): boolean {
  const node = vrm.humanoid?.getNormalizedBoneNode(name);
  if (!node) return false;
  node.getWorldPosition(out);
  return true;
}

/** 大臂抬起的角度（0=下垂，90=平举，180=举过头顶）+ 手肘弯曲角度 */
function armMetrics(vrm: VRM, side: "left" | "right"): { raise: number; bend: number } {
  const upperName = `${side}UpperArm` as VRMHumanBoneName;
  const lowerName = `${side}LowerArm` as VRMHumanBoneName;
  const handName = `${side}Hand` as VRMHumanBoneName;

  if (!worldOf(vrm, upperName, _p1) || !worldOf(vrm, lowerName, _p2) || !worldOf(vrm, handName, _p3)) {
    return { raise: 0, bend: 0 };
  }

  _v1.subVectors(_p2, _p1); // 大臂方向
  _v2.subVectors(_p3, _p2); // 小臂方向
  if (_v1.lengthSq() < 1e-8 || _v2.lengthSq() < 1e-8) return { raise: 0, bend: 0 };

  _v1.normalize();
  _v2.normalize();

  const raise = Math.acos(Math.min(1, Math.max(-1, _v1.dot(DOWN)))) * RAD2DEG;
  const bend = Math.acos(Math.min(1, Math.max(-1, _v1.dot(_v2)))) * RAD2DEG;

  return { raise: round1(raise), bend: round1(bend) };
}

export function buildMotionFrame(vrm: VRM, face: TFace | null): MotionFrame {
  vrm.scene.updateMatrixWorld(true);
  const tracking = isPersonVisible();

  const bones: Record<string, [number, number, number]> = {};
  for (const name of BONE_NAMES) {
    const node = vrm.humanoid?.getNormalizedBoneNode(name);
    if (!node) continue;
    _euler.setFromQuaternion(node.quaternion, "XYZ");
    bones[name] = [
      round1(_euler.x * RAD2DEG),
      round1(_euler.y * RAD2DEG),
      round1(_euler.z * RAD2DEG),
    ];
  }

  const left = armMetrics(vrm, "left");
  const right = armMetrics(vrm, "right");
  const gestures = getHandGestures();
  const extraFace = getFaceMetrics();

  let hipsY = 0;
  if (worldOf(vrm, "hips", _p1)) hipsY = round1(_p1.y * 100) / 100;

  const head = face ? face.head : null;
  const expression = vrm.expressionManager;

  const metrics: MotionMetrics = {
    leftArmRaise: left.raise,
    leftElbowBend: left.bend,
    rightArmRaise: right.raise,
    rightElbowBend: right.bend,
    headYaw: head ? round1(head.y * RAD2DEG) : 0,
    headPitch: head ? round1(head.x * RAD2DEG) : 0,
    headRoll: head ? round1(head.z * RAD2DEG) : 0,
    mouthOpen: round1(Math.max(face ? face.mouth.shape.A : 0, extraFace.mouthOpen) * 100) / 100,
    smile:
      round1(Math.max(extraFace.smile, expression?.getValue("happy") ?? 0, expression?.getValue("relaxed") ?? 0) * 100) /
      100,
    blinkLeft: face ? round1(clamp01(1 - face.eye.l) * 100) / 100 : 0,
    blinkRight: face ? round1(clamp01(1 - face.eye.r) * 100) / 100 : 0,
    browUp: face ? round1(clamp01(Math.max(face.brow, extraFace.browUp)) * 100) / 100 : 0,
    leftGesture: gestures.left,
    rightGesture: gestures.right,
  };

  return {
    v: 1,
    t: Date.now(),
    source: tracking ? "webcam" : "idle",
    tracking,
    bones,
    hipsY,
    metrics,
  };
}
