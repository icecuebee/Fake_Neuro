import assert from "node:assert/strict";
import { sign, Observer, Expression } from "../src/lib/observe.ts";
const pt = (x, y) => ({ x, y });
function hand(code, thumb) {
  const h = Array.from({ length: 21 }, () => pt(0, 0));
  h[4] = thumb ? pt(-1.32, -0.55) : pt(0.05, -0.8);
  for (let i = 0; i < 4; i++) {
    const x = (i - 1) * 0.29;
    const j = 5 + i * 4;
    h[j] = pt(x, -1);
    h[j + 1] = pt(x, -1.14);
    h[j + 2] = pt(x, code[i] === "1" ? -1.42 : -0.98);
    h[j + 3] = pt(x, code[i] === "1" ? -1.74 : -0.82);
  }
  return h;
}
const seven = hand("0000"),
  nine = hand("0000");
seven[4] = pt(-0.14, -1.24);
seven[8] = pt(-0.22, -1.19);
seven[12] = pt(0, -1.2);
nine[6] = pt(-0.46, -1.51);
nine[8] = pt(-0.5, -1.08);
const numbers = [
  hand("1000"),
  hand("1100"),
  hand("1110"),
  hand("1111"),
  hand("1111", true),
  hand("0001", true),
  seven,
  hand("1000", true),
  nine,
  hand("0000"),
];
numbers.forEach((h, i) =>
  assert.ok(sign(h).includes("一二三四五六七八九十"[i]), i + 1 + " got " + sign(h)),
);
for (const i of [4, 5, 8]) {
  const h = numbers[i].map(({ x, y }) => pt(0.8 - y * 0.07, 0.2 + x * 0.07));
  if (i !== 8) h[4] = pt(0.85, 0.2 - 0.9 * 0.07);
  assert.equal(sign(h), sign(numbers[i]));
}
const hook = hand("0000");
hook[6] = pt(-0.3, -1.27);
hook[7] = pt(-0.42, -1.38);
hook[8] = pt(-0.46, -1.23);
assert.match(sign(hook), /九/);
const up = structuredClone(hook);
up[2] = pt(-0.63, -0.9);
up[3] = pt(-0.66, -1.28);
up[4] = pt(-0.68, -1.75);
assert.equal(sign(up), "竖起大拇指");
const pinch = hand("1100");
pinch[4] = pt(-0.12, -1.59);
assert.equal(sign(pinch), "比七");
const f = Array.from({ length: 468 }, () => pt(0, 0));
f[159].y = f[386].y = -0.13;
f[33].x = -0.5;
f[263].x = 0.5;
f[61].x = -0.25;
f[291].x = 0.25;
const face = new Expression();
for (let i = 0; i < 15; i++) assert.deepEqual(face.read(f), []);
assert.deepEqual(face.read(f, { mouthSmileLeft: 0.8, mouthSmileRight: 0.11 }), ["单侧嘴角上扬"]);
assert.deepEqual(face.read(f, { cheekPuff: 0.85 }), ["鼓腮"]);
assert.deepEqual(face.read(f, { noseSneerLeft: 0.34, noseSneerRight: 0.03 }), ["皱鼻"]);
assert.deepEqual(face.read(f, { cheekPuff: 0.13, mouthPressLeft: 0.23 }), ["鼓腮"]);
assert.deepEqual(face.read(f, { cheekPuff: 0.07, noseSneerLeft: 0.05 }), []);
const wideEyes=structuredClone(f);
wideEyes[159].y=-.20;
assert.ok(!face.read(wideEyes).includes("瞪眼"));
wideEyes[386].y=-.20;
assert.ok(face.read(wideEyes).includes("瞪眼"));
assert.ok(!face.read(f,{eyeWideLeft:.9,eyeWideRight:.8}).includes("瞪眼"));
const folds = structuredClone(f);
folds[98] = pt(-0.02, -0.02);
folds[327] = pt(0.02, -0.02);
folds[105].y = folds[334].y = 0.04;
assert.ok(face.read(folds).includes("皱鼻"));
const cheeks = structuredClone(f);
cheeks[93].x = 0.04;
cheeks[205].x = 0.025;
cheeks[61].x = -0.21;
assert.ok(face.read(cheeks).includes("鼓腮"));
f[61].y = f[291].y = 0.06;
face.read(f);
f[61].y = f[291].y = 0;
assert.deepEqual(face.read(f), []);
f[61] = pt(-0.27, -0.03);
f[291] = pt(0.27, -0.03);
assert.deepEqual(face.read(f), ["微笑"]);
f[61] = pt(-0.32, -0.05);
f[291] = pt(0.32, -0.05);
assert.deepEqual(face.read(f), ["咧嘴笑"]);
f[291] = pt(0.25, 0);
assert.deepEqual(face.read(f), ["单侧嘴角上扬"]);
f[61] = pt(-0.25, 0);
for (const [gap, label] of [
  [0.03, "嘴唇微张"],
  [0.08, "张开嘴"],
  [0.19, "张大嘴"],
]) {
  f[13].y = -gap / 2;
  f[14].y = gap / 2;
  assert.deepEqual(face.read(f), [label]);
}
const pose = Array.from({ length: 33 }, () => pt(0, 0));
pose[13] = pt(0, 0);
pose[15] = pt(1, 1);
pose[14] = pt(1, 0);
pose[16] = pt(0, 1);
const o = new Observer();
o.read(0, { poseLandmarks: pose }, []);
assert.deepEqual(o.read(300, { poseLandmarks: pose }, []), ["双前臂交叉比叉"]);
const a = hand("1000"),
  b = hand("1000");
a[5] = pose[13];
a[8] = pose[15];
b[5] = pose[14];
b[8] = pose[16];
const pair = { leftHandLandmarks: a, rightHandLandmarks: b };
o.read(400, pair, ["point", "point"]);
assert.deepEqual(o.read(700, pair, ["point", "point"]), ["双手食指交叉比叉"]);
console.log("Numbers, crosses and expression checks passed");
