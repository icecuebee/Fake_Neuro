/**
 * 这一帧「动作数据」的统一定义。
 * 网页里算好，每秒发给 bridge/server.mjs，由它翻译成中文。
 */

/** 手部手势（由 MediaPipe 的 21 个手部关键点判断出来） */
export type Gesture =
  | "open"
  | "fist"
  | "point"
  | "peace"
  | "thumb_up"
  | "partial"
  | "cross"
  | "unknown";

export type FrameSource = "webcam" | "sim" | "idle";

/** 已经“翻译成人话”的几何量，单位：度 / 0~1 */
export interface MotionMetrics {
  /** 大臂相对“垂直向下”抬起了多少度：0=自然下垂，90=平举，180=举过头顶 */
  leftArmRaise: number;
  rightArmRaise: number;
  /** 手肘弯曲角度：0=伸直，越大越弯 */
  leftElbowBend: number;
  rightElbowBend: number;
  /** 头部朝向（度） */
  headYaw: number;
  headPitch: number;
  headRoll: number;
  /** 表情（0~1） */
  mouthOpen: number;
  smile: number;
  blinkLeft: number;
  blinkRight: number;
  browUp: number;
  leftGesture: Gesture;
  rightGesture: Gesture;
}

export interface MotionFrame {
  v: 1;
  /** 毫秒时间戳 */
  t: number;
  source: FrameSource;
  /** 摄像头有没有识别到人 */
  tracking: boolean;
  /** 选中的骨骼：名字 → [x, y, z] 欧拉角（度） */
  bones: Record<string, [number, number, number]>;
  /** 胯骨的世界高度（米），用来判断蹲下/坐下 */
  hipsY: number;
  metrics: MotionMetrics;
}

