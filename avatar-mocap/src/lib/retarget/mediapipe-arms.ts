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

// 仅处理正对相机、近水平的直臂。转向镜头时肩腕在画面中的距离会缩短。
// 按肩宽归一化，逐步增加几何约束。仅凭缩短无法判断前后，仍需正向证据。
function correctSweep(world: WorldPoint[], side: Side, view: ArmView, upper: Vector3, fore: Vector3) {
  const { points, aspect } = view;
  const i = IDX[side];
  const s = points[i.shoulder], e = points[i.elbow], w = points[i.wrist];
  const otherId = side === "left" ? 12 : 11;
  const other = points[otherId];
  if (!world[otherId] || !Number.isFinite(aspect) || aspect <= 0) return;
  for (const p of [s, e, w, other]) {
    if (!p || !(p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 && (p.visibility ?? 1) >= .35)) return;
  }
  const span = Math.abs(s.x - other.x);
  if (span < .08) return;
  const shoulder = world[i.shoulder], wrist = world[i.wrist], opposite = world[otherId];
  const yaw = Math.abs(shoulder.z - opposite.z) / Math.max(.01, Math.abs(shoulder.x - opposite.x));
  const dx = (w.x - s.x) / span, dy = (w.y - s.y) / (span * aspect);
  const ex = (e.x - s.x) / span, ey = (e.y - s.y) / (span * aspect);
  const outward = Math.sign(s.x - other.x);
  if (dx * outward < -.08 || ex * outward < -.08 || (ex - dx) * outward > .16) return;
  const ramp = (v: number) => Math.max(0, Math.min(1, v));
  const level = ramp((.56 - Math.max(Math.abs(dy), Math.abs(ey))) / .3);
  const alignment = ramp((upper.dot(fore) - .42) / .4) * ramp((.65 - yaw) / .35);
  const front = ramp((shoulder.z - wrist.z - .015) / .065);
  // 1.45 个肩宽是伸直手臂的近似投影上限。保留原始方向，避免硬切。
  const x = -dx / 1.45, y = -dy / 1.45;
  const z = Math.sqrt(Math.max(0, 1 - x*x - y*y));
  const amount = .9 * front * level * alignment * ramp((z - .24) / .4);
  if (!(amount > 0) || z <= (upper.z + fore.z) / 2) return;
  const target = new Vector3(x, y, z);
  upper.lerp(target, amount).normalize();
  fore.lerp(target, amount).normalize();
}

export function solveArm(world: WorldPoint[], side: Side, depth: DepthInput | null, view?: ArmView) {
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
  if (view) correctSweep(world, side, view, upper, fore);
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
