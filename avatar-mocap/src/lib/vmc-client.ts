/**
 * 从本地桥接服务拿 Warudo 发来的 VMC 骨骼（浏览器只做显示，不碰摄像头）。
 *
 * 坐标系换算：“Unity 左手系 → three.js 右手系”有四种常见写法，
 * 而且不同模型/不同导出方式要的还不一样。所以做成可切换的，
 * 用页面左下角的按钮点几下就能对上，选择会被记住。
 */

export type VmcQuat = [number, number, number, number];

/** 八种符号组合：x/y/z 各自取正或取负（w 恒正），覆盖所有常见坐标系写法 */
const SIGNS: Array<[number, number, number]> = [
  [1, 1, 1],   // A 原样
  [1, 1, -1],  // B 翻 z（前后镜像）
  [1, -1, 1],  // C 翻 y
  [1, -1, -1], // D
  [-1, 1, 1],  // E
  [-1, 1, -1], // F
  [-1, -1, 1], // G
  [-1, -1, -1],// H 共轭
];

const LABELS = ["A", "B", "C", "D", "E", "F", "G", "H"];

function loadIndex(): number {
  try {
    const raw = localStorage.getItem("vmcVariantIndex");
    // 注意：getItem 没存过时返回 null，Number(null) === 0，会误判成 A 档
    if (raw !== null) {
      const v = Number(raw);
      if (Number.isInteger(v) && v >= 0 && v < SIGNS.length) return v;
    }
  } catch {
    /* 隐私模式 */
  }
  return 2; // 默认 C (x, -y, z)：实测这台模型最接近
}

let variantIndex = loadIndex();
let swapped = false;
/** 是否丢掉手臂自转（默认丢掉，避免“拧大臂→手腕画圈”） */
let ignoreTwist = true; // 默认去掉手臂自转：这个模型的骨骼轴和 Warudo 不一致，硬转会甩手臂
try {
  swapped = localStorage.getItem("vmcSwapLR") === "1";
  const t = localStorage.getItem("vmcIgnoreTwistV2");
  if (t !== null) ignoreTwist = t === "1";
} catch {
  /* 忽略 */
}

export function isIgnoringTwist(): boolean {
  return ignoreTwist;
}

export function toggleIgnoreTwist(): void {
  ignoreTwist = !ignoreTwist;
  try {
    localStorage.setItem("vmcIgnoreTwistV2", ignoreTwist ? "1" : "0");
  } catch {
    /* 忽略 */
  }
  notify();
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

export function subscribeVmcSettings(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getVariantLabel(): string {
  const [x, y, z] = SIGNS[variantIndex];
  const sign = (s: number) => (s > 0 ? "" : "-");
  return `${LABELS[variantIndex]}  (${sign(x)}x, ${sign(y)}y, ${sign(z)}z)`;
}

/** 上次成功发过的组合，避免每次刷新页面都去写一次文件 */
let lastPushed = "";

/** 把当前选定的符号告诉服务端，让“语义”和“渲染”用的是同一套换算 */
export function pushVariantToServer(): void {
  const [x, y, z] = SIGNS[variantIndex];
  const key = `${x},${y},${z}`;
  if (key === lastPushed) return;
  lastPushed = key;
  void fetch("/api/vmc/variant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signs: [x, y, z] }),
  }).catch(() => {});
}

export function cycleVariant(): void {
  variantIndex = (variantIndex + 1) % SIGNS.length;
  pushVariantToServer();
  try {
    localStorage.setItem("vmcVariantIndex", String(variantIndex));
  } catch {
    /* 忽略 */
  }
  notify();
}

export function isSwapped(): boolean {
  return swapped;
}

export function toggleSwap(): void {
  swapped = !swapped;
  try {
    localStorage.setItem("vmcSwapLR", swapped ? "1" : "0");
  } catch {
    /* 忽略 */
  }
  notify();
}

export function convertQuat(q: number[]): VmcQuat {
  const [x, y, z, w] = q as VmcQuat;
  const [sx, sy, sz] = SIGNS[variantIndex];
  return [x * sx, y * sy, z * sz, w];
}
interface VmcSnapshot {
  bones: Record<string, number[]>;
  blends: Record<string, number>;
  lastAt: number;
}

const snapshot: VmcSnapshot = { bones: {}, blends: {}, lastAt: 0 };

/** Warudo 发来的表情系数（VRM 名字：happy / Blink_L / A / I / U / O …） */
export function getVmcBlends(): Record<string, number> {
  return snapshot.blends;
}

export function isVmcActive(): boolean {
  return snapshot.lastAt > 0 && Date.now() - snapshot.lastAt < 2000;
}

export function getVmcRawBones(): Record<string, number[]> {
  return snapshot.bones;
}

let started = false;

export function startVmcPolling(): void {
  if (started) return;
  started = true;

  let inFlight = false;
  let failures = 0;

  const tick = async () => {
    if (inFlight) return; // 上一次还没回来就别再发，避免把服务压死
    inFlight = true;
    try {
      const res = await fetch("/api/vmc/state", {
        cache: "no-store",
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) throw new Error(String(res.status));
      failures = 0;
      const data = await res.json();
      if (!data?.ok || !data.bones) return;
      for (const [name, value] of Object.entries(data.bones as Record<string, { rot: number[] }>)) {
        snapshot.bones[name] = value.rot;
      }
      if (data.blends) snapshot.blends = data.blends as Record<string, number>;
      if (data.ageMs !== null && data.ageMs < 1500) snapshot.lastAt = Date.now();
    } catch {
      failures += 1; // 服务没开或超时：放慢重试，别把页面拖死
    } finally {
      inFlight = false;
    }
  };

  pushVariantToServer();
  void tick();
  window.setInterval(() => {
    if (failures > 3) return; // 连续失败就不再狂敲，等刷新
    void tick();
  }, 100);
}










