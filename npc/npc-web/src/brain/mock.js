/**
 * 规则大脑（mock）
 *
 * 存在的意义不是「能聊天」，而是：
 *   1. 没有 API key 也能把整条链路跑通，验证的是管线不是模型
 *   2. 作为 LLM 的对照组：如果 mock 的动作看起来比 LLM 挑得更准，
 *      说明问题在提示词或词表，不在模型能力
 *   3. 压测 schema：它输出的计划永远合法，可以拿来比 LLM 的失败率
 *
 * 它不做任何理解，只做关键词命中。这正好符合「P0 只验证可执行性」的定位。
 *
 * ⚠ 同一个通道上时间不要重叠，否则两个动作会叠加成奇怪的姿势
 *   （校验器会 warning）。下面每条都刻意错开了。
 *
 * S3.5 补了一句：没有 API key 的默认模式也要能把「台词 + 同时看见的动作」
 * 演出来。mock 做不出真语义推理，只做两件诚实的事 —— 台词里明确回应看见
 * 的动作、身体给一个回声动作；真正的联合推断留给 LLM 模式。
 * gesture 为 undefined/null 时，下面的 think() 与 S3 之前逐字一致。
 */

import { offlineMind } from '../plan/mind.js';
import { phrasePoses } from './phrasePoses.js';
import { ACTION_CN } from './memory.js';

const RULES = [
  {
    id: 'greeting',
    match: /你好|您好|在吗|早上好|晚上好|哈喽|hi\b|hello/i,
    make: () =>
      pick([
        {
          intent: '打招呼，但不太热情',
          want: ['礼貌', '保持距离'],
          text: '嗯，你来了。',
          timeline: [
            { t0: 0.0, dur: 0.5, ch: 'head', sem: 'nod', amp: 'small' },
            { t0: 0.56, dur: 0.9, ch: 'head', sem: 'tilt_left', amp: 'small' },
          ],
          gaze: [{ t0: 0.0, dur: 1.4, target: 'player' }],
          emotion: ['relaxed', 0.6],
        },
        {
          intent: '注意到对方出现，先打量一眼',
          want: ['好奇', '不急着开口'],
          text: '哦，是你。',
          timeline: [
            { t0: 0.0, dur: 1.0, ch: 'torso', sem: 'lean_forward', amp: 'small' },
            { t0: 0.2, dur: 1.0, ch: 'head', sem: 'tilt_right', amp: 'small' },
          ],
          gaze: [{ t0: 0.0, dur: 1.3, target: 'player' }],
          emotion: ['skeptical', 0.4],
        },
      ]),
  },
  {
    id: 'thanks',
    match: /谢谢|谢了|感谢|thx|thanks/i,
    make: () => ({
      intent: '接受道谢，但不擅长被谢',
      want: ['无所谓', '有点不自在'],
      text: '……嗯，不用谢。',
      timeline: [
        { t0: 0.0, dur: 0.9, ch: 'head', sem: 'look_away', amp: 'small' },
        { t0: 0.85, dur: 1.0, ch: 'arms', sem: 'palm_up', amp: 'small', accent: '不用谢', style: 'soft' },
      ],
      gaze: [{ t0: 0.0, dur: 1.0, target: 'away' }],
      emotion: ['shy', 0.55],
    }),
  },
  {
    id: 'doubt',
    match: /真的吗|真的假的|确定|不信|骗|你确定|不会吧/,
    make: () => ({
      intent: '表示怀疑并要求证据',
      want: ['怀疑', '不想被糊弄'],
      text: '真的假的，我怎么不信。',
      timeline: [
        { t0: 0.0, dur: 0.45, ch: 'head', sem: 'tilt_left', amp: 'medium' },
        { t0: 0.5, dur: 0.7, ch: 'head', sem: 'shake', amp: 'small', accent: '不信', style: 'brisk' },
        { t0: 0.05, dur: 1.2, ch: 'torso', sem: 'lean_back', amp: 'small' },
      ],
      gaze: [{ t0: 0.0, dur: 1.5, target: 'player' }],
      emotion: ['skeptical', 0.85],
    }),
  },
  {
    id: 'praise',
    match: /厉害|漂亮|好看|喜欢|可爱|棒|牛/,
    make: () => ({
      intent: '被夸了，嘴上不承认但有点受用',
      want: ['有点得意', '嘴硬'],
      text: '……这算什么，正常发挥。',
      timeline: [
        { t0: 0.0, dur: 0.7, ch: 'head', sem: 'look_away', amp: 'small' },
        { t0: 0.78, dur: 0.9, ch: 'head', sem: 'tilt_right', amp: 'small' },
      ],
      gaze: [{ t0: 0.0, dur: 1.4, target: 'away' }],
      emotion: ['shy', 0.7],
    }),
  },
  {
    id: 'sad',
    match: /难过|累|烦|不开心|难受|压力|emo/,
    make: () => ({
      intent: '不直接安慰，先确认对方想不想说',
      want: ['在意', '但不逼对方'],
      text: '嗯……那你想说就说。',
      timeline: [
        { t0: 0.0, dur: 1.2, ch: 'torso', sem: 'lean_forward', amp: 'small' },
        { t0: 0.3, dur: 1.2, ch: 'head', sem: 'tilt_left', amp: 'small' },
      ],
      gaze: [{ t0: 0.0, dur: 1.8, target: 'player' }],
      emotion: ['worried', 0.6],
    }),
  },
  {
    id: 'farewell',
    match: /再见|拜拜|走了|下线|晚安/,
    make: () => ({
      intent: '道别，随口一句但记住了',
      want: ['告别', '不煽情'],
      text: '嗯，下次再说。',
      timeline: [
        { t0: 0.0, dur: 1.5, ch: 'arm_r', sem: 'wave', amp: 'small' },
        { t0: 0.2, dur: 0.8, ch: 'head', sem: 'nod', amp: 'small' },
      ],
      gaze: [{ t0: 0.0, dur: 1.6, target: 'player' }],
      emotion: ['relaxed', 0.5],
    }),
  },
  {
    id: 'compare',
    match: /两个方案|二选一|怎么选|比较一下/,
    make: () => ({
      intent: '把两个选择摆出来，再征求意见',
      want: ['比较', '商量'],
      text: '一个更稳，另一个更大胆。你最在意什么？',
      timeline: [], compose: true,
      gaze: [{ t0: 0, dur: 4, target: 'player' }], emotion: ['thinking', 0.6],
    }),
  },
  {
    id: 'question',
    match: /[?？]|什么|怎么|为什么|哪/,
    make: () => ({
      intent: '被问到不确定的事，先想一下',
      want: ['认真考虑', '不确定'],
      text: '让我想想……',
      timeline: [
        { t0: 0.0, dur: 1.4, ch: 'head', sem: 'look_up', amp: 'small' },
        { t0: 1.5, dur: 0.9, ch: 'head', sem: 'tilt_right', amp: 'small' },
      ],
      gaze: [{ t0: 0.0, dur: 1.4, target: 'up' }],
      emotion: ['thinking', 0.8],
    }),
  },
];

const FALLBACK = [
  {
    intent: '没抓到重点，先听',
    want: ['专注', '不多话'],
    text: '嗯，我在听。',
    timeline: [{ t0: 0.0, dur: 0.45, ch: 'head', sem: 'nod', amp: 'small' }],
    gaze: [{ t0: 0.0, dur: 1.6, target: 'player' }],
    emotion: ['relaxed', 0.5],
  },
  {
    intent: '对方说了什么，但没完全接收到',
    want: ['困惑'],
    text: '……你想说什么？',
    timeline: [
      { t0: 0.0, dur: 0.9, ch: 'head', sem: 'tilt_left', amp: 'medium' },
      { t0: 0.95, dur: 0.9, ch: 'shoulders', sem: 'shrug', amp: 'small' },
    ],
    gaze: [{ t0: 0.0, dur: 1.5, target: 'player' }],
    emotion: ['confused', 0.7],
  },
  {
    intent: '敷衍一下',
    want: ['敷衍', '不投入'],
    text: '行吧。',
    timeline: [
      { t0: 0.0, dur: 0.55, ch: 'head', sem: 'nod', amp: 'small' },
      { t0: 0.65, dur: 1.2, ch: 'head', sem: 'look_away', amp: 'small' },
    ],
    gaze: [{ t0: 0.0, dur: 1.2, target: 'away' }],
    emotion: ['tired', 0.55],
  },
];

/**
 * S3.5：把本轮断句窗口里看见的动作，和这句话一起回应。
 *
 * 三条硬规矩：
 *  · gaze 全程 'player'。S3 踩过一次：`gaze:'away'` 会被 rig.apply 当成
 *    头颈跟踪目标，把头拨走后「视野跟着头走」会把玩家推出检测锥。
 *  · 动作只走 head + arm_r / head + shoulders，错开 t0，不撞通道。
 *  · 没看清一律疑问句 + 不点名或带「好像」，不比感知更确定。
 */
function fuse(choice, gesture, playerText) {
  if (!gesture || gesture.reason !== 'ok' || !gesture.sem || gesture.sem === 'none') return choice;

  const cn = ACTION_CN[gesture.sem] ?? null;
  const vague = gesture.certainty === 'glimpsed'
    || gesture.ambiguous
    || (gesture.conf ?? 0) < 0.55;
  const farewell = !vague && gesture.sem === 'wave' && !/别走|不走|不说再见|不用|不要/.test(playerText) && /再见|拜拜|走了|下次聊|晚安/.test(playerText);

  let lines;
  let acts;
  let emo;
  let want;
  let intent;

  if (farewell) {
    lines = ['嗯，拜拜。', '走啦？下次聊！'];
    acts = [
      { t0: 0.0, dur: 1.2, ch: 'arm_r', sem: 'wave', amp: 'medium' },
      { t0: 0.2, dur: 0.8, ch: 'head', sem: 'nod', amp: 'small' },
    ];
    emo = ['relaxed', 0.5];
    want = ['注意到对方在道别', '回应那个挥手'];
    intent = '台词在道别，同时也真的看见对方挥了手，回挥一下';
  } else if (vague) {
    lines = cn && !gesture.ambiguous && (gesture.conf ?? 0) >= 0.55
      ? ['……刚才是比划了一下？没瞧清。', `好像在${cn}？我不太确定。`]
      : ['……刚那边动了一下？没瞧清，不敢认。', '你是不是比划了什么？我没看明白。'];
    acts = [
      { t0: 0.0, dur: 0.7, ch: 'head', sem: 'tilt_left', amp: 'medium' },
      { t0: 0.85, dur: 0.9, ch: 'shoulders', sem: 'shrug', amp: 'small' },
    ];
    emo = ['thinking', 0.65];
    want = ['瞥到一点动静', '没把握，先问一句'];
    intent = '说话的同时好像有动作，但没看清，用疑问句确认';
  } else {
    if (gesture.sem !== 'wave' || /别走|不走|不说再见/.test(playerText)) return choice;
    lines = [choice.text];
    acts = [
      { t0: 0, dur: 1.2, ch: 'arm_r', sem: 'wave', amp: 'small' },
      { t0: 0.3, dur: 0.55, ch: 'head', sem: 'nod', amp: 'small' },
    ];
    emo = ['relaxed', 0.6];
    want = ['注意到对方说话时的动作', '把两件事一起回应'];
    intent = '台词和同时看见的动作属于同一轮，连着一起回应';
  }

  return {
    intent,
    want,
    text: pick(lines),
    timeline: acts,
    // 不写 'away'：见上方注释
    gaze: [{ t0: 0.0, dur: 1.8, target: 'player' }],
    emotion: emo,
  };
}

/**
 * S6：她这一刻能不能看见你。
 *
 * 只在**不正常的处境**下改台词：面对面（clear / close）一个字不改 ——
 * 那正是 A/B 的对照，也是绝大多数回合的默认情形，改了等于全是噪声。
 *
 * 规矩和 LLM 那侧一致：看不见就承认看不见，不假装看见；
 * 余光/被挡只能用疑问或含糊，不点名具体动作。
 * gaze 仍然全程 'player'（见 fuse() 上方那段踩坑记录）。
 */
function reactToPresence(choice, presence) {
  if (!presence) return choice;

  const t = presence.tier;
  if (t === 'clear' || t === 'close') return choice;

  const table = {
    absent: presence.heard
      ? {
          lines: ['你别在我背后说话，我看不见你。', '……你在哪儿说话？我这边没看见人。'],
          want: ['知道有人在说话', '但看不见人'],
          intent: '听得见声音、看不见人，先承认这一点',
          acts: [
            { t0: 0.0, dur: 0.8, ch: 'head', sem: 'tilt_left', amp: 'medium' },
            { t0: 0.9, dur: 0.8, ch: 'shoulders', sem: 'shrug', amp: 'small' },
          ],
          emo: ['thinking', 0.6],
        }
      : {
          lines: ['……谁？我没看见人。', '有人吗？我这边什么都看不见。'],
          want: ['不确定有没有人', '先问一句'],
          intent: '既看不见也听不真切，只能先确认对方在不在',
          acts: [
            { t0: 0.0, dur: 0.9, ch: 'head', sem: 'look_away', amp: 'small' },
            { t0: 0.95, dur: 0.7, ch: 'head', sem: 'tilt_right', amp: 'small' },
          ],
          emo: ['skeptical', 0.5],
        },
    peripheral: {
      lines: ['你在我边上吧？我只瞥见个影子。', '余光里好像有人……是你？'],
      want: ['察觉旁边有人', '但没看清'],
      intent: '只在余光里扫到，不敢确认，用疑问句',
      acts: [
        { t0: 0.0, dur: 0.8, ch: 'head', sem: 'tilt_left', amp: 'small' },
        { t0: 0.85, dur: 0.9, ch: 'shoulders', sem: 'shrug', amp: 'small' },
      ],
      emo: ['thinking', 0.55],
    },
    occluded: {
      lines: ['你那边被什么挡住了吧，我看不见你。', '……中间挡了个东西，我看不到你。'],
      want: ['知道那边有人', '但视线被挡'],
      intent: '位置大概知道，视线被挡住，说清楚看不见',
      acts: [
        { t0: 0.0, dur: 0.7, ch: 'head', sem: 'tilt_right', amp: 'small' },
        { t0: 0.75, dur: 0.6, ch: 'head', sem: 'nod', amp: 'small' },
      ],
      emo: ['worried', 0.45],
    },
    partial: {
      lines: ['我看见你了，不过只看得见一半。', '你挡着了？我只看到你半边身子。'],
      want: ['看见了一部分', '说不清全貌'],
      intent: '看得见但被挡了一半，把这件事说出来',
      acts: [
        { t0: 0.0, dur: 0.8, ch: 'head', sem: 'tilt_left', amp: 'small' },
        { t0: 0.85, dur: 0.8, ch: 'shoulders', sem: 'shrug', amp: 'small' },
      ],
      emo: ['thinking', 0.5],
    },
    far: {
      lines: ['太远了，我看不清你。', '你站那么远，我瞧不清。'],
      want: ['知道有人', '但距离太远'],
      intent: '距离太远，先说明看不清',
      acts: [
        { t0: 0.0, dur: 0.7, ch: 'head', sem: 'look_up', amp: 'small' },
        { t0: 0.75, dur: 0.8, ch: 'head', sem: 'tilt_right', amp: 'small' },
      ],
      emo: ['skeptical', 0.45],
    },
  };

  const row = table[t];
  if (!row) return choice;
  return {
    ...choice,
    text: pick(row.lines),
    want: row.want,
    intent: row.intent,
    timeline: row.acts,
    emotion: row.emo,
  };
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/** 保留 3 位小数，避免 0.055999999999999994 这种浮点噪声进到 JSON 里 */
function round(v) {
  return Math.round(v * 1000) / 1000;
}

/**
 * 生成一个计划。
 * @param {string} playerText
 * @param {number} turnId
 * @param {object|null} [gesture] S3.5 本轮断句窗口的离散动作结论。
 *        不传 / null 时 fuse() 原样返回，行为与 S3 之前完全一致。
 * @param {object|null} [presence] 此刻的方位与可见性（perceive/presence.js）。
 *        不传 / null 时 reactToPresence() 原样返回，行为与加它之前完全一致。
 */
export async function think(playerText, turnId, gesture, presence, cue, immediate=false) {
  const t0 = performance.now();

  const rule = RULES.find((r) => r.match.test(playerText));
  let choice = rule ? rule.make() : pick(FALLBACK);
  if (cue) {
    const { meaning, line, sem, ch, emotion, close } = cue;
    const timeline = [{ t0: 0, dur: ch === 'head' ? 0.7 : 1.1, ch, sem,
      amp: close || ch === 'head' ? 'small' : 'medium' }];
    if (ch !== 'head') timeline.push({ t0: 0.25, dur: 0.6, ch: 'head', sem: 'nod', amp: 'small' });
    choice = { intent: '结合动作与话题回应' + meaning, want: [meaning], text: line,
      timeline, emotion: [emotion, 0.55], gaze: [{ t0: 0, dur: 1.8, target: 'player' }] };
  } else choice = fuse(choice, gesture, playerText);
  choice = reactToPresence(choice, presence);
  const [emotion, intensity] = choice.emotion;

  const plan = {
    turn_id: turnId,
    intent: choice.intent,
    self_check: { want_to_convey: choice.want },
    utterance: {
      text: choice.text,
      mind: offlineMind(emotion, intensity, choice.intent),
      prosody: {
        rate: round(0.94 + intensity * 0.1),
        pitch_shift: round((intensity - 0.5) * 0.16),
        volume: 0.88,
      },
    },
    timeline: choice.timeline,
    gaze: choice.gaze,
    expression: [{ t0: 0.0, dur: 1.8, emotion, intensity }],
  };

  if (choice.compose && !choice.timeline.length) {
    plan.body = phrasePoses(choice.text, { rate: plan.utterance.prosody.rate });
  }

  // 模拟一点思考延迟，让 UI 时序更接近真实
  if(!immediate)await new Promise((r) => setTimeout(r, 180 + Math.random() * 220));

  return {
    raw: JSON.stringify(plan),
    plan,
    latencyMs: Math.round(performance.now() - t0),
  };
}

export const meta = {
  id: 'mock',
  label: '规则大脑（无需 key）',
  needsKey: false,
};
