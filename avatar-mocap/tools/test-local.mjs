import assert from "node:assert/strict";
import { Observer, heart } from "../src/lib/observe.ts";
import { updateFaceMetrics, resetFaceBaseline } from "../src/lib/face-metrics.ts";
const marks = (n) => Array.from({ length: n }, () => ({ x: 0.5, y: 0.5 }));
const f = marks(468);
f[159].y = f[386].y = 0.46;
f[33].x = 0.4;
f[263].x = 0.6;
f[234].x = 0.32;
f[454].x = 0.68;
f[61].x = 0.44;
f[291].x = 0.56;
resetFaceBaseline();
assert.equal(updateFaceMetrics(f).smile, 0);
f[61].y = f[291].y = 0.48;
f[61].x = 0.42;
f[291].x = 0.58;
for (let i = 0; i < 8; i++) updateFaceMetrics(f);
assert.ok(updateFaceMetrics(f).smile > 0.56);
const p = marks(33);
p[11].x = 0.35;
p[12].x = 0.65;
const a = marks(21),
  b = marks(21);
a[0] = { x: 0.3, y: 0.3 };
function run(values, change) {
  const o = new Observer();
  let result;
  values.forEach((x, i) => {
    change(x);
    result = o.read(i * 100, { faceLandmarks: f, poseLandmarks: p, leftHandLandmarks: a }, [
      "open",
      "unknown",
    ]);
  });
  return result;
}
const swing = [0, 0.05, 0.1, 0.05, 0, 0.05, 0.1];
assert.deepEqual(
  run(swing, (x) => (a[0].x = 0.3 + x)),
  ["左手挥手"],
);
assert.ok(!run([0, 0.02, 0.04, 0.06, 0.08, 0.1], (x) => (a[0].x = 0.3 + x)).includes("左手挥手"));
assert.ok(run(swing, (x) => (f[1].x = 0.45 + x)).includes("摇头"));
assert.ok(run(swing, (x) => (f[1].y = 0.45 + x)).includes("点头"));
assert.ok(
  !run(swing, (x) => {
    f[1].x = 0.5 + x;
    f[33].x = 0.4 + x;
    f[263].x = 0.6 + x;
  }).includes("摇头"),
);
a[0] = { x: 0.38, y: 0.5 };
b[0] = { x: 0.62, y: 0.5 };
a[8].y = b[8].y = 0.4;
a[6].x = 0.44;
b[6].x = 0.56;
a[6].y = b[6].y = 0.38;
assert.ok(heart(a, b));
b[8].x = 0.75;
assert.ok(!heart(a, b));
const o = new Observer();
for (let i = 0; i < 5; i++) o.read(i * 100, { faceLandmarks: f }, []);
assert.deepEqual(o.read(550, {}, []), []);
console.log("Local synthetic checks passed");
