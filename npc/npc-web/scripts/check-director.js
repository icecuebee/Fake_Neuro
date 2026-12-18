import assert from 'node:assert/strict';
import { createPlanStreamReader } from '../src/brain/streamParse.js';
import { validatePlan } from '../src/plan/validate.js';
import { createDirector, silentResponse } from '../src/play/director.js';
import { createLeadIn } from '../src/play/leadIn.js';
import { createPlayer } from '../src/play/player.js';
import { createArbiter } from '../src/play/arbiter.js';

let count = 0;
function check(value, label) {
  assert.ok(value, label);
  count++;
}

const text = '左手示意，右手放松。';
const pose = { at: 0.35, accent: '左手', left: { lift: 0.5, open: 0.35, fold: 0.18 } };
const plan = validatePlan({
  turn_id: 4, intent: '回应', self_check: { want_to_convey: ['示意'] },
  utterance: { text }, body: [pose], timeline: [],
}).plan;
const reader = createPlanStreamReader();
const chunks = JSON.stringify({
  extra: { body: [{ nested: true }] }, utterance: { text: '括号 } "body" [' },
  body: [pose, ...Array.from({ length: 6 }, (_, i) => ({ at: i + 1 }))],
});
const updates = Array.from(chunks, char => reader.push(char)).filter(ev => ev?.poses);
check(updates.length === 6, '逐字到达只发出前六个完整姿态');
check(updates[0].poses.length === 1 && updates[0].poses[0].left.lift === 0.5, '跳过嵌套字段并保留第一拍快照');
check(updates[5].poses.length === 6 && reader.json.body.length === 7, '预览限长不截断最终计划');
check(!createPlanStreamReader().push('{"body":[{"left":{"lift":0.5}')?.poses, '半个姿态不交给播放器');
const whole = createPlanStreamReader().push(JSON.stringify(plan));
check(whole.poses.length === 1 && whole.text === text && whole.json, '同一个数据块中的台词和姿态不会互相覆盖');

const silent = silentResponse({ text, plan });
check(silent.silent && !silent.text && !silent.plan.utterance.text, '自动反应不发声');
check(plan.utterance.text === text && silent.plan.body === plan.body, '保留动作和原始计划');

let t = 1000;
const player = createPlayer({});
const arbiter = createArbiter({ now: () => t });
let busy = true;
const director = createDirector({ player, arbiter, occupied: () => busy });
const prepared = director.prepare(plan);
check(!director.canReact('reflex') && !director.start(prepared, 'recall'), '对话生成中不抢占');
const lead = createLeadIn(director, 1.6, () => t);
lead.begin(text, {}, t);
t += 160;
lead.accept([pose]);
check(player.playing && player.state.tokens.includes('body:left'), '完整计划到达前接入左臂');
check(player.state.elapsedSec === 0.16, '早到动作沿用发声起点');
t += 240;
const final = lead.finish(plan);
check(final.startAtMs === 400 && !player.state.last, '完整计划接管时不重播、不记打断');
lead.accept([]);
check(lead.current === final.compiled, '忽略迟到的预览');
busy = false;
check(!director.start(prepared, 'reflex'), '对话持有身体时反应不能插入');
t += 10000;
check(director.start(prepared, 'reflex') && player.state.source === 'reflex', '空闲时允许反应');
check(director.start(prepared, 'replay') && player.state.source === 'replay', '重放优先于反射');
const next = createLeadIn(director, 1.6, () => t);
next.accept([pose]);
check(!next.current, '先到的姿态等待发声');
next.begin(text, {}, t);
check(next.current && player.state.tokens.includes('body:left'), '发声时启用等待中的姿态');
console.log(count + ' 项通过');
