/**
 * 手指：从 MediaPipe 的 21 个手部关键点算“每根手指弯了多少”，
 * 再用加载时量出来的“弯曲轴”去转 VRM 的手指骨骼。
 *
 * 为什么不用 Kalidokit 那套欧拉角：
 *   它假设手的初始朝向是某个固定值，模型不一样就交叉/穿模。
 *   这里只用一个标量（弯曲角度）+ 一根事先量好的轴，方向和大小分开控制。
 */

type Point = { x: number; y: number; z?: number };

/** 每根手指的关键点下标：根、近端、远端、指尖 */
export const FINGER_JOINTS: Record<string, [number, number, number, number]> = {
  Index: [5, 6, 7, 8],
  Middle: [9, 10, 11, 12],
  Ring: [13, 14, 15, 16],
  Little: [17, 18, 19, 20],
  Thumb: [1, 2, 3, 4],
};

const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y, z: (a.z ?? 0) - (b.z ?? 0) });
const len = (v: { x: number; y: number; z: number }) => Math.hypot(v.x, v.y, v.z) || 1e-6;

const angleBetween = (
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
) => {
  const d = (a.x * b.x + a.y * b.y + a.z * b.z) / (len(a) * len(b));
  return Math.acos(Math.min(1, Math.max(-1, d)));
};

/**
 * @returns 每根手指三个关节的弯曲角（弧度），拿不到手时返回 null
 */
export function handCurls(
  landmarks: Point[] | null | undefined,
): Record<string, [number, number, number]> | null {
  if (!landmarks || landmarks.length < 21) return null;
  const out: Record<string, [number, number, number]> = {};

  // Independent CMC opposition and MCP/IP flexion. Use 3D ratios to tolerate wrist roll.
  const [a, b, c, d] = [1, 2, 3, 4].map((i) => landmarks[i]);
  const scale = len(sub(landmarks[9], landmarks[0]));
  const reach = len(sub(d, landmarks[17])) / scale;
  const oppose = Math.min(0.88, Math.max(0, (1.45 - reach) * 0.85));
  out.Thumb = [
    oppose,
    Math.min(0.87, Math.max(0, angleBetween(sub(b, a), sub(c, b)) - 0.09)),
    Math.min(1.1, Math.max(0, angleBetween(sub(c, b), sub(d, c)) - 0.07)),
  ];

  for (const [name, [mcp, pip, dip, tip]] of Object.entries(FINGER_JOINTS)) {
    if (name === "Thumb") continue; // 上面已经单独算过
    const a = landmarks[mcp];
    const b = landmarks[pip];
    const c = landmarks[dip];
    const d = landmarks[tip];

    // 近端关节：手腕→根 与 根→近端 的夹角（拇指用根→近端→远端）
    const v1 = sub(b, a);
    const v2 = sub(c, b);
    const v3 = sub(d, c);

    const proximal = angleBetween(v1, v2);
    const distal = angleBetween(v2, v3);

    out[name] = [proximal, distal, distal * 0.6];
  }

  return out;
}

/** 把弯曲角限制在合理范围，避免抖动被放大 */
export const clampCurl = (v: number) => Math.min(2.2, Math.max(0, v));
