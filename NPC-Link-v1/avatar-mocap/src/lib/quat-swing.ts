/**
 * 四元数小工具：把一次旋转拆成「摆动(swing)」+「自转(twist)」。
 *
 * 用途：Warudo 发来的大臂旋转里，如果带着“绕骨头自己长度方向”的自转，
 * 不同模型对这个自转的解释不一致，就会出现“拧大臂 → 手腕绕手肘画大圈”。
 * 我们只要摆动（手臂指哪儿），自转可以先丢掉，看行为再决定要不要加回来。
 */

export type Quat = [number, number, number, number];

/** 去掉绕 axis 的自转，只留摆动 */
type Axis = [number, number, number];

export function swingOnly(q: Quat, axis: Axis = [1, 0, 0]): Quat {
  const [x, y, z, w] = q;
  const [ax, ay, az] = axis;

  // 把 q 的向量部分投影到 axis 上，得到自转分量
  const d = x * ax + y * ay + z * az;
  let tx = d * ax;
  let ty = d * ay;
  let tz = d * az;
  let tw = w;

  const len = Math.hypot(tx, ty, tz, tw);
  if (len < 1e-6) return q; // 退化情况：不动
  tx /= len;
  ty /= len;
  tz /= len;
  tw /= len;

  // swing = q * twist^-1
  const ix = -tx;
  const iy = -ty;
  const iz = -tz;
  const iw = tw;

  const sx = w * ix + x * iw + y * iz - z * iy;
  const sy = w * iy - x * iz + y * iw + z * ix;
  const sz = w * iz + x * iy - y * ix + z * iw;
  const sw = w * iw - x * ix - y * iy - z * iz;

  const n = Math.hypot(sx, sy, sz, sw) || 1;
  return [sx / n, sy / n, sz / n, sw / n];
}

/** 把旋转角限制在 ±maxRad 内，避免某个轴猜错时整条手臂乱甩 */
export function clampAngle(q: Quat, maxRad: number): Quat {
  const [x, y, z, w] = q;
  const wc = Math.min(1, Math.max(-1, w));
  const angle = 2 * Math.acos(Math.abs(wc));
  if (angle <= maxRad) return q;
  const vLen = Math.hypot(x, y, z) || 1;
  const half = maxRad / 2;
  const s = Math.sin(half);
  const sign = wc < 0 ? -1 : 1;
  return [(x / vLen) * s, (y / vLen) * s, (z / vLen) * s, sign * Math.cos(half)];
}

/** 只保留绕 axis 的自转（用来做“拧手掌”，不改变手腕朝向） */
export function twistOnly(q: Quat, axis: Axis = [1, 0, 0]): Quat {
  const [x, y, z, w] = q;
  const [ax, ay, az] = axis;
  const d = x * ax + y * ay + z * az;
  const tx = d * ax;
  const ty = d * ay;
  const tz = d * az;
  const len = Math.hypot(tx, ty, tz, w);
  if (len < 1e-6) return [0, 0, 0, 1];
  return [tx / len, ty / len, tz / len, w / len];
}



