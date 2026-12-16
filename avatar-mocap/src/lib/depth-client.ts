/**
 * 深度数据客户端：定期拿一帧 320×240 的深度缩略图，
 * 之后在任意 (u,v) 上取真实距离（毫米）。
 *
 * 支持两路深度源，网页上可切换：
 *   astra     —— 奥比中光 Astra Pro（depth-tool\depth_probe.exe）
 *   realsense —— Intel RealSense D435i（depth-tool\rs_depth.py，深度已对齐到彩色）
 */

const W = 320;
const H = 240;
// RealSense 的深度已经对齐到彩色相机，方向和彩色一致，不需要镜像
const FLIP_BY_SOURCE: Record<DepthSource, boolean> = {
  astra: true,
  // 实测（D435i）：深度图和 RGB 左右一致，不需要翻
  realsense: false,
};

export type DepthSource = "astra" | "realsense";

let mm: Int16Array | null = null;
let lastAt = 0;
let started = false;
let source: DepthSource = "realsense";

export function setAlignedDepth(data:Int16Array|null, at:number){
  mm=data;
  lastAt=at;
  source="realsense";
}

export function getDepthSource(): DepthSource {
  return source;
}

export async function setDepthSource(next: DepthSource): Promise<void> {
  if (next === source) return;
  source = next;
  mm = null;
  lastAt = 0;
  try {
    await fetch("/api/depth/source", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: next }),
    });
  } catch {
    /* 服务没开就等下一次轮询 */
  }
}

/** 网页上手动改的方向（null = 用该深度源的默认值） */
let flipOverride: boolean | null = null;

export function setFlipOverride(value: boolean | null): void {
  flipOverride = value;
}

export function getFlipOverride(): boolean | null {
  return flipOverride;
}

/** 当前深度源是否需要左右翻转（采样和叠加都用它，保证一致） */
export function shouldFlipDepth(): boolean {
  const forced =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("depthflip")
      : null;
  if (forced !== null) return forced === "1";
  if (flipOverride !== null) return flipOverride;
  return FLIP_BY_SOURCE[source];
}

export function getDepthFrame(): { mm: Int16Array; w: number; h: number; at: number } | null {
  if (!mm) return null;
  return { mm, w: W, h: H, at: lastAt };
}

export function isDepthActive(): boolean {
  return mm !== null && Date.now() - lastAt < 1500;
}

/** 取某个归一化坐标的深度（毫米） */
export function sampleDepth(uIn: number, v: number, mode: "median" | "near" = "median"): number | null {
  if (!mm) return null;
  let u = uIn;

  // 深度图和彩色画面左右相反（两个相机都是），默认翻；?depthflip=0/1 可覆盖
  if (shouldFlipDepth()) u = 1 - u;

  const cx = Math.min(W - 1, Math.max(0, Math.round(u * (W - 1))));
  const cy = Math.min(H - 1, Math.max(0, Math.round(v * (H - 1))));

  const vals: number[] = [];
  const R = mode === "near" ? 3 : 1;
  for (let dy = -R; dy <= R; dy += 1) {
    for (let dx = -R; dx <= R; dx += 1) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const d = mm[y * W + x];
      if (d > 0) vals.push(d);
    }
  }
  if (!vals.length) return null;
  vals.sort((a, b) => a - b);

  // 窗口里混进背景（差 > 0.5 米）就剔除，只平均“同一层”的点
  const CLUSTER_MM = 500;
  const base = mode === "near" ? vals[0] : vals[Math.floor(vals.length / 2)];
  const cluster = vals.filter((v) => Math.abs(v - base) <= CLUSTER_MM);
  const usable = cluster.length ? cluster : vals;
  const sum = usable.reduce((a, b) => a + b, 0);
  return Math.round(sum / usable.length);
}

/** 在多个点上各取一次，取中值：单点失手也不会跳 */
export function sampleDepthOfPoints(points: Array<{ x: number; y: number }>): number | null {
  const vals: number[] = [];
  for (const p of points) {
    const d = sampleDepth(p.x, p.y, "near");
    if (d && d > 0) vals.push(d);
  }
  if (vals.length < 2) return vals[0] ?? null;
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)];
}

/** 时间中值：最近 N 次的中位数，滤掉偶发跳变 */
export function temporalMedian(values: number[], next: number | null, size = 7): number | null {
  if (next && next > 0) values.push(next);
  while (values.length > size) values.shift();
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export function startDepthPolling(): void {
  if (started) return;
  started = true;

  // 启动时同步服务端当前是哪一路
  void fetch("/api/depth/source", { cache: "no-store" })
    .then((r) => r.json())
    .then((d) => {
      if (d && (d.source === "astra" || d.source === "realsense")) source = d.source;
    })
    .catch(() => {});

  const tick = async () => {
    try {
      const res = await fetch("/api/depth/raw", { cache: "no-store" });
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      if (buf.byteLength !== W * H * 2) return;
      mm = new Int16Array(buf);
      lastAt = Date.now();
    } catch {
      /* 深度服务没开就安静等待 */
    }
  };

  void tick();
  window.setInterval(() => void tick(), 150);
}




