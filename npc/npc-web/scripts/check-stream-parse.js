/**
 * 增量 JSON 扫描器自检
 *
 * 跑：node scripts/check-stream-parse.js
 *
 * 这个模块的失败方式很讨厌：它不会崩，只会**早说一句**或**晚说一句**。
 * 早说 = 把没写完的台词念出去；晚说 = 流式白做。所以断言要盯三件事：
 *   1. 台词事件必须恰好一次，内容逐字等于原文
 *   2. 事件不得早于 `utterance` 对象闭合，也不得晚于它
 *   3. 任意切分位置下结论都一样 —— 网络给的是字节块，边界不归我们管
 */

import { createPlanStreamReader } from '../src/brain/streamParse.js';

let n = 0;
let bad = 0;
function assert(cond, name, detail) {
  n += 1;
  if (!cond) {
    bad += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? `\n      → ${detail}` : ''}`);
  }
}

/** 喂一串块，收集所有事件 */
function run(chunks) {
  const r = createPlanStreamReader();
  const events = [];
  for (const c of chunks) {
    const ev = r.push(c);
    if (ev) events.push(ev);
  }
  return { r, events };
}

const SAMPLE = `{
  "turn_id": 3,
  "intent": "嘴硬但露一点累",
  "self_check": { "want_to_convey": ["嘴硬", "有点累"] },
  "utterance": {
    "text": "……没有啊，只是没睡好。",
    "prosody": { "rate": 0.92, "pitch_shift": -0.08, "volume": 0.85 }
  },
  "timeline": [
    { "t0": 0.0, "dur": 0.9, "ch": "head", "sem": "tilt_right", "amp": "small" },
    { "t0": 0.5, "dur": 1.0, "ch": "torso", "sem": "lean_back", "amp": "small" }
  ],
  "gaze": [{ "t0": 0.2, "dur": 1.4, "target": "away" }],
  "expression": [{ "t0": 0.0, "dur": 1.8, "emotion": "tired", "intensity": 0.6 }]
}`;
const TEXT = '……没有啊，只是没睡好。';

/* ── A 整块喂 ─────────────────────────────────────── */
console.log('A 整体');
{
  const { r, events } = run([SAMPLE]);
  /* 一次 push 里两件事都发生了 → 合并在**一个**事件里（字段各自可选）。
   * 拆成两次回调会让调用方多一条分支，而它关心的只是"现在有什么可用"。 */
  assert(events.length === 1, 'A1 整块喂只产生一个事件对象', `实际 ${events.length}`);
  assert(events[0]?.text === TEXT, 'A2 台词逐字相等', JSON.stringify(events[0]?.text));
  assert(events[0]?.prosody?.rate === 0.92, 'A3 prosody 一起带出来', JSON.stringify(events[0]?.prosody));
  assert(events[0]?.json?.turn_id === 3, 'A4 同一事件里也带了整体', String(events[0]?.json?.turn_id));
  assert(events[0]?.json?.timeline?.length === 2, 'A5 整体里 timeline 完整');
  assert(r.error === null, 'A6 没有报错', r.error);
  assert(r.stats.utteranceAt > 0 && r.stats.utteranceAt < r.stats.completeAt,
    'A7 台词闭合位置在整体闭合之前', `${r.stats.utteranceAt} / ${r.stats.completeAt}`);
}

/* ── B 逐字符喂（最细的切分） ──────────────────────── */
console.log('B 逐字符');
{
  const { events } = run([...SAMPLE]);
  const texts = events.filter((e) => e.text != null);
  assert(texts.length === 1, 'B1 逐字符喂，台词事件恰好一次', `实际 ${texts.length}`);
  assert(texts[0]?.text === TEXT, 'B2 逐字符喂，台词内容不变');
  assert(events.filter((e) => e.json).length === 1, 'B3 整体事件也恰好一次');
}

/* ── C 每一个可能的切分位置 ───────────────────────── */
console.log('C 所有二分点');
{
  let worst = null;
  let miss = 0;
  let dup = 0;
  let wrong = 0;
  for (let k = 1; k < SAMPLE.length; k++) {
    const { events } = run([SAMPLE.slice(0, k), SAMPLE.slice(k)]);
    const texts = events.filter((e) => e.text != null);
    if (texts.length === 0) { miss += 1; worst = worst ?? k; }
    else if (texts.length > 1) dup += 1;
    else if (texts[0].text !== TEXT) wrong += 1;
  }
  assert(miss === 0, 'C1 任何切分点都能拿到台词', `漏了 ${miss} 个切分点（首个 ${worst}）`);
  assert(dup === 0, 'C2 没有重复上报台词', `重复 ${dup} 次`);
  assert(wrong === 0, 'C3 没有内容被切坏', `内容不对 ${wrong} 次`);
}

/* ── D 随机多块切分 ───────────────────────────────── */
console.log('D 随机切分');
{
  let seed = 20261209;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let bad = 0;
  for (let t = 0; t < 200; t++) {
    const cuts = new Set();
    const pieces = 2 + Math.floor(rnd() * 6);
    for (let j = 1; j < pieces; j++) cuts.add(1 + Math.floor(rnd() * (SAMPLE.length - 1)));
    const pos = [0, ...[...cuts].sort((a, b) => a - b), SAMPLE.length];
    const chunks = [];
    for (let j = 1; j < pos.length; j++) chunks.push(SAMPLE.slice(pos[j - 1], pos[j]));
    const { events } = run(chunks);
    const texts = events.filter((e) => e.text != null);
    if (texts.length !== 1 || texts[0].text !== TEXT) bad += 1;
    if (events.filter((e) => e.json).length !== 1) bad += 1;
  }
  assert(bad === 0, 'D1 200 次随机切分结论都一致', `不一致 ${bad} 次`);
}

/* ── E 陷阱：utterance 出现在字符串里 ─────────────── */
console.log('E 干扰');
{
  const tricky = JSON.stringify({
    turn_id: 1,
    intent: '她说"utterance"这个词，还带个 {"text":"假的"}',
    utterance: { text: '真的台词' },
    timeline: [],
  });
  const { r, events } = run([...tricky]);
  const texts = events.filter((e) => e.text != null);
  assert(texts.length === 1 && texts[0].text === '真的台词',
    'E1 字符串里出现 utterance / 假 JSON 不会被误捕', JSON.stringify(texts));
  assert(r.json?.intent.includes('utterance'), 'E2 整体仍然解析正确');
}

/* ── F 转义 ───────────────────────────────────────── */
console.log('F 转义');
{
  const esc = JSON.stringify({
    turn_id: 1,
    utterance: { text: '他说"好"就走了，还留了个 } 和 { 在桌上' },
    timeline: [],
  });
  const { r, events } = run([...esc]);
  assert(events[0]?.text === '他说"好"就走了，还留了个 } 和 { 在桌上',
    'F1 台词里的引号与花括号不影响配对', JSON.stringify(events[0]?.text));
  assert(r.json !== null, 'F2 整体解析成功');
}

/* ── G 键名带转义 ─────────────────────────────────── */
console.log('G 键名');
{
  const src = '{"turn_id":1,"utter\\u0061nce":{"text":"转义键名"},"timeline":[]}';
  const { events } = run([src]);
  assert(events[0]?.text === '转义键名',
    'G1 "utter\\u0061nce" 也能认出来（键名比较走真值，不比对原文）',
    JSON.stringify(events[0]?.text));
}

/* ── H 截断：只有前半段 ───────────────────────────── */
console.log('H 截断');
{
  const half = SAMPLE.slice(0, SAMPLE.indexOf('"timeline"'));
  const { r, events } = run([half]);
  assert(events.some((e) => e.text === TEXT), 'H1 只有前半段时台词照样能拿到');
  assert(!events.some((e) => e.json), 'H2 但没有整体事件');
  assert(r.json === null, 'H3 json 仍为 null');
  assert(r.error === null, 'H4 截断不算错误（只是还没完）', r.error);
}

/* ── I 台词为空 / 台词在最前 / 台词在最后 ─────────── */
console.log('I 位置');
{
  const first = '{"utterance":{"text":"先说"},"turn_id":1,"timeline":[]}';
  const { events: e1, r: r1 } = run([...first]);
  assert(e1[0]?.text === '先说', 'I1 台词在最前也能捕获');
  assert(r1.stats.utteranceAt < r1.stats.completeAt, 'I2 顺序正确');

  const last = '{"turn_id":1,"timeline":[],"utterance":{"text":"最后说"}}';
  const { events: e2 } = run([...last]);
  assert(e2[0]?.text === '最后说', 'I3 台词在最后也能捕获');

  const empty = '{"turn_id":1,"utterance":{"text":""},"timeline":[]}';
  const { events: e3 } = run([...empty]);
  assert(e3[0]?.text === '', 'I4 空台词也会上报（由上层决定要不要出声）', JSON.stringify(e3[0]?.text));
}

/* ── J 落后：utterance 不是第一层 ─────────────────── */
console.log('J 层级');
{
  const nested = '{"turn_id":1,"meta":{"utterance":{"text":"嵌套的假货"}},"utterance":{"text":"第一层的真货"},"timeline":[]}';
  const { events } = run([...nested]);
  const texts = events.filter((e) => e.text != null).map((e) => e.text);
  assert(texts.length === 1 && texts[0] === '第一层的真货',
    'J1 只认第一层的 utterance', JSON.stringify(texts));
}

/* ── K 生病输入 ───────────────────────────────────── */
console.log('K 脏输入');
{
  const { r } = run(['{"turn_id":1}}']);
  assert(r.error !== null, 'K1 多一个右括号要报错', r.error);

  const { r: r2, events } = run(['好的，我来扮演：\n{ "utterance": { "text": "带前缀" }, "timeline": [] }']);
  assert(events[0]?.text === '带前缀', 'K2 前面有废话也能从第一个 { 开始');
  assert(r2.json !== null, 'K3 整体解析成功');

  const { events: e3 } = run([null, '', undefined, 42]);
  assert(e3.length === 0, 'K4 非字符串输入不炸也不产事件');
}

/* ── L markdown 代码块 ───────────────────────────── */
console.log('L 代码块');
{
  const fenced = '```json\n' + SAMPLE + '\n```';
  const { events, r } = run([...fenced]);
  assert(events.filter((e) => e.text === TEXT).length === 1, 'L1 代码块里的 JSON 照样能流式解析');
  assert(r.json?.utterance?.text === TEXT, 'L2 整体解析正确');
}

console.log(`\n${n} 项断言，失败 ${bad} 项`);
if (bad) process.exitCode = 1;
