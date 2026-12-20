import { Vector3 } from "three";

/**
 * 从 MediaPipe 的姿态世界关键点，算出“大臂该指向哪、小臂该指向哪、手掌该指向哪”。
 *
 * 关键点编号（Holistic / Pose 通用）：
 *   11 左肩  12 右肩  13 左肘  14 右肘  15 左腕  16 右腕
 *   19 左手食指根  20 右手食指根（世界坐标里也有）
 *
 * 注意：MediaPipe 的“左右”是按图像来的，非镜像摄像头下和真人相反，
 *      所以这里统一用「图像左/图像右」，由调用方决定映射到模型的哪一侧。
 */

export interface WorldPoint {
  visibility?: number;
  x: number;
  y: number;
  z: number;
}

export type Side = "left" | "right";

const IDX = {
  left: { shoulder: 11, elbow: 13, wrist: 15, index: 19 },
  right: { shoulder: 12, elbow: 14, wrist: 16, index: 20 },
};

const sub = (a: WorldPoint, b: WorldPoint, xSign: number, ySign: number, zSign: number) => ({
  x: (a.x - b.x) * xSign,
  y: (a.y - b.y) * ySign,
  z: zSign === 0 ? 0 : (a.z - b.z) * zSign,
});

const norm = (v: { x: number; y: number; z: number }) => {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
};

export interface ArmTargets {
  upperArmDir: { x: number; y: number; z: number };
  foreArmDir: { x: number; y: number; z: number };
  /** 手掌方向（腕 → 食指根），没有手的点时为空 */
  handDir: { x: number; y: number; z: number } | null;
}

/**
 * @param world  MediaPipe 的姿态世界关键点（米）
 * @param side   图像上的左/右
 * @param zSign  MediaPipe 的 z 与 three.js 的 z 方向可能相反，用 ±1 校正，深度模式传 0 忽略单目 Z
 */
export function armTargets(
  world: WorldPoint[] | null | undefined,
  side: Side,
  xSign = 1,
  ySign = -1,
  zSign = -1,
): ArmTargets | null {
  if (!world || world.length < 33) return null;
  const i = IDX[side];
  const shoulder = world[i.shoulder];
  const elbow = world[i.elbow];
  const wrist = world[i.wrist];
  if (!shoulder || !elbow || !wrist) return null;

  const upper = sub(elbow, shoulder, xSign, ySign, zSign);
  const fore = sub(wrist, elbow, xSign, ySign, zSign);
  if (zSign !== 0) {
    // MediaPipe 世界坐标为米。拒绝丢点造成的极短或异常拉长的骨段。
    for (const v of [upper, fore]) {
      const length = Math.hypot(v.x, v.y, v.z);
      if (!Number.isFinite(length) || length < 0.05 || length > 0.7) return null;
    }
  }
  if (Math.hypot(upper.x, upper.y, upper.z) < 1e-4) return null;
  if (Math.hypot(fore.x, fore.y, fore.z) < 1e-4) return null;

  const index = world[i.index];
  const palm = index && sub(index, wrist, xSign, ySign, zSign);
  // 深度模式下用掌段的平面投影判定指向是否稳定，太短则沿用小臂方向。
  const minPalm = zSign === 0 ? 0.02 : 1e-4;
  const hand = palm && Math.hypot(palm.x, palm.y, palm.z) > minPalm ? palm : null;

  return {
    upperArmDir: norm(upper),
    foreArmDir: norm(fore),
    handDir: hand ? norm(hand) : null,
  };
}

/** 把 {x,y,z} 写进 three 向量（避免每帧 new） */
export function toVector3(
  v: { x: number; y: number; z: number },
  out: { set: (x: number, y: number, z: number) => void },
): void {
  out.set(v.x, v.y, v.z);
}

// null 表示普通摄像头。深度模式即使缺帧也传入对象，绝不切换到单目估计。
type DepthInput = { direction: Vector3; meters: number };
const elbowLimit = (155 * Math.PI) / 180;

export type ArmView = { points: WorldPoint[]; aspect: number };
const ramp = (v: number) => Math.max(0, Math.min(1, v));
const visible = (p: WorldPoint) => p && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 &&
  (p.visibility ?? 1) >= .35;

// 正面直臂平举时，画面边缘的腕点经常来自外推。按离边缘的距离逐渐转用肘点。
// 返回 undefined 表示沿用三维方向，null 表示出画且肩肘证据不足，保持姿势。
function sweepHint(world: WorldPoint[], side: Side, view: ArmView) {
  const { points, aspect } = view;
  const i = IDX[side], otherId = side === "left" ? 12 : 11;
  const s = points[i.shoulder], e = points[i.elbow], w = points[i.wrist], other = points[otherId];
  if (!w || !Number.isFinite(w.x) || !(aspect > 0 && Number.isFinite(aspect))) return;
  const edge = Math.min(w.x, 1 - w.x);
  const clipped = edge <= 0 || (edge < .06 && (!visible(w) || (world[i.wrist]?.visibility ?? 1) < .35));
  const fallback = clipped ? null : undefined;
  if (![s, e, other].every(visible) || ![i.shoulder, i.elbow, otherId].every(id =>
    world[id] && (world[id].visibility ?? 1) >= .35)) return fallback;
  const span = Math.abs(s.x - other.x);
  if (span < .08) return fallback;
  const shoulder = world[i.shoulder], opposite = world[otherId];
  const yaw = Math.abs(shoulder.z - opposite.z) / Math.max(.01, Math.abs(shoulder.x - opposite.x));
  const outward = Math.sign(s.x - other.x);
  const ex = (e.x - s.x) * outward / span, ey = (e.y - s.y) / (span * aspect);
  const dx = (w.x - s.x) * outward / span, dy = (w.y - s.y) / (span * aspect);
  if (dx < -.08 || ex < -.08 || ex - dx > .16 || !(yaw < .65)) return fallback;
  // 出画时只对明确向侧方展开的大臂作近似。肘也出画或转身时不猜前伸。
  if (clipped && (ex < .38 || Math.abs(ey) > .28 || yaw > .35)) return null;
  if (!clipped && !visible(w)) return;
  const trust = clipped ? 0 : ramp(edge / .10) * ramp(((w.visibility ?? 1) - .35) / .35);
  const level = ramp((.56 - Math.max(Math.abs(ey), trust * Math.abs(dy))) / .3);
  // 以肩宽作尺度。水平投影接近全长时平缓回到侧面，避免在伸直附近放大噪声。
  const elbow = ex / .74, wrist = dx / 1.45;
  const lateral = ramp(elbow + (wrist - elbow) * .55 * trust);
  const angle = lateral * Math.PI / 2;
  const y = -ey / .74 * (1 - trust) - dy / 1.45 * trust;
  const dir = new Vector3(-outward * Math.sin(angle), y, Math.cos(angle)).normalize();
  if (clipped) return { dir, elbowOnly: true, amount: 1 };
  if (!world[i.wrist]) return;
  const front = ramp((shoulder.z - world[i.wrist].z - .015) / .065);
  const amount = level * ramp((.65 - yaw) / .35) * (1 - trust + trust * front * .92);
  return { dir, elbowOnly: false, amount };
}

export function solveArm(world: WorldPoint[], side: Side, depth: DepthInput | null, view?: ArmView) {
  const hint = !depth && view ? sweepHint(world, side, view) : undefined;
  if (hint === null) return null;
  if (hint?.elbowOnly) {
    return { upper: hint.dir, fore: hint.dir, handAim: hint.dir, elbowOnly: true };
  }
  // x 镜像，y 向上，普通相机 z 转为朝向玩家模型正面。与预览视角无关。
  const t = armTargets(world, side, -1, -1, depth ? 0 : -1);
  if (!t) return null;
  const upper = new Vector3().copy(t.upperArmDir);
  const fore = new Vector3().copy(t.foreArmDir);
  const hand = t.handDir && new Vector3().copy(t.handDir);
  if (!Number.isFinite(upper.lengthSq() + fore.lengthSq())) return null;

  if (depth) {
    // 沿用实测胸口与手掌距离的标定，60 cm 达到最大前伸。
    const meters = Number.isFinite(depth.meters) ? depth.meters : 0;
    const push = Math.max(0, Math.min(1, meters / 0.6)) * 1.5;
    upper.addScaledVector(depth.direction, push).normalize();
    fore.addScaledVector(depth.direction, push * 1.15).normalize();
    const handAim = hand?.addScaledVector(depth.direction, push * 1.3).normalize() ?? fore;
    return { upper, fore, handAim };
  }

  // 单目估计按肩→肘、肘→腕独立取三维方向，允许只前伸小臂。
  // 低可见度或明显错误的骨段沿用上一姿势。弯曲极限只用于抑制反折。
  const i = IDX[side];
  for (const id of [i.shoulder, i.elbow, i.wrist]) {
    if ((world[id].visibility ?? 1) < 0.35) return null;
  }
  // 既补足过小的前伸，也纠正过大的前伸。弯肘时保留原有两段方向。
  if (hint && hint.amount > 0) {
    const mix = hint.amount * ramp((upper.dot(fore) - .42) / .4);
    if (mix > 0) {
      upper.lerp(hint.dir, mix).normalize();
      fore.lerp(hint.dir, mix).normalize();
    }
  }
  const angle = upper.angleTo(fore);
  if (angle > elbowLimit) {
    const axis = new Vector3().crossVectors(upper, fore);
    if (axis.lengthSq() < 1e-6) return null;
    fore.copy(upper).applyAxisAngle(axis.normalize(), elbowLimit);
  }
  const handAim = hand && hand.dot(fore) > 0 && (world[i.index].visibility ?? 1) >= 0.35
    ? hand : fore;
  return { upper, fore, handAim };
}
