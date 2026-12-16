/**
 * 5 秒滑动窗口：每 250ms 存一帧“精简快照”，
 * 每满 20 帧（约 5 秒）交给 AI 做一次总结。
 *
 * 为什么存快照而不是句子：
 *   数值不会在翻译过程中丢失，AI 可以自己判断趋势（抬手/放下/来回摆）；
 *   规则只负责把原始数据算成可比对的事实（角度、手势、标签）。
 */

export interface FrameSnapshot {
  /** 相对窗口开始的时间（秒） */
  t: number;
  leftRaise: number;
  leftElbow: number;
  leftGesture: string;
  rightRaise: number;
  rightElbow: number;
  rightGesture: string;
  /** 手比胸口往前伸了多少（米） */
  forward: number;
  /** 笑的程度 0~1 */
  smile: number;
  mouthOpen: number;
  wave: boolean;
  /** standing / crouching */
  posture: string;
  visible: boolean;
}

const WINDOW_FRAMES = 20;
const buffer: FrameSnapshot[] = [];
let startedAt = 0;

export function pushSnapshot(s: Omit<FrameSnapshot, "t">): void {
  const now = Date.now();
  if (!startedAt) startedAt = now;
  buffer.push({ ...s, t: Math.round(((now - startedAt) / 1000) * 10) / 10 });
  while (buffer.length > WINDOW_FRAMES) buffer.shift();
  if (buffer.length >= WINDOW_FRAMES) startedAt = 0;
}

export function isWindowReady(): boolean {
  return buffer.length >= WINDOW_FRAMES;
}

/** 取出一整个窗口并清空（保证不重复总结同一段） */
export function takeWindow(): FrameSnapshot[] {
  const out = buffer.splice(0, buffer.length);
  startedAt = 0;
  return out;
}

export function clearWindow(): void {
  buffer.length = 0;
  startedAt = 0;
}
