/** 给界面看的小状态（量到几根骨骼），排错用 */
export const debugStats = {
  arms: 0,
  fingers: 0,
};

/** 运行时微调：腕部旋转和手指驱动 */
export const fingerTuning = {
  rollEnabled: true,
  /** 拇指驱动开关：默认开 */
  thumbEnabled: true,
  /** 手动翻转某只手的弯曲方向（自动判定不准时用） */
  handFlip: { left: 0, right: 0 },
};


