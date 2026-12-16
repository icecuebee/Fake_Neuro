/**
 * 一个极小的“数据总线”：把分散在各处的动捕信息汇总成一处。
 *
 *   camera-widget  →  setHandGesture() / setFaceMetrics()   （每帧，MediaPipe 的原始结果）
 *   vrm-avatar     →  registerMotionSource()                 （注册“怎么取一帧骨骼数据”）
 *   use-motion-sampler → sampleMotionFrame()                 （每秒取一次）
 *
 * 这样以后要加新的数据源（比如游戏事件、手柄、麦克风），只要往这里塞就行。
 */

import type { Gesture, MotionFrame } from "@/lib/motion-types";

type MotionSource = () => MotionFrame | null;

let source: MotionSource | null = null;

const gestures: Record<"left" | "right", Gesture> = { left: "unknown", right: "unknown" };
const faceMetrics = { smile: 0, mouthOpen: 0, browUp: 0 };
/** 手腕到镜头的真实距离（毫米），来自深度相机；0 = 没测到 */
const handDepth = { left: 0, right: 0 };
/** 手腕相对肩膀“往前伸了多少米”（正数=往前），比绝对距离稳定得多 */
const handForward = { left: 0, right: 0 };
/** 最近一帧 MediaPipe 的三维身体关键点（米），给语义层用 */
let poseWorld: Array<{ x: number; y: number; z: number }> | null = null;
let poseAt = 0;

/** 手腕轨迹（约 2 秒），用来识别“挥手”这种连贯动作 */
type TrackPoint = { t: number; lx: number; rx: number; ly: number; ry: number };
const wristTrack: TrackPoint[] = [];
/** 最近一帧双手的 21 个点，用来识别“比叉”这类双手手势 */
let handMarks: { left: Array<{ x: number; y: number }> | null; right: Array<{ x: number; y: number }> | null } = {
  left: null,
  right: null,
};

/** 摄像头画面里到底有没有人（MediaPipe 有没有吐出身位关键点） */
let personVisible = false;

export function setPersonVisible(visible: boolean): void {
  personVisible = visible;
}

export function isPersonVisible(): boolean {
  return personVisible;
}

/** VRMAvatar 挂载时注册；返回取消注册的函数 */
export function registerMotionSource(fn: MotionSource): () => void {
  source = fn;
  return () => {
    if (source === fn) source = null;
  };
}

/** 取一帧。模型还没加载好时返回 null */
export function sampleMotionFrame(): MotionFrame | null {
  if (!source) return null;
  try {
    return source();
  } catch (err) {
    console.warn("[motion-bus] 取帧失败", err);
    return null;
  }
}

export function hasMotionSource(): boolean {
  return source !== null;
}

export function setHandGesture(side: "left" | "right", gesture: Gesture): void {
  gestures[side] = gesture;
}

export function getHandGestures(): Record<"left" | "right", Gesture> {
  return { left: gestures.left, right: gestures.right };
}

export function setFaceMetrics(patch: Partial<typeof faceMetrics>): void {
  if (typeof patch.smile === "number") faceMetrics.smile = patch.smile;
  if (typeof patch.mouthOpen === "number") faceMetrics.mouthOpen = patch.mouthOpen;
  if (typeof patch.browUp === "number") faceMetrics.browUp = patch.browUp;
}

export function setHandDepth(side: "left" | "right", mm: number): void {
  handDepth[side] = mm;
}

export function pushWristTrack(p: TrackPoint): void {
  wristTrack.push(p);
  while (wristTrack.length > 90) wristTrack.shift();
}

export function getWristTrack(): TrackPoint[] {
  return wristTrack;
}

export function setHandMarks(
  left: Array<{ x: number; y: number }> | null,
  right: Array<{ x: number; y: number }> | null,
): void {
  handMarks = { left, right };
}

export function getHandMarks(): typeof handMarks {
  return handMarks;
}

export function setPoseWorld(points: Array<{ x: number; y: number; z: number }> | null): void {
  poseWorld = points;
  poseAt = Date.now();
}

export function getPoseWorld(): Array<{ x: number; y: number; z: number }> | null {
  return poseWorld;
}

/** 摄像头动捕是否在跑（1 秒内有过关键点） */
export function isLocalTracking(): boolean {
  return poseWorld !== null && Date.now() - poseAt < 1000;
}

export function setHandForward(side: "left" | "right", meters: number): void {
  handForward[side] = meters;
}

export function getHandForward(): { left: number; right: number } {
  return handForward;
}

export function getHandDepth(): { left: number; right: number } {
  return handDepth;
}

export function getFaceMetrics(): typeof faceMetrics {
  return faceMetrics;
}




