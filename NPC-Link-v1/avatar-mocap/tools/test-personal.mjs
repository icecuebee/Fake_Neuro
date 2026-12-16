import assert from "node:assert/strict";
import {
  learn,
  predict,
  saveProfile,
  loadProfile,
  enablePersonal,
  handRow,
  resemblesSpeech,
  talking,
} from "../src/lib/personal.ts";
import { Observer, sign } from "../src/lib/observe.ts";
const db = new Map();
globalThis.localStorage = {
  getItem: (k) => db.get(k),
  setItem: (k, v) => db.set(k, v),
  removeItem: (k) => db.delete(k),
};
db.set(
  "hp-gestures-v1",
  JSON.stringify({
    0: Array(12).fill(1),
    1: Array(12).fill(2),
    2: Array(12).fill(3),
    5: Array(10).fill(4),
  }),
);
const migrated = loadProfile();
assert.deepEqual(Object.keys(migrated), ["0", "1", "5"]);
assert.equal(predict(Array(16).fill(0), 2, migrated), -1);
db.clear();
const series = (row) => Array.from({ length: 16 }, (_, i) => row.map((x) => x + (i - 8) * 0.004));
const neutral = Array(16).fill(0);
let p = learn(series(neutral), 0, {});
assert.throws(() => learn(series(neutral), 1, p), /相似/);
assert.throws(() => learn(series(neutral).slice(1), 1, p), /有效/);
const brow = [-2, -1, -1, 2, 0, ...neutral.slice(5)];
const nose = [...neutral.slice(0, 12), -2, 2, -2, 2];
const pout = [0, 0, 0, 0, 0, -2, 0, 0, 0, 3, 1, 0];
const puff = [0, 0, 0, 0, 0, -1, 2, 2, 1, 0.2, 0, 0];
for (const [i, v] of [brow, nose, pout, puff].entries()) p = learn(series(v), i + 1, p);
const combo = [...brow.slice(0, 5), ...pout.slice(5)];
assert.equal(predict(combo, 1, p), 1);
assert.equal(predict(combo, 3, p), 3);
assert.equal(predict(nose, 2, p), 2);
assert.equal(predict(puff, 3, p), 4);
assert.equal(predict(neutral, 3, p), 0);
assert.equal(
  predict(
    neutral.map(() => 20),
    3,
    p,
  ),
  -1,
);
const hand = Array.from({ length: 21 }, () => ({ x: 0, y: 0 }));
for (let j = 5; j < 21; j += 4) {
  hand[j] = { x: (j - 9) * 0.06, y: -1 };
  hand[j + 1] = { x: hand[j].x, y: -1.18 };
  hand[j + 2] = { x: hand[j].x, y: -1.08 };
  hand[j + 3] = { x: hand[j].x, y: -0.93 };
}
hand[4] = { x: -0.1, y: -1.08 };
assert.equal(sign(hand), "握拳（十）");
const seven = structuredClone(hand);
seven[4] = { x: -0.1, y: -1.34 };
seven[8] = { x: -0.18, y: -1.43 };
seven[12] = { x: 0, y: -1.39 };
p = learn(series(handRow(hand)), 5, p);
p = learn(series(handRow(seven)), 6, p);
saveProfile(p);
assert.deepEqual(loadProfile(), p);
const o = new Observer();
for (const [index, h] of [hand, seven].entries()) {
  const data = {
    leftHandLandmarks: h.map(({ x, y }) => ({ x: 0.55 - x * 0.15, y: 0.5 + y * 0.15 })),
  };
  o.read(600 * index, data, ["fist", "unknown"]);
  assert.deepEqual(o.read(600 * index + 300, data, ["fist", "unknown"]), [
    index ? "左手比七" : "左手握拳（十）",
  ]);
}
enablePersonal(false);
assert.equal(predict(combo, 1), -1);
saveProfile({});
assert.equal(db.size, 0);
console.log("Personal calibration, persistence, combined expressions and fist/seven checks passed");

const talkingRows = Array.from({ length: 48 }, (_, i) => {
  const r = neutral.slice();
  r[11] = i % 4;
  r[12] = -r[11] * 0.5;
  r[13] = 0.15;
  r[14] = -r[11];
  r[15] = 0.92;
  return r;
});
assert.throws(
  () => learn(series(neutral).concat(series(neutral), series(neutral)), talking, {}),
  /嘴唇/,
);
const trained = learn(talkingRows, talking, p);
saveProfile(trained);
assert.deepEqual(loadProfile(), JSON.parse(JSON.stringify(trained)));
assert.ok(resemblesSpeech(talkingRows[3]));
const realNose = talkingRows[3].slice();
realNose[15] += 2;
assert.ok(!resemblesSpeech(realNose));
enablePersonal(false);
assert.ok(!resemblesSpeech(talkingRows[3]));
saveProfile({});
console.log("Speech envelope and strong nose signal passed");
