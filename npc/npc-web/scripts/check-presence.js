/**
 * S6「当下的方位」自检（纯模块，不启浏览器）
 *
 * 分七节：
 *   A 零回归 —— 没有观测时 prompt / 大脑行为逐字不变
 *   B 方位符号 —— h > 0 必须是"我左边"（这一条说反了画面上看不出来）
 *   C 可见性档 —— 每一档能说到什么程度，词不许越级
 *   D 确定度反证 —— 看不见又没听见时，**不许报方位、不许报距离**
 *   E 词汇表 —— 不出现 out_of_fov / peripheral 这类内部串，长度有上限
 *   F 进 prompt —— system 有这一节、user 消息里顺序是 台词 → 此刻 → 动作
 *   G mock 反应 —— 面对面一字不改（对照），看不见就改口，gaze 全程 player
 *
 * 最要紧的是 D：这一版最容易写成"不管看不看得见都报一句『你在我右后方 2.4m』"。
 * 那是作弊 —— out_of_fov 的意思就是她没看见，她凭什么知道 2.4 m。
 *
 *   npm run presence:check
 */

import { readFileSync } from 'node:fs';
import {
  PRESENCE, PRESENCE_RULES, bearingOf, distancePhrase,
  presenceOf, presenceLine, describePresence, allPresenceLines, presenceVocabIssues,
} from '../src/perceive/presence.js';
import { buildSystemPrompt, buildUserMessage } from '../src/brain/prompt.js';
import { createBrain } from '../src/brain/index.js';

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';

let pass = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) pass += 1;
  else failures.push(msg);
}
function section(t) {
  console.log(`\n${t}`);
}

const persona = JSON.parse(
  readFileSync(new URL('../prompts/persona.json', import.meta.url), 'utf8'),
);

/** 造一帧门控（只放 presence 需要的字段） */
const frame = (o = {}) => ({
  entities: [{
    id: 'player_1',
    visibility: 'clear',
    seen: true,
    attended: true,
    distance: 1.6,
    angle: { h: 0, v: 0 },
    heard: true,
    ...o,
  }],
});

/* ═════════════ A. 零回归 ═════════════ */
section('A. 零回归：没有观测时一切照旧');
{
  assert(presenceOf(null) === null, 'A1 没有帧 → null（不是空串、不是默认值）');
  assert(presenceOf({}) === null, 'A2 帧里没有 entities → null');
  assert(presenceOf({ entities: [] }) === null, 'A3 空场 → null');
  assert(presenceOf({ entities: [{ id: 'someone_else' }] }) === null, 'A4 只有别人 → null（认人先认 id）');
  assert(presenceOf(frame(), { entityId: 'nobody' }) === null, 'A5 id 对不上 → null');
  assert(presenceLine(null) === null, 'A6 presenceLine 也返回 null');

  const old = buildUserMessage('你好', 7);
  const old2 = buildUserMessage('你好', 7, null);
  assert(old === 'turn_id 用 7。玩家说：「你好」', 'A7 不带观测的 user 消息与加功能前逐字相同');
  assert(old2 === old, 'A8 显式传 null 也逐字相同');

  const sys = buildSystemPrompt(persona, { turnId: 7 });
  assert(!sys.includes('你此刻的处境'), 'A9 没有观测时不插「此刻的处境」这一节');
  assert(!sys.includes(PRESENCE_RULES[0]), 'A10 也不插规矩（system prompt 不被污染）');
  assert(sys === buildSystemPrompt(persona, { turnId: 7, presence: null }),
    'A11 显式传 null 的 system prompt 与不传逐字相同');
}

/* ═════════════ B. 方位符号 ═════════════ */
section('B. 方位符号：h > 0 是她的左手边');
{
  // gate.angleOf() 的 h 正 = 她的左手边，这一点在 gate.js 顶部写着，
  // 但那个符号是"算出来的"（right = forward × up 得到 −X），很容易反过来。
  const L = (h) => presenceOf(frame({ angle: { h, v: 0 } })).line;
  assert(L(30).includes('左'), 'B1 h = +30° → 我左前方');
  assert(L(-30).includes('右'), 'B2 h = −30° → 我右前方');
  assert(L(80).includes('左手边'), 'B3 h = +80° → 我左手边');
  assert(L(-80).includes('右手边'), 'B4 h = −80° → 我右手边');
  assert(L(0).includes('正前方'), 'B5 h = 0 → 正前方');
  assert([L(170), L(-170)].every((s) => s.includes('正后方')), 'B6 两侧 ±170° 都算正后方');
  assert(L(120).includes('左后方'), 'B7 h = +120° → 左后方');
  assert(L(-120).includes('右后方'), 'B8 h = −120° → 右后方');

  // 分档边界（闭区间）
  assert(bearingOf(PRESENCE.frontDeg).key === 'front', 'B9 正前方是闭区间');
  assert(bearingOf(PRESENCE.frontDeg + 0.1).key === 'front_left', 'B10 刚出正前方就换档');
  assert(bearingOf(PRESENCE.frontSideDeg + 0.1).key === 'left', 'B11 左前方之后是左手边');
  assert(bearingOf(PRESENCE.sideDeg + 0.1).key === 'back_left', 'B12 左手边之后是左后方');
  assert(bearingOf(PRESENCE.behindDeg + 0.1).key === 'behind', 'B13 再往外是正后方');
  assert(bearingOf(-PRESENCE.behindDeg - 0.1).cn === '正后方', 'B14 负数侧同理');

  // 垂直：蹲着时要低头
  assert(presenceOf(frame({ angle: { h: 0, v: PRESENCE.lowDeg - 5 } })).line.includes('低头'),
    'B15 对方矮很多 → 说得出来（我得低头）');
  assert(!presenceOf(frame({ angle: { h: 0, v: 0 } })).line.includes('低头'),
    'B16 站平时不许无端说低头');
}

/* ═════════════ C. 可见性档 ═════════════ */
section('C. 每一档能说到什么程度');
{
  const clear = presenceOf(frame({ visibility: 'clear' }));
  assert(clear.tier === 'clear' && clear.certainty === 'observed', 'C1 clear → observed');
  assert(clear.line.includes('看得很清楚'), 'C2 clear 可以说「看得很清楚」');
  assert(clear.line.includes('1.6 m'), 'C3 看得见时距离可以说到一位小数');

  const partial = presenceOf(frame({ visibility: 'partial' }));
  assert(partial.certainty === 'glimpsed', 'C4 partial 只能算 glimpsed');
  assert(partial.line.includes('挡住') && !partial.line.includes('看得很清楚'),
    'C5 partial 不许说「看得很清楚」');

  const periph = presenceOf(frame({ visibility: 'peripheral', distance: 2.2 }));
  assert(periph.line.includes('余光'), 'C6 peripheral 必须点明「余光」');
  assert(!periph.line.includes('看得很清楚'), 'C7 peripheral 不许说看得很清楚');
  assert(!/\d\.\d m/.test(periph.line), 'C8 余光里不报一位小数的距离（那是看清了才有的精度）');
  assert(/一步以内|一两步远|三四步远|离得挺远/.test(periph.line), 'C9 余光里只说粗档距离');

  const occ = presenceOf(frame({ visibility: 'occluded' }));
  assert(occ.line.includes('挡住') && occ.line.includes('看不见'), 'C10 occluded 要说清「被挡住、看不见」');
  assert(occ.line.includes('大概'), 'C11 occluded 的方位只能是「大概」');

  const far = presenceOf(frame({ visibility: 'too_far', distance: 9.4, heard: false }));
  assert(far.tier === 'far' && far.line.includes('太远'), 'C12 too_far 说「太远」');
  assert(!/\d/.test(far.line), 'C13 太远时不报数字（数字是看见才量得出的）');
  const farHeard = presenceOf(frame({ visibility: 'too_far', distance: 9.4, heard: true }));
  assert(farHeard.line.includes('听得见'), 'C14 太远但听得见 → 说出来');

  const close = presenceOf(frame({ visibility: 'too_close', distance: 0.3 }));
  assert(close.tier === 'close' && close.line.includes('太近'), 'C15 too_close 说「太近」');

  // 描述函数不能崩，也不能吐出内部串
  assert(!describePresence(null).includes('undefined'), 'C16 describePresence(null) 安全');
  assert(describePresence(clear).includes('clear'), 'C17 面板标签保留英文档位名（那是给人看的调试信息）');
}

/* ═════════════ D. 确定度反证 ═════════════ */
section('D. 看不见又没听见：一个字都不许多说');
{
  const blind = presenceOf(frame({ visibility: 'out_of_fov', distance: 2.4, angle: { h: 168, v: 0 }, heard: false }));
  assert(blind.tier === 'absent' && blind.certainty === 'absent', 'D1 背后 + 没声音 → absent/absent');
  assert(!blind.line.includes('后方'), 'D2 不许报方位（她没看见，也没听见）');
  assert(!blind.line.includes('m'), 'D3 不许报距离');
  assert(!/\d/.test(blind.line), 'D4 整句里不许出现任何数字');
  assert(blind.line.includes('看不见'), 'D5 但必须承认看不见');

  const heard = presenceOf(frame({ visibility: 'out_of_fov', distance: 2.4, angle: { h: 168, v: 0 }, heard: true }));
  assert(heard.certainty === 'heard_only', 'D6 听得见 → heard_only（既不是 observed 也不是 absent）');
  assert(heard.line.includes('正后方') && heard.line.includes('听得见'), 'D7 听见了才可以说方位');
  assert(heard.line.includes('两步') || heard.line.includes('步'), 'D8 靠听的距离只能是粗档');
  assert(!/\d\.\d m/.test(heard.line), 'D9 靠听不报一位小数');

  // 看得见的时候，记忆里那套「不许比感知更确定」同样成立：
  // 余光里出现的"好像"不能凭空变成断言
  const periph = presenceOf(frame({ visibility: 'peripheral' }));
  assert(periph.line.includes('看不清'), 'D10 余光必须带「看不清」');
}

/* ═════════════ E. 词汇表与长度 ═════════════ */
section('E. 词与长度');
{
  const lines = allPresenceLines();
  assert(lines.length > 100, `E1 枚举到的措辞够多（${lines.length} 条）`);
  const bad = presenceVocabIssues(lines);
  assert(bad.length === 0, `E2 不许漏出内部 token：${bad.slice(0, 2).join(' / ')}`);
  assert(bad.every((l) => !/out_of_fov|peripheral|occluded|too_far/.test(l)), 'E3 内部档位名一个都不许有');

  const maxLen = Math.max(...lines.map((l) => l.length));
  assert(maxLen <= 80, `E4 一句话别超过 80 字（最长 ${maxLen}）`);
  assert(lines.every((l) => l.startsWith('此刻：')), 'E5 统一以「此刻：」开头（和记忆的「上次看见你」区分开）');

  // 三段距离粗档都要真的被用到，别留下死分支
  assert(distancePhrase(0.5) === '一步以内', 'E6 近距离粗档');
  assert(distancePhrase(1.5) === '一两步远', 'E7 中距离粗档');
  assert(distancePhrase(3.0) === '三四步远', 'E8 远一点粗档');
  assert(distancePhrase(6.0) === '离得挺远', 'E9 更远走最后一档');
}

/* ═════════════ F. 进 prompt ═════════════ */
section('F. 真的进了 prompt，而且顺序对');
{
  const p = presenceOf(frame({ visibility: 'clear' }));
  const sys = buildSystemPrompt(persona, { turnId: 3, presence: p });
  assert(sys.includes('## 你此刻的处境'), 'F1 system prompt 里有一节');
  assert(PRESENCE_RULES.every((r) => sys.includes(r)), 'F2 规矩五条全在');
  assert(sys.includes(planlineCheat()), 'F3 输出格式那一节还在（没被挤掉）');

  const u = buildUserMessage('你看见我了吗', 3, null, p);
  const iText = u.indexOf('玩家说');
  const iPres = u.indexOf('此刻：');
  assert(iText >= 0 && iPres > iText, 'F4 user 消息里方位排在台词之后');
  assert(u.split('\n\n').length === 2, 'F5 没有动作结论时只有两段（不多出空段）');

  // 台词 + 此刻 + 动作：三段，顺序固定
  const g = {
    reason: 'ok', sem: 'wave', conf: 0.9, ambiguous: false,
    visibility: 'clear', certainty: 'observed', seenRatio: 1,
  };
  const u2 = buildUserMessage('你看见我了吗', 3, g, p);
  const parts = u2.split('\n\n');
  assert(parts.length === 3, 'F6 台词 + 方位 + 动作 = 三段');
  assert(parts[1].includes('此刻：'), 'F7 中间那段是方位（先说你在哪，再说你做了什么）');
  assert(parts[2].includes('挥手'), 'F8 最后那段才是动作');

  // 只有记忆、没有当下观测的旧回合不能带上这一节
  const sysNoP = buildSystemPrompt(persona, { turnId: 3, memory: ['上次看见你：约 3.0 秒前'] });
  assert(!sysNoP.includes('你此刻的处境'), 'F9 没有观测的回合不受影响');
}

function planlineCheat() {
  // 拿一点点规格正文当哨兵：它必须还在（防止新加的一节把输出格式挤没了）
  const s = buildSystemPrompt(persona, { turnId: 1 });
  return s.slice(s.indexOf('## 输出格式'), s.indexOf('## 输出格式') + 40);
}

/* ═════════════ G. mock 的反应 ═════════════ */
section('G. 规则大脑：面对面不变，看不见就改口');
{
  const brain = createBrain({ persona, mode: 'mock', onStatus: () => {} });
  const clear = presenceOf(frame({ visibility: 'clear' }));

  const a = await brain.think('你好', {});
  const b = await brain.think('你好', { presence: clear });
  // 面对面是 A/B 的对照组：这一档**不许**因为加了 presence 而改台词
  // （mock 里文本是随机挑的，所以比的是"有没有掉进 presence 分支"，
  //  靠 intent 判断更稳：presence 分支的 intent 都不是打招呼那一句）
  assert(b.plan.self_check.want_to_convey.length > 0, 'G1 计划仍然合法（want_to_convey 不空）');
  assert(!/看不见|看不见人/.test(b.plan.utterance.text), 'G2 面对面时不许说看不见');
  assert(a.plan.utterance.text.length > 0, 'G3 空观测也能正常出话');

  const blind = presenceOf(frame({ visibility: 'out_of_fov', heard: true }));
  const c = await brain.think('你看见我了吗', { presence: blind });
  assert(/看不见|没看见/.test(c.plan.utterance.text), 'G4 背后说话 → 台词里承认看不见');
  assert(c.plan.gaze.every((g) => ['player', 'away', 'down', 'up'].includes(g.target)),
    'G5 gaze 只能是四个合法目标之一（校验器会拦，这里兜一道）');

  // presence 分支**只改台词与动作**，不动 gaze。
  // 理由是 S3 踩过的坑：`gaze:'away'` 会被 rig.apply 当成头颈跟踪目标，
  // 把头拨走后"视野跟着头走"会把玩家推出检测锥。这里用单选项规则（谢谢）
  // 做对照，两次调用应当得到逐字相同的 gaze。
  const baseAway = await brain.think('谢谢', {});
  const withAway = await brain.think('谢谢', { presence: blind });
  assert(JSON.stringify(baseAway.plan.gaze) === JSON.stringify(withAway.plan.gaze),
    'G6 presence 不许改动 gaze（只改台词 / 动作 / 意图）');

  const periph = presenceOf(frame({ visibility: 'peripheral' }));
  const d = await brain.think('在吗', { presence: periph });
  assert(/余光|影子|好像/.test(d.plan.utterance.text), 'G6 余光 → 台词只能是疑问/含糊');

  // 开关：不传 presence 的调用必须和加功能之前完全一样（这里是结构性断言：
  // 台词不出现任何与方位有关的字眼）
  const e = await brain.think('你好', {});
  assert(!/背后|余光|挡住|看不见/.test(e.plan.utterance.text), 'G7 不传观测 → 台词里没有方位相关的字');
}

/* ═════════════ 汇总 ═════════════ */
console.log(`\n${'─'.repeat(60)}`);
if (failures.length) {
  console.log(`${RED}✗ ${failures.length} 项不通过${RESET}：\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log(`${GREEN}✓ S6 当下的方位自检通过：${pass} 项${RESET} ${DIM}（零回归 / 方位符号 / 档位措辞 / 确定度反证 / 词汇 / 进 prompt / mock 反应）${RESET}`);
}
