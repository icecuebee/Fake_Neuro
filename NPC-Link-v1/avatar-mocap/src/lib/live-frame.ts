/**
 * 把「当前这一帧动捕数据」整理成语义层要的格式。
 *
 * 数据全部来自 MediaPipe 关键点 + 深度，不经过 VRM，
 * 所以小人映射得对不对，不影响这句话的内容。
 */

import { getFaceMetrics, getHandForward, getHandGestures, getHandMarks, getPoseWorld, getWristTrack, isLocalTracking } from "@/lib/motion-bus";
import type { Gesture, MotionFrame } from "@/lib/motion-types";

const DOWN = { x: 0, y: -1, z: 0 };


// 注意：算“夹角”必须用原始坐标，不能套那些给渲染用的符号翻转，
// 否则两段骨头的夹角会被扭曲（之前手肘一直报 80° 就是这个原因）。
const sub = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z,
});

const norm = (v: { x: number; y: number; z: number }) => {
  const l = Math.hypot(v.x, v.y, v.z) || 1e-6;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
};

const dot = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
  a.x * b.x + a.y * b.y + a.z * b.z;

const angleDeg = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
  Math.acos(Math.min(1, Math.max(-1, dot(norm(a), norm(b))))) * (180 / Math.PI);

const round1 = (v: number) => Math.round(v * 10) / 10;

/** 从身体关键点算一侧手臂的抬起角和手肘弯曲 */
function armAngles(
  world: Array<{ x: number; y: number; z: number }>,
  side: "left" | "right",
): { raise: number; elbow: number } {
  const i = side === "left" ? { s: 11, e: 13, w: 15 } : { s: 12, e: 14, w: 16 };
  const s = world[i.s];
  const e = world[i.e];
  const w = world[i.w];
  if (!s || !e || !w) return { raise: 0, elbow: 0 };

  const upper = sub(e, s);
  const fore = sub(w, e);
  if (Math.hypot(upper.x, upper.y, upper.z) < 1e-4) return { raise: 0, elbow: 0 };
  if (Math.hypot(fore.x, fore.y, fore.z) < 1e-4) return { raise: 0, elbow: 0 };

  return { raise: round1(angleDeg(upper, DOWN)), elbow: round1(angleDeg(upper, fore)) };
}

/** 给测试日志用的中间量 */
export const lastDebug: Record<string, number | boolean | string> = {};

export function buildLiveFrame(): MotionFrame | null {
  if (!isLocalTracking()) return null;
  const world = getPoseWorld();
  if (!world || world.length < 33) return null;

  // 语义层用“真人自己的左右”：实测图像左 = 真人左
  const left = armAngles(world, "left");
  const right = armAngles(world, "right");

  const gestures = getHandGestures();
  const face = getFaceMetrics();
  const forward = getHandForward();

  // 面无表情时的微笑误判：只有明显上扬才算
  const smile = face.smile > 0.88 ? face.smile : 0;
  lastDebug.smileRaw = face.smile;
  lastDebug.mouthOpenRaw = face.mouthOpen;

  // 连贯动作：挥手（最近约 1.2 秒里手腕左右来回摆）
  const wave = detectWave();

  // 双手手势：两手食指交叉 = 比叉（表示“不”）
  const cross = detectCross();
  lastDebug.wave = wave;
  lastDebug.cross = cross;

  return {
    v: 1,
    t: Date.now(),
    source: "webcam",
    tracking: true,
    bones: {},
    hipsY: 0,
    metrics: {
      leftArmRaise: left.raise,
      leftElbowBend: left.elbow,
      rightArmRaise: right.raise,
      rightElbowBend: right.elbow,
      headYaw: 0,
      headPitch: 0,
      headRoll: 0,
      mouthOpen: Number(face.mouthOpen.toFixed(2)),
      smile: Number(smile.toFixed(2)),
      blinkLeft: 0,
      blinkRight: 0,
      browUp: Number(face.browUp.toFixed(2)),
      leftGesture: (cross ? "cross" : gestures.left ?? "unknown") as Gesture,
      rightGesture: (cross ? "cross" : gestures.right ?? "unknown") as Gesture,
    },
    forward: {
      left: Number(forward.left.toFixed(2)),
      right: Number(forward.right.toFixed(2)),
    },
    sequence: { wave },
    debug: lastDebug,
  } as MotionFrame & {
    forward: { left: number; right: number };
    sequence: { wave: boolean };
    debug: typeof lastDebug;
  };
}

/** 挥手：最近 1.2 秒里，手腕在水平方向来回摆（至少 3 次换向）+ 幅度够大 */
function detectWave(): boolean {
  const track = getWristTrack();
  if (track.length < 10) return false;
  const now = Date.now();
  const recent = track.filter((p) => now - p.t < 1200);
  if (recent.length < 8) return false;

  const xs = recent.map((p) => p.lx);
  const amp = Math.max(...xs) - Math.min(...xs);
  if (amp < 0.02) return false;

  let turns = 0;
  let dir = 0;
  lastDebug.waveAmp = Number(amp.toFixed(3));
  lastDebug.waveSamples = recent.length;
  for (let i = 1; i < recent.length; i += 1) {
    const d = Math.sign(recent[i].lx - recent[i - 1].lx);
    if (d !== 0 && d !== dir) {
      if (dir !== 0) turns += 1;
      dir = d;
    }
  }
  lastDebug.waveTurns = turns;
  return turns >= 2;
}

/** 比叉：两只手的食指交叉（指尖靠近 + 两根食指方向明显不平行） */
function detectCross(): boolean {
  const { left, right } = getHandMarks();
  if (!left || !right) return false;
  const lt = left[8];
  const rt = right[8];
  if (!lt || !rt) return false;

  const dist = Math.hypot(lt.x - rt.x, lt.y - rt.y);
  lastDebug.crossDist = Number(dist.toFixed(3));
  if (dist > 0.09) return false;

  const lDir = { x: left[8].x - left[5].x, y: left[8].y - left[5].y };
  const rDir = { x: right[8].x - right[5].x, y: right[8].y - right[5].y };
  const lLen = Math.hypot(lDir.x, lDir.y) || 1e-6;
  const rLen = Math.hypot(rDir.x, rDir.y) || 1e-6;
  const cos = (lDir.x * rDir.x + lDir.y * rDir.y) / (lLen * rLen);
  lastDebug.crossCos = Number(cos.toFixed(2));
  return cos < 0.7; // 夹角大于约 45°
}






