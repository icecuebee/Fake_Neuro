/**
 * 表情小工具：Kalidokit 只解出“嘴张开、眨眼、眉毛”，没有“笑”。
 * 这里用 MediaPipe 脸上的几个点补一个“笑容”估计值（0~1）。
 *
 * 难点：很多人放松时嘴角本来就是上翘的（天生微笑唇），
 * 如果只看“嘴角相对唇线抬高多少”，就会一直判定在笑。
 * 办法：记住“你最放松时的嘴角位置”（基线），只看比基线高多少；
 * 基线会极慢地跟着漂，所以一直笑也不会突然失效。
 */

type Point = { x: number; y: number };

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 基线每帧最多往上漂这么多（约 2 分钟才走完大半，长时间笑也不会马上失效） */
const CREEP = 0.0002;

let neutralLift: number | null = null;
let neutralWidth: number | null = null;
let smoothedSmile = 0;
let lastMouthWidth = 0.36;

/** 上一次的嘴宽（相对脸宽），用来区分「哦」和「啊」 */
export function getMouthWidth(): number {
  return lastMouthWidth;
}

/**
 * MediaPipe FaceMesh 常用点：
 * 234/454 左右脸最宽处，61/291 左右嘴角，13/14 上下唇内侧
 */
export function updateFaceMetrics(landmarks: Point[] | null | undefined): {
  smile: number;
  mouthOpen: number;
} {
  if (!landmarks || landmarks.length < 468) return { smile: smoothedSmile, mouthOpen: 0 };

  const faceWidth = dist(landmarks[234], landmarks[454]) || 1e-6;
  const mouthWidth = dist(landmarks[61], landmarks[291]) / faceWidth;
  const mouthHeight = dist(landmarks[13], landmarks[14]) / faceWidth;

  const cornerY = (landmarks[61].y + landmarks[291].y) / 2;
  const lipY = (landmarks[13].y + landmarks[14].y) / 2;
  const lift = (lipY - cornerY) / faceWidth; // 嘴角高于唇线 → 正数

  // --- 基线：记录“你最放松时的嘴角” ---
  if (neutralLift === null) {
    neutralLift = lift;
  } else if (lift < neutralLift) {
    neutralLift = lift; // 更放松的瞬间，立刻跟上
  } else {
    neutralLift += (lift - neutralLift) * CREEP; // 否则极慢地往上漂
  }

  if (neutralWidth === null) {
    neutralWidth = mouthWidth;
  } else if (mouthWidth < neutralWidth) {
    neutralWidth = mouthWidth;
  } else {
    neutralWidth += (mouthWidth - neutralWidth) * CREEP;
  }

  // 只看“比基线高出多少”，并留一点死区，避免天生微笑唇误判
  const byLift = clamp01((lift - neutralLift - 0.004) / 0.03);
  const byWidth = clamp01((mouthWidth - neutralWidth - 0.01) / 0.08);

  let raw = clamp01(byLift * 0.7 + byWidth * 0.3);
  if (raw < 0.12) raw = 0; // 轻微波动不算笑

  smoothedSmile = smoothedSmile * 0.6 + raw * 0.4;
  lastMouthWidth = lastMouthWidth * 0.8 + mouthWidth * 0.2;

  return {
    smile: Math.round(smoothedSmile * 100) / 100,
    mouthOpen: Math.round(clamp01(mouthHeight / 0.055) * 100) / 100,
  };
}

/** 换人/重新校准（暂时没用到，留给以后“点一下校准”按钮） */
export function resetFaceBaseline(): void {
  neutralLift = null;
  neutralWidth = null;
  smoothedSmile = 0;
}

