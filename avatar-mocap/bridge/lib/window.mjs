/**
 * 5 秒窗口的总结：规则算事实，AI 讲句子。
 *
 * 输入是 20 帧结构化快照（每帧约 12 个数字/标签），不是句子。
 * 这样 AI 能看到“变化”（抬手→放下、来回摆），而不是 20 句互相矛盾的描述。
 */

const GESTURE_ZH = {
  open: "张开手掌",
  fist: "握拳",
  peace: "比耶",
  point: "伸手指",
  thumbup: "竖大拇指",
  partial: "手指半弯",
  cross: "比叉",
  unknown: "手部不清楚",
};

const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

export function summarizeWindow(frames = []) {
  const list = frames.filter((f) => f && typeof f === "object");
  if (!list.length) {
    return { ok: false, reason: "窗口里没有数据", stats: null };
  }

  const maxL = Math.max(...list.map((f) => n(f.leftRaise)));
  const maxR = Math.max(...list.map((f) => n(f.rightRaise)));
  const firstL = n(list[0].leftRaise);
  const lastL = n(list[list.length - 1].leftRaise);
  const firstR = n(list[0].rightRaise);
  const lastR = n(list[list.length - 1].rightRaise);

  const gestures = new Set();
  for (const f of list) {
    if (f.leftGesture && f.leftGesture !== "unknown") gestures.add(f.leftGesture);
    if (f.rightGesture && f.rightGesture !== "unknown") gestures.add(f.rightGesture);
  }

  const maxForward = Math.max(...list.map((f) => n(f.forward)));
  const maxSmile = Math.max(...list.map((f) => n(f.smile)));
  const avgSmile = list.reduce((a, f) => a + n(f.smile), 0) / list.length;
  const maxMouth = Math.max(...list.map((f) => n(f.mouthOpen)));
  const waveFrames = list.filter((f) => f.wave).length;

  const raisedALot = (side, first, last, max) => {
    if (max < 35) return "没怎么动";
    if (Math.abs(max - last) < 25 && max - first > 40) return "抬起后一直举着";
    if (max - first > 40 && last < first + 25) return "抬起又放下";
    return "举着";
  };

  const stats = {
    left: {
      max: Math.round(maxL),
      start: Math.round(firstL),
      end: Math.round(lastL),
      summary: raisedALot("left", firstL, lastL, maxL),
    },
    right: {
      max: Math.round(maxR),
      start: Math.round(firstR),
      end: Math.round(lastR),
      summary: raisedALot("right", firstR, lastR, maxR),
    },
    gestures: [...gestures].map((g) => GESTURE_ZH[g] || g),
    maxForwardCm: Math.round(maxForward * 100),
    maxSmile: Number(maxSmile.toFixed(2)),
    avgSmile: Number(avgSmile.toFixed(2)),
    maxMouth: Number(maxMouth.toFixed(2)),
    waveFrames,
  };

  // 规则版兜底句子
  const parts = [];
  if (waveFrames >= 2) parts.push("你在挥手");
  if (targetsForward(stats)) parts.push(`手往前伸了约 ${stats.maxForwardCm} 厘米`);
  if (stats.left.summary !== "没怎么动") parts.push(`左手${stats.left.summary}`);
  if (stats.right.summary !== "没怎么动") parts.push(`右手${stats.right.summary}`);
  if (stats.gestures.length) parts.push(`手部动作：${stats.gestures.join("、")}`);
  if (stats.maxSmile > 0.85) parts.push("笑得很明显");
  else if (stats.avgSmile > 0.7) parts.push("面带笑意");
  if (stats.maxMouth > 0.25) parts.push("嘴张得比较大");

  const text = parts.length ? `这几秒：${parts.join("，")}。` : "这几秒你基本站着没怎么动。";
  return { ok: true, stats, text };
}

function targetsForward(stats) {
  return stats.maxForwardCm >= 15;
}

export function buildWindowMessages(frames, stats, rulesText) {
  const compact = frames.map((f) => [
    Math.round(n(f.leftRaise)),
    Math.round(n(f.leftElbow)),
    f.leftGesture || "unknown",
    Math.round(n(f.rightRaise)),
    Math.round(n(f.rightElbow)),
    f.rightGesture || "unknown",
    Math.round(n(f.forward) * 100),
    Number(n(f.smile).toFixed(2)),
    Number(n(f.mouthOpen).toFixed(2)),
    f.wave ? 1 : 0,
  ]);

  const system = [
    "你是一个动作总结器。",
    "用户会给你连续 5 秒的人体数据，共 20 帧（每 250 毫秒一帧）。",
    "每帧格式：[左臂抬起°, 左手肘弯曲°, 左手势, 右臂抬起°, 右手肘弯曲°, 右手势, 手往前伸(cm), 笑的程度0-1, 嘴张开度0-1, 是否在挥手0/1]",
    "角度含义：0°=手臂自然下垂，90°=平举，180°=举过头顶；手肘 0°=伸直。",
    "手势取值：open(张开)、fist(握拳)、peace(比耶)、point(伸手指)、thumbup(竖大拇指)、cross(比叉)、unknown(看不清)。",
    "任务：用一句话总结这 5 秒里这个人在做什么、情绪如何。",
    "要求：只输出这一句中文，不超过 40 字，用「你」称呼，不要列点，不要编造数据里没有的东西。",
    "重点是“变化和动作过程”，比如“先抬手再放下”“一边挥手一边笑”，不要逐帧罗列。",
  ].join("\n");

  const user = [
    "20 帧数据（从上到下按时间顺序）：",
    JSON.stringify(compact),
    "",
    "规则统计（可作为参考，不要照抄）：",
    rulesText,
  ].join("\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}
