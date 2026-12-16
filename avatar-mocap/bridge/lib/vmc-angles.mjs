/**
 * 从 VMC 骨骼（每根骨头一个四元数）算出手臂姿态。
 *
 * 原理：VMC 给的是「相对初始 T-pose 的局部旋转」，
 * 把父级旋转一路乘下来就得到世界旋转，再拿它去转一个参考方向：
 *   - 左臂在 T-pose 朝 +X，右臂朝 -X
 *   - 大臂方向 vs 「垂直向下」的夹角 = 抬手角度（0=垂着，90=平举，180=举过头顶）
 *   - 大臂方向 vs 小臂方向的夹角 = 手肘弯曲
 */

const DEG = 180 / Math.PI;

/** 父级关系（VMC/VRM 的标准人形骨架） */
const PARENT = {
  Hips: null,
  Spine: "Hips",
  Chest: "Spine",
  UpperChest: "Chest",
  Neck: "UpperChest",
  Head: "Neck",
  Jaw: "Head",
  LeftShoulder: "UpperChest",
  LeftUpperArm: "LeftShoulder",
  LeftLowerArm: "LeftUpperArm",
  LeftHand: "LeftLowerArm",
  RightShoulder: "UpperChest",
  RightUpperArm: "RightShoulder",
  RightLowerArm: "RightUpperArm",
  RightHand: "RightLowerArm",
  LeftUpperLeg: "Hips",
  LeftLowerLeg: "LeftUpperLeg",
  LeftFoot: "LeftLowerLeg",
  RightUpperLeg: "Hips",
  RightLowerLeg: "RightUpperLeg",
  RightFoot: "RightLowerLeg",
};

const FINGER_PARENTS = {};
for (const side of ["Left", "Right"]) {
  for (const finger of ["Index", "Middle", "Ring", "Little", "Thumb"]) {
    FINGER_PARENTS[`${side}${finger}Proximal`] = `${side}Hand`;
    FINGER_PARENTS[`${side}${finger}Intermediate`] = `${side}${finger}Proximal`;
    FINGER_PARENTS[`${side}${finger}Distal`] = `${side}${finger}Intermediate`;
  }
}

const parentOf = (name) => (name in PARENT ? PARENT[name] : FINGER_PARENTS[name] ?? null);

// 四元数乘法（先 a 后 b：世界 = 父 * 子）
function qMul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** 用四元数转一个向量 */
function qRotate(q, v) {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

const norm = (v) => {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const angleDeg = (a, b) => Math.acos(Math.min(1, Math.max(-1, dot(norm(a), norm(b))))) * DEG;
const DOWN = [0, -1, 0];

/**
 * @param {Map<string,{pos:number[],rot:number[]}>} bones VMC 骨骼
 * @returns {{present:boolean, left?:object, right?:object, root?:object}}
 */
export function computeArmPose(bones, signs = [1, 1, 1], refs = {}) {
  if (!bones || bones.size === 0) return { present: false };

  // 和网页渲染用同一套符号换算，保证“说的话”和“看到的”一致
  const fix = (q) => [q[0] * signs[0], q[1] * signs[1], q[2] * signs[2], q[3]];

  const world = new Map();
  const getWorld = (name) => {
    if (world.has(name)) return world.get(name);
    const own = bones.get(name);
    if (!own) return null;
    const parent = parentOf(name);
    const parentWorld = parent ? getWorld(parent) : null;
    const local = fix(own.rot);
    const q = parentWorld ? qMul(parentWorld, local) : local;
    world.set(name, q);
    return q;
  };

  const arm = (side) => {
    const sign = side === "Left" ? 1 : -1;
    const rest = [sign, 0, 0];
    const upperQ = getWorld(`${side}UpperArm`);
    const lowerQ = getWorld(`${side}LowerArm`);
    if (!upperQ) return null;

    const upperDir = norm(qRotate(upperQ, rest));
    const lowerDir = lowerQ ? norm(qRotate(lowerQ, rest)) : upperDir;

    // 基准：有校准时用“你自然下垂时的方向”，没有就退回世界向下
    const ref = refs[side === "Left" ? "left" : "right"] ?? DOWN;

    return {
      raise: Math.round(angleDeg(upperDir, ref)),
      elbow: Math.round(angleDeg(upperDir, lowerDir)),
      // 方向里 y = 上下，z = 前后（正负取决于模型朝向）
      dir: upperDir.map((n) => Math.round(n * 100) / 100),
      hand: (() => {
        const handQ = getWorld(`${side}Hand`);
        return handQ ? norm(qRotate(handQ, rest)).map((n) => Math.round(n * 100) / 100) : null;
      })(),
    };
  };

  return {
    present: true,
    left: arm("Left"),
    right: arm("Right"),
    leftHand: handShape("Left"),
    rightHand: handShape("Right"),
    head: (() => {
      const q = getWorld("Head");
      if (!q) return null;
      const fwd = norm(qRotate(q, [0, 0, 1]));
      return {
        yaw: Math.round(Math.atan2(fwd[0], fwd[2]) * DEG),
        pitch: Math.round(Math.asin(Math.max(-1, Math.min(1, fwd[1]))) * DEG),
      };
    })(),
  };

  /** 手指弯曲程度 → 手势（用的是 Warudo 发来的手指骨骼，不是 MediaPipe 的猜法） */
  function handShape(side) {
    const sign = side === "Left" ? 1 : -1;
    const rest = [sign, 0, 0];
    const curls = {};
    for (const finger of ["Index", "Middle", "Ring", "Little"]) {
      const p = getWorld(`${side}${finger}Proximal`);
      const d = getWorld(`${side}${finger}Distal`);
      if (!p || !d) return null;
      const dirP = norm(qRotate(p, rest));
      const dirD = norm(qRotate(d, rest));
      curls[finger] = Math.round(angleDeg(dirP, dirD));
    }

    const avg = (curls.Index + curls.Middle + curls.Ring + curls.Little) / 4;
    const extended = (f) => curls[f] < 35;
    const folded = (f) => curls[f] > 70;

    let gesture = "partial";
    if (avg < 25) gesture = "open";
    else if (avg > 105) gesture = "fist";
    else if (extended("Index") && folded("Middle") && folded("Ring") && folded("Little")) gesture = "point";
    else if (extended("Index") && extended("Middle") && folded("Ring") && folded("Little"))
      gesture = "peace";

    return { curls, avg: Math.round(avg), gesture };
  }
}


