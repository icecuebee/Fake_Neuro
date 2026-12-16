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
  z: (a.z - b.z) * zSign,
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
 * @param zSign  MediaPipe 的 z 与 three.js 的 z 方向可能相反，用 ±1 校正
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
  if (Math.hypot(upper.x, upper.y, upper.z) < 1e-4) return null;
  if (Math.hypot(fore.x, fore.y, fore.z) < 1e-4) return null;

  const index = world[i.index];
  const hand =
    index && Math.hypot(index.x - wrist.x, index.y - wrist.y, index.z - wrist.z) > 1e-4
      ? sub(index, wrist, xSign, ySign, zSign)
      : null;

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


