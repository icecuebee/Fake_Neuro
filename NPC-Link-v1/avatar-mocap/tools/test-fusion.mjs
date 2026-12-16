import assert from "node:assert/strict";
import { MotionTrack, align, interpret, repeats, summarize } from "../src/lib/fusion.ts";
const motion = new MotionTrack();
for (let i = 0; i < 2100; i += 100)
  motion.sample(i, i < 500 ? ["左手挥手"] : i < 1200 ? [] : i < 1600 ? ["瞪眼"] : []);
const spans = motion.finish(2100);
const speech = {
  words: [
    { word: "你好", start: 0, end: 460 },
    { word: "这", start: 800, end: 1020 },
    { word: "真的吗", start: 1250, end: 1920, stress: true },
  ],
  tail: "上扬",
  pauses: [{ start: 460, end: 800 }],
};
const { actions, timeline } = align(speech, spans);
assert.deepEqual(actions, ["左手挥手", "瞪眼"]);
assert.deepEqual(
  timeline.map((w) => w.actions),
  [["左手挥手"], [], ["瞪眼"]],
);
assert.deepEqual(repeats("等一下，等一下，等一下"), [{ phrase: "等一下", count: 3 }]);
assert.deepEqual(repeats("今天的天气很好"), []);
assert.match(interpret("好的", ["摇头"], null, "表示同意"), /不一致/);
const info = summarize("真的吗", actions, speech, spans, "本地规则", null);
assert.match(info.interpretation, /疑问/);
assert.ok(info.cues.some((x) => x.includes("重读")));
console.log("Timing, repetition, stress cues and contradictory inputs passed");

assert.ok(info.evidence.some((s) => s.includes("瞪眼") && s.includes("真的吗")));
assert.match(summarize("等一下等一下", [], null, [], "test", null).interpretation, /强调先暂停/);
assert.match(summarize("好的", ["摇头"], null, [], "test", "表示同意").interpretation, /不一致/);
assert.match(summarize("你好厉害", ["皱眉"], null, [], "test", "表达赞赏").interpretation, /反话/);
assert.match(summarize("今天阳光不错", [], null, [], "test", null).interpretation, /上一轮/);
