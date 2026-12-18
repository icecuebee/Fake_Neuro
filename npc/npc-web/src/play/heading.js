/**
 * 朝向：整个项目里「人朝哪」的**唯一定义**。
 *
 * 为什么单独一个文件：
 *   body.js 要拿它算 W/S 往哪走，playerAvatar.js 要拿它转人形，
 *   脚本要拿它写断言。三处各写一遍 atan2 / sin / cos，符号一旦不一致，
 *   画面里只是「人稍微朝错了一点」，肉眼发现不了，但 W 会往反方向走。
 *
 * 约定（和 avatar/frame.js、compile 里的骨骼旋转一致）：
 *   模型经 alignToForward 之后朝 **+Z**；绕 Y 转 yaw 得到
 *       forward = ( sin yaw, 0, cos yaw )
 *       right   = forward × up = ( −cos yaw, 0, sin yaw )
 *   所以 yaw = atan2(dx, dz)，+yaw 是**左转**（面朝方向转向 +X，
 *   而 +X 是角色自己的左边 —— check-plan.js 里有交叉断言钉住）。
 *
 * 门控**不读朝向**：她看不看得见你只取决于位置、距离、遮挡。
 * 这条契约在 body.entity() 里保持不变 —— 转身只是玩家的移动语义，
 * 不该偷偷改变「她有没有看见你」。
 */

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;

/** 把任意累计角折到 (−π, π]。A/D 按住十分钟也不会让 yaw 涨到 1e6 */
export function wrapYaw(rad) {
  if (!Number.isFinite(rad)) return 0;
  const twoPi = Math.PI * 2;
  let t = (rad + Math.PI) % twoPi;
  if (t < 0) t += twoPi;
  return t - Math.PI;
}

/** 角色正前方的单位向量（xz 平面） */
export function forwardOf(yaw) {
  const a = Number.isFinite(yaw) ? yaw : 0;
  return { x: Math.sin(a), z: Math.cos(a) };
}

/** 角色右手边的单位向量（xz 平面）。yaw=0 朝 +Z 时是 −X */
export function rightOf(yaw) {
  const a = Number.isFinite(yaw) ? yaw : 0;
  return { x: -Math.cos(a), z: Math.sin(a) };
}

/**
 * 把「前后 f / 左右 s」两个输入合成为单位方向。
 *
 * f = W − S，s = E − Q（都是**角色相对**：E 是角色右手边）。
 * 斜向同时按两个键要归一化，否则 W+E 会比单按 W 快 √2 倍。
 * 没输入时返回零向量，调用方据此把期望速度归零。
 *
 * @param {number} yaw 弧度
 * @param {number} f -1..1
 * @param {number} s -1..1
 */
export function wishDirOf(yaw, f, s) {
  const fw = forwardOf(yaw);
  const rt = rightOf(yaw);
  const x = fw.x * f + rt.x * s;
  const z = fw.z * f + rt.z * s;
  const len = Math.hypot(x, z);
  if (len < 1e-9) return { x: 0, z: 0 };
  return { x: x / len, z: z / len };
}

/**
 * 从 `from` 指向 `to` 的偏航角（弧度），可选夹到 ±maxDeg。
 *
 * 现在**运行时不夹取**：A/D 允许转到任意角度（包括背对相机），
 * 这是「正常 3D 游戏」的操作自由。夹取只用于取景建议值 / 出生朝向
 * （body 传 180，等价于不夹）。保留参数是为了那批几何断言仍然有效。
 *
 * @param {{x:number, z:number}} from
 * @param {{x:number, z:number}} [to] 默认原点（她站的地方）
 * @param {number} [maxDeg]
 */
export function faceYawTo(from, to = { x: 0, z: 0 }, maxDeg = 75) {
  const fx = Number(from?.x);
  const fz = Number(from?.z);
  const tx = Number(to?.x);
  const tz = Number(to?.z);
  if (![fx, fz, tx, tz].every(Number.isFinite)) return 0;

  const dx = tx - fx;
  const dz = tz - fz;
  if (dx * dx + dz * dz < 1e-8) return 0;

  const yaw = Math.atan2(dx, dz);
  const lim = Math.max(0, Math.min(180, maxDeg)) * D2R;
  return Math.max(-lim, Math.min(lim, yaw));
}
