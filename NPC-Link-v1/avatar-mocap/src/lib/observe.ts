import { resemblesSpeech, handRow, predict, poses, type Row } from "./personal.ts";
type P = { x: number; y: number; visibility?: number };
type Marks = P[] | undefined;
type Input = {
  faceLandmarks?: P[];
  poseLandmarks?: P[];
  leftHandLandmarks?: P[];
  rightHandLandmarks?: P[];
};
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

// Track alternating excursions, ignoring jitter and one-way movement.
class Track {
  points: [number, number][] = [];
  update(t: number, value: number | undefined, step: number, minMoves = 3) {
    if (value === undefined || t - (this.points.at(-1)?.[0] ?? t) > 400) this.points = [];
    if (value === undefined) return false;
    this.points.push([t, value]);
    this.points = this.points.filter(([at]) => t - at < 1450);
    let extreme = this.points[0][1],
      direction = 0,
      moves = 0;
    for (const [, x] of this.points) {
      const delta = x - extreme;
      if (direction * delta > 0) extreme = x;
      else if (Math.abs(delta) >= step) {
        direction = Math.sign(delta);
        extreme = x;
        moves++;
      }
    }
    return moves >= minMoves && t - this.points[0][0] >= 240;
  }
}

export function heart(a: Marks, b: Marks) {
  if (!a?.[20] || !b?.[20]) return false;
  const size = (dist(a[0], a[9]) + dist(b[0], b[9])) / 2;
  return (
    size > 0.025 &&
    dist(a[8], b[8]) < size * 0.55 &&
    dist(a[4], b[4]) < size * 0.55 &&
    dist(a[0], b[0]) > size &&
    [a, b].every(
      (h) =>
        h[4].y - h[8].y > size * 0.42 && Math.abs(h[6].x - h[8].x) > size * 0.18 && h[6].y < h[4].y,
    )
  );
}

// Require a genuine intersection, excluding parallel overlaps and endpoint touches.
export function cross(a: P, b: P, c: P, d: P) {
  const det = (u: P, v: P, w: P) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
  const x = det(a, b, c),
    y = det(a, b, d),
    z = det(c, d, a),
    w = det(c, d, b);
  return x * y < 0 && z * w < 0 && Math.abs(x - y) > 0.54 * dist(a, b) * dist(c, d);
}

export function sign(h: P[]) {
  if (!h[20]) return "";
  const palm = Math.max(dist(h[0], h[9]), dist(h[5], h[17]) * 0.82);
  if (palm < 0.018) return "";
  const gap = (i: number, j: number) => dist(h[i], h[j]) / palm;
  const extended = (i: number) =>
    gap(i, 0) > gap(i - 2, 0) + 0.13 &&
    gap(i, i - 3) > 0.8 * (gap(i, i - 1) + gap(i - 1, i - 2) + gap(i - 2, i - 3));
  const code = [8, 12, 16, 20].map((i) => Number(extended(i))).join("");
  // Thumb moving away from the centre of the palm also works with a foreshortened thumb.
  const thumb =
    (gap(4, 5) > 0.52 && gap(4, 17) > 0.95) ||
    (gap(4, 9) > 0.67 && gap(4, 17) > 1 && gap(4, 9) > gap(3, 9) + 0.06);
  const curled = (tip: number) =>
    gap(tip, 0) < gap(tip - 2, 0) + 0.09 ||
    gap(tip, tip - 3) < 0.65 * (gap(tip, tip - 1) + gap(tip - 1, tip - 2) + gap(tip - 2, tip - 3));
  const pinky =
    extended(20) || (gap(20, 0) > gap(18, 0) + 0.065 && gap(20, 17) > 0.34 && !curled(20));
  if (thumb && pinky && [8, 12, 16].every(curled) && gap(4, 20) > 1.03) return "比六";
  if (thumb && [8, 12, 16].every(extended) && pinky) return "张开手掌（五）";
  const dy = (h[5].y - h[4].y) / palm;
  if (code === "0111" && gap(4, 8) < 0.32) return "比OK";
  // Seven is a three-tip pinch: the index and middle fingers can look straight in projection.
  const pinch = Math.max(gap(4, 8), gap(4, 12), gap(8, 12));
  if (
    pinch < 0.46 &&
    (gap(8, 0) + gap(12, 0)) / 2 > gap(16, 0) + 0.115 &&
    curled(16) &&
    curled(20) &&
    (gap(4, 0) > 1.04 || (gap(4, 0) > 0.83 && gap(4, 16) > 0.45 && pinch < 0.32))
  )
    return "比七";
  // Thumb MCP, IP and tip are landmarks 2, 3 and 4. Require an upward, nearly straight thumb.
  const straightThumb = gap(2, 4) > 0.86 * (gap(2, 3) + gap(3, 4));
  const aboveKnuckles = (Math.min(h[6].y, h[10].y) - h[4].y) / palm;
  if (
    [8, 12, 16, 20].every(curled) &&
    straightThumb &&
    dy > 0.26 &&
    h[4].y < h[3].y &&
    aboveKnuckles > 0.12 &&
    gap(4, 8) > 0.32
  )
    return "竖起大拇指";
  const hook =
    gap(8, 5) < 0.8 * (gap(5, 6) + gap(6, 7) + gap(7, 8)) || gap(8, 0) < gap(6, 0) - 0.07;
  if (
    [12, 16, 20].every(curled) &&
    hook &&
    gap(6, 0) > 1.12 &&
    gap(6, 0) > gap(10, 0) + 0.105 &&
    gap(8, 4) > 0.23
  )
    return "勾起食指（九）";
  if (code === "0000" && thumb)
    return dy > 0.38 ? "竖起大拇指" : dy < -0.6 ? "拇指向下" : "伸出拇指";
  if (code === "0000") return "握拳（十）";
  if (code === "1000") return thumb && gap(4, 8) > 1 ? "比八" : "伸出食指（一）";
  if (code === "1100") return thumb ? "比三" : "比耶（二）";
  if (code === "1110" || code === "0111") return "比三";
  if (code === "1111") return thumb ? "张开手掌（五）" : "比四";
  if (code === "0001") return thumb ? "比六" : "伸出小指";
  if (code === "1001") return thumb ? "比我爱你手势" : "比摇滚手势";
  return "";
}

type Features = number[];
export class Expression {
  samples: Features[] = [];
  vector?: Row;
  base?: Features;
  read(f: P[], scores?: Record<string, number>) {
    this.vector = undefined;
    const labels: string[] = [];
    const eye = dist(f[33], f[263]);
    if (eye < 0.045) return labels;
    const dx = (f[263].x - f[33].x) / eye,
      dy = (f[263].y - f[33].y) / eye;
    // Project on the face's vertical axis so tilting the head doesn't lift a mouth corner.
    const height = (i: number) => (f[i].y * dx - f[i].x * dy) / eye;
    const center = (height(13) + height(14)) / 2;
    const gap = Math.abs(height(14) - height(13));
    const width = dist(f[61], f[291]) / eye;
    const eyeR = dist(f[159], f[145]) / Math.max(0.0001, dist(f[33], f[133]));
    const eyeL = dist(f[386], f[374]) / Math.max(0.0001, dist(f[362], f[263]));
    const wideScore = Math.min(scores?.eyeWideLeft ?? 0, scores?.eyeWideRight ?? 0);
    const features = [
      center - height(61),
      center - height(291),
      width,
      (height(159) + height(386) - height(105) - height(334)) / 2,
      gap,
      dist(f[93], f[323]) / eye,
      dist(f[205], f[425]) / eye,
      (height(98) + height(327)) / 2 - height(168),
      dist(f[98], f[327]) / eye,
      height(0) - height(168),
      scores?.cheekPuff ?? 0,
      Math.max(scores?.noseSneerLeft ?? 0, scores?.noseSneerRight ?? 0),
      eyeR,
      eyeL,
      wideScore,
    ];
    const frontal = Math.abs(f[1].x - (f[33].x + f[263].x) / 2) < 0.19 * eye;
    if (!this.base && (!frontal || gap >= 0.05)) this.samples = [];
    if (!this.base && frontal && gap < 0.05) {
      this.samples.push(features);
      if (this.samples.length >= 12)
        this.base = features.map(
          (_, i) => this.samples.map((row) => row[i]).sort((a, b) => a - b)[6],
        );
    }
    if (this.base && frontal) {
      const [l, r, wide, brow] = features.map((x, i) => x - this.base![i]);
      const high = Math.max(l, r),
        low = Math.min(l, r);
      if (high > 0.036 && high - low > 0.036 && low < 0.02 && wide > 0.006)
        labels.push("单侧嘴角上扬");
      else if (low > 0.014 && (l + r) / 2 > 0.023 && wide > 0.024)
        labels.push(wide > 0.082 || gap > 0.09 ? "咧嘴笑" : "微笑");
      else if (high < -0.028 && gap < 0.04) labels.push("嘴角下垂");
      else if (wide < -0.09 && gap < 0.07) labels.push("撅嘴");
      if (brow > 0.052) labels.push("挑眉");
    }
    if (scores && this.base && frontal) {
      const left = scores.mouthSmileLeft ?? 0,
        right = scores.mouthSmileRight ?? 0;
      const lo = Math.min(left, right),
        hi = Math.max(left, right);
      const smile = labels.findIndex((v) => /笑|单侧嘴角/.test(v));
      if (smile >= 0 && hi < 0.15) labels.splice(smile, 1);
      if (hi > 0.48 && (lo > 0.28 || hi - lo > 0.35)) {
        const prior = labels.findIndex((v) => /笑|嘴角|撅嘴/.test(v));
        if (prior >= 0) labels.splice(prior, 1);
        labels.push(hi - lo > 0.35 ? "单侧嘴角上扬" : lo > 0.68 || gap > 0.1 ? "咧嘴笑" : "微笑");
      }

      if (scores.mouthPressLeft > 0.52 && scores.mouthPressRight > 0.52 && gap < 0.025)
        labels.push("抿嘴");
      if (scores.browInnerUp > 0.58 && !labels.some((v) => v.includes("眉"))) labels.push("挑眉");
    }
    if (this.base && frontal) {
      const delta = features.map((x, i) => x - this.base![i]);
      const [outer, inner, noseHeight, nostrils, lipHeight, puff, sneer] = delta.slice(5);
      const shut = gap < 0.045 && !labels.some((v) => v.includes("笑"));
      const pressing = Math.max(scores?.mouthPressLeft ?? 0, scores?.mouthPressRight ?? 0);
      const lifted = Math.max(scores?.mouthUpperUpLeft ?? 0, scores?.mouthUpperUpRight ?? 0);
      const cheekExpansion = outer > 0.024 && inner > 0.014;
      if (
        shut &&
        (puff > 0.29 ||
          (puff > 0.085 && (pressing > 0.15 || inner > 0.009)) ||
          (cheekExpansion && (delta[2] < -0.018 || pressing > 0.16)))
      )
        labels.push("鼓腮");
      const noseFold = noseHeight < -0.012 && (nostrils > 0.009 || lipHeight < -0.021);
      if (
        sneer > 0.27 ||
        (sneer > 0.075 && (lifted > 0.15 || noseFold)) ||
        (noseFold && (lifted > 0.19 || delta[3] < -0.02) && gap < 0.09)
      )
        labels.push("皱鼻");
    }
    if (frontal) {
      const inner = dist(f[107], f[336]) / eye;
      const down = ((scores?.browDownLeft ?? 0) + (scores?.browDownRight ?? 0)) / 2;
      const pout = Math.max(scores?.mouthPucker ?? 0, scores?.mouthFunnel ?? 0);
      this.vector = [
        inner / 0.025,
        features[3] / 0.025,
        (height(133) + height(362) - height(107) - height(336)) / 2 / 0.025,
        down / 0.18,
        (scores?.browInnerUp ?? 0) / 0.18,
        width / 0.045,
        features[5] / 0.03,
        features[6] / 0.025,
        features[10] / 0.16,
        pout / 0.17,
        dist(f[0], f[17]) / eye / 0.03,
        gap / 0.04,
        features[7] / 0.015,
        features[8] / 0.014,
        features[9] / 0.021,
        features[11] / 0.14,
      ];
      const noseMatch = predict(this.vector, 2);
      if (noseMatch === 2 && !labels.includes("皱鼻")) labels.push("皱鼻");
      const noseIndex = labels.indexOf("皱鼻");
      if (noseIndex >= 0 && resemblesSpeech(this.vector)) labels.splice(noseIndex, 1);
      const brow = predict(this.vector, 1);
      const mouth = predict(this.vector, 3);
      if (brow > 0 && !labels.includes("皱鼻")) {
        const k = labels.findIndex((v) => v.includes("眉"));
        if (k >= 0) labels.splice(k, 1);
        labels.push(poses[brow][0]);
      } else if (brow < 0 && down > 0.38 && !labels.some((v) => v.includes("眉") || v === "皱鼻"))
        labels.push("皱眉");
      if (gap < 0.07 && !labels.some((v) => v.includes("笑") || v === "皱鼻")) {
        if (mouth > 0) {
          for (let i = labels.length - 1; i >= 0; i--)
            if (/噘嘴|撅嘴|鼓腮|抿嘴|嘴角下垂/.test(labels[i])) labels.splice(i, 1);
          labels.push(poses[mouth][0]);
        } else if (mouth < 0 && pout > 0.54 && !labels.some((v) => /嘴|鼓腮/.test(v)))
          labels.push("撅嘴");
      }
    }
    const opening = gap - Math.min(0.018, this.base?.[4] ?? 0);
    if (opening > 0.17) labels.push("张大嘴");
    else if (opening > 0.063) labels.push("张开嘴");
    else if (opening > 0.022) labels.push("嘴唇微张");
    const right = dist(f[159], f[145]) < 0.14 * dist(f[33], f[133]);
    const left = dist(f[386], f[374]) < 0.14 * dist(f[362], f[263]);
    if (left || right) labels.push(left && right ? "闭着双眼" : left ? "闭左眼" : "闭右眼");
    if (this.base && frontal && !left && !right) {
      const delta = Math.min(
        eyeR - Math.max(0.19, this.base[12]),
        eyeL - Math.max(0.19, this.base[13]),
      );
      if (delta > 0.083 || (delta > 0.033 && wideScore - this.base[14] > 0.16)) labels.push("瞪眼");
    }
    if (Math.abs(dy) > 0.25) labels.push("歪头");
    return labels;
  }
}

export class Observer {
  expression = new Expression();
  modelStatus = "几何识别";
  scores?: { at: number; values: Record<string, number> };
  handStatus = "";
  captureHand?: Row;
  captureFace?: Row;
  calibrating = false;
  yaw = new Track();
  pitch = new Track();
  hands = [new Track(), new Track()];
  since = new Map<string, number>();
  last = 0;
  faceVisible = false;
  actions: string[] = [];
  read(t: number, data: Input, gestures: string[]) {
    if (t - this.last > 450) this.since.clear();
    this.last = t;
    const {
      faceLandmarks: f,
      poseLandmarks: p,
      leftHandLandmarks: a,
      rightHandLandmarks: b,
    } = data;
    const seen = new Set<string>();
    const add = (label: string) => seen.add(label);
    const eyes = f?.[263] && dist(f[33], f[263]);
    const nose = f && eyes && eyes > 0.045 ? f[1] : undefined;
    const shake = this.yaw.update(
      t,
      nose && f && eyes ? (nose.x - (f[33].x + f[263].x) / 2) / eyes : undefined,
      0.15,
    );
    const nod = this.pitch.update(
      t,
      nose && f && eyes ? (nose.y - (f[33].y + f[263].y) / 2) / eyes : undefined,
      0.095,
    );
    if (shake) add("摇头");
    else if (nod) add("点头");
    this.faceVisible = !!nose;
    if (!nose && !this.expression.base) this.expression.samples = [];
    if (nose && f)
      this.expression
        .read(f, this.scores && t - this.scores.at < 500 ? this.scores.values : undefined)
        .forEach(add);
    this.captureFace = nose ? this.expression.vector : undefined;
    this.captureHand = a && !b ? handRow(a) : b && !a ? handRow(b) : undefined;
    this.handStatus = a && b ? "双手已跟踪" : a ? "左手已跟踪" : b ? "右手已跟踪" : "未跟踪到手";
    const fingers =
      a?.[20] &&
      b?.[20] &&
      gestures.length === 2 &&
      gestures.every((g) => g === "point") &&
      cross(a[5], a[8], b[5], b[8]);
    const arms =
      p?.[16] &&
      p.slice(13, 17).every((pt) => (pt.visibility ?? 1) > 0.6) &&
      cross(p[13], p[15], p[14], p[16]);
    const together = fingers
      ? "双手食指交叉比叉"
      : heart(a, b)
        ? "双手比心"
        : arms
          ? "双前臂交叉比叉"
          : "";
    if (together) add(together);
    const span = p?.[12] && dist(p[11], p[12]);
    const names: Record<string, string> = {
      peace: "比耶",
      fist: "握拳",
      point: "伸出食指",
      open: "张开手掌",
    };
    [a, b].forEach((h, i) => {
      const wrist = h?.[0] ?? p?.[15 + i];
      const shoulder = p?.[11 + i];
      const valid =
        wrist &&
        shoulder &&
        span &&
        span > 0.06 &&
        (wrist.visibility ?? 1) > 0.55 &&
        (shoulder.visibility ?? 1) > 0.55 &&
        wrist.y < shoulder.y + 0.18 * span;
      const g = gestures[i];
      const wave = this.hands[i].update(
        t,
        valid && !together && (g === "open" || g === "partial")
          ? ((wrist.x + (h?.[9]?.x ?? wrist.x)) / 2 - shoulder.x) / span
          : undefined,
        0.115,
        2,
      );
      if (together) return;
      const side = i === 0 ? "左手" : "右手";
      let gesture = h && sign(h);
      if (h && (!gesture || /七|握拳|伸出拇指|比耶|伸出食指|竖起大拇指|张开手掌/.test(gesture))) {
        const sample = handRow(h);
        const match = sample ? predict(sample, 5) : -1;
        if (
          match >= 5 &&
          !(gesture === "竖起大拇指" && match !== 7) &&
          !(match === 7 && h[4].y >= h[5].y)
        )
          gesture = poses[match][0];
      }
      if (wave) add(side + "挥手");
      else if (gesture) add(side + gesture);
      else if (h && names[g]) add(side + names[g]);
      else if (valid && wrist.y < shoulder.y) add("举起" + side);
    });
    for (const key of this.since.keys()) if (!seen.has(key)) this.since.delete(key);
    for (const key of seen) if (!this.since.has(key)) this.since.set(key, t);
    this.actions = [...seen].filter(
      (k) =>
        t - this.since.get(k)! >=
        (/挥手|摇头|点头/.test(k) ? 0 : /闭/.test(k) ? 370 : /嘴|唇/.test(k) ? 115 : 200),
    );
    return this.actions;
  }
}
export let observer = new Observer();
export function resetObservation() {
  observer = new Observer();
}
