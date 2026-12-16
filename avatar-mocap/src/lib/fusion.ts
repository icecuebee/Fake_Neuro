export type Segment = { start: number; end: number; action: string };
export type Speech = {
  duration: number;
  pitch: number | null;
  level: number | null;
  rate: number | null;
  tail: string;
  pauses: { start: number; end: number }[];
  words: {
    word: string;
    start: number;
    end: number;
    stress: boolean;
    hz: number | null;
    db: number | null;
  }[];
  curve: { ms: number; hz: number | null; db: number }[];
};
export class MotionTrack {
  private spans: Segment[] = [];
  private current = new Map<string, Segment>();
  sample(ms: number, actions: string[]) {
    for (const [key, item] of this.current) {
      if (!actions.includes(key) || ms - item.end > 300) this.current.delete(key);
    }
    for (const action of new Set(actions)) {
      const prior = this.current.get(action);
      if (prior) prior.end = ms;
      else {
        const span = { start: ms, end: ms, action };
        this.current.set(action, span);
        this.spans.push(span);
      }
    }
  }
  finish(ms: number) {
    return this.spans
      .map((s) => ({ ...s, end: Math.min(ms, s.end + 85) }))
      .filter((s) => s.end - s.start >= 110);
  }
}
export function repeats(text: string) {
  const clean = text.replace(/[，。！？、\s,.!?]/gu, "");
  return [...clean.matchAll(/(.{1,10}?)\1+/gu)]
    .map((m) => ({ phrase: m[1], count: m[0].length / m[1].length }))
    .filter(
      (r) => r.phrase.length > 1 || r.count >= 3 || /^(对|好|不|是|等|别|停|我)$/.test(r.phrase),
    );
}
export function align(speech: Speech | null, spans: Segment[]) {
  const words = speech?.words ?? [];
  const timeline = words.map((w) => ({
    ...w,
    actions: [
      ...new Set(spans.filter((s) => s.end > w.start && s.start < w.end).map((s) => s.action)),
    ],
  }));
  const actions = [
    ...new Set(timeline.length ? timeline.flatMap((w) => w.actions) : spans.map((s) => s.action)),
  ];
  return { timeline, actions };
}
export function interpret(
  text: string,
  actions: string[],
  speech: Speech | null,
  intent: string | null,
) {
  const motion = actions.join("，");
  const has = (r: RegExp) => r.test(motion);
  const denial = /不行|不要|不同意|不可以|不是|没同意|别了|拒绝/.test(text);
  const yes = /^(好[的啊呀吧]?|可以|我同意|行|没问题|对)[。！!]*$/.test(text);
  if ((yes && has(/摇头|比叉/)) || (denial && has(/点头/)))
    return "话语和动作方向不一致，建议先向玩家确认";
  if (denial && !/[吗么？?]/.test(text)) return "可能在拒绝或否定";
  if (has(/点头/) && has(/摇头/)) return "先后出现点头和摇头，含义需要确认";
  if (
    (intent === "请求确认" || /[吗么？?]|真的吗|是吗/.test(text)) &&
    (has(/瞪眼|挑眉|歪头/) || speech?.tail === "上扬")
  )
    return "可能带着疑问向对方确认";
  if (has(/挥手/) && /再见|拜拜|回头见/.test(text)) return "可能在挥手告别";
  if (has(/挥手/) && /你好|嗨|早上好/.test(text)) return "可能在打招呼";
  if (has(/瞪眼/) && /哇|天哪|天呐|没想到/.test(text)) return "可能在表达惊讶";
  if (intent) return "可能在" + intent;
  if (!text && has(/竖起大拇指/)) return "可能在表示赞赏";
  if (!text && has(/双手比心/)) return "可能在表达友好";
  if (!text && has(/比叉/)) return "可能在表示拒绝或停止";
  return "";
}
// Keep the observation and the tentative reading separate for NPC clients.
function explain(
  text: string,
  actions: string[],
  speech: Speech | null,
  spans: Segment[],
  intent: string | null,
) {
  const { timeline } = align(speech, spans);
  const has = (r: RegExp) => actions.some((a) => r.test(a));
  const meaningful = (a: string) => !/嘴唇微张|张开嘴|张大嘴|闭着双眼/.test(a);
  const evidence: string[] = [];
  const visible = actions.filter(meaningful);
  const pairs = timeline.filter((w) => w.actions.some(meaningful));
  const seen = new Set<string>();
  for (const w of pairs) {
    const fresh = w.actions.filter((a) => meaningful(a) && !seen.has(a));
    if (!fresh.length) continue;
    fresh.forEach((a) => seen.add(a));
    evidence.push("说到「" + w.word + "」时" + fresh.slice(0, 3).join("、"));
    if (evidence.length === 2) break;
  }
  if (!pairs.length && visible.length)
    evidence.push((text ? "输入时" : "玩家") + visible.slice(0, 3).join("、"));
  if (speech?.tail === "上扬") evidence.push("句尾音高上扬");
  const pause = speech?.pauses.slice().sort((a, b) => b.end - b.start - (a.end - a.start))[0];
  if (pause) {
    const before = timeline.filter((w) => w.end <= pause.start).at(-1);
    evidence.push(
      (before ? "在「" + before.word + "」后" : "中途") +
        "停顿了" +
        ((pause.end - pause.start) / 1000).toFixed(1) +
        "秒",
    );
  }
  const repeat = repeats(text)[0];
  if (repeat) evidence.push("连续出现" + repeat.count + "次「" + repeat.phrase + "」");
  if (!speech && text && !repeat)
    evidence.unshift("玩家输入「" + text.slice(0, 36) + (text.length > 36 ? "…" : "") + "」");
  const stressed = timeline.find((w) => w.stress);
  if (stressed) evidence.push("「" + stressed.word + "」听起来较重");
  let reading = interpret(text, actions, speech, intent);
  const query = /[吗么？?]|真的吗|确定|是不是|怎么|为什么|能不能|可不可以/.test(text);
  const question = intent === "请求确认" || query;
  if (has(/点头/) && has(/摇头/)) {
    const turns = spans.filter((s) => /点头|摇头/.test(s.action));
    const first = turns[0],
      last = turns.at(-1);
    reading =
      first && last && first.action !== last.action && first.end <= last.start
        ? "玩家先" +
          first.action +
          "再" +
          last.action +
          "，可能在修正先前的回应，也可能是在回应不同内容。需要确认最后的选择"
        : "点头和摇头的信号都有出现，暂时无法确定玩家是否同意";
  } else if (/不一致/.test(reading) && !query) {
    reading = "口头回答与动作不一致。可能是在改口，也可能是在回应不同的事，先确认玩家是否愿意继续";
  } else if (/陪陪我|陪我聊|陪我一会/.test(text) || intent === "希望对方陪伴") {
    reading = "玩家可能希望有人陪着，想让这轮交流继续下去";
  } else if (/一起去|一起玩|要不要一起/.test(text) || intent === "邀请对方一起行动") {
    reading = "玩家可能在发出邀请，等对方表态愿不愿意一起行动";
  } else if (/帮我|帮帮我|教教我/.test(text) || intent === "请求帮助") {
    reading = "玩家可能希望得到具体帮助，可以先确认卡在哪一步";
  } else if (/能不能|可不可以|可以吗|行不行|能否/.test(text)) {
    reading = "玩家可能在询问这件事是否可行，希望得到明确的答复";
  } else if (
    /为什么|怎么回事|没听懂|什么意思|再说一遍/.test(text) ||
    intent === "没听清或需要解释"
  ) {
    reading = has(/皱眉|歪头/)
      ? "玩家可能对刚才的内容有疑惑，希望换一种说法解释"
      : "玩家可能希望对方重述或解释刚才的内容";
  } else if (/等一[下会]|稍等|先别|停一下/.test(text) || intent === "请求等待") {
    reading = repeat
      ? "玩家可能在强调先暂停，等他补充完再继续"
      : "玩家可能需要一点时间，希望对方先暂停";
  } else if (question) {
    reading =
      has(/瞪眼|挑眉/) && /真的|确定|是吗|不会吧/.test(text)
        ? "玩家可能对刚才的信息感到意外，带着疑问再次确认。仅凭这个反应还不能认定玩家在反对"
        : has(/皱眉|歪头|摇头/)
          ? "玩家可能对这件事仍有疑问，希望得到更具体的解释"
          : "玩家可能带着疑问在确认信息，希望听到明确的回答";
  } else if (/再见|拜拜|回头见/.test(text) || intent === "告别") {
    reading = has(/挥手/)
      ? "告别用语和挥手相互呼应，玩家可能想结束这轮对话"
      : "玩家可能在告别，准备结束这轮对话";
  } else if (/^(你好|嗨|早上好|哈喽)$/.test(text) || intent === "打招呼") {
    reading = has(/微笑|咧嘴笑|挥手/)
      ? "玩家可能在友好地打招呼，等待对方回应"
      : "玩家可能想开启一轮对话";
  } else if (/厉害|真棒|太棒|做得好/.test(text) || intent === "表达赞赏") {
    reading = has(/摇头|皱眉|比叉/)
      ? "话里有赞美的意思，但同时出现了不同方向的动作。可能是在开玩笑，也可能另有所指，无法据此断定是反话"
      : "玩家可能在肯定对方刚才的表现";
  } else if (/^(好吧|行吧|可以吧|嗯好)$/.test(text) && (pause || has(/皱眉|撅嘴/))) {
    reading = "玩家口头上倾向接受，但可能还有顾虑。可以给玩家补充条件的机会";
  } else if (has(/点头/) && /^(好|好的|可以|同意|没问题|行)$/.test(text)) {
    reading = "点头与口头答复一致，玩家可能同意刚才的提议";
  } else if (intent === "普通陈述") {
    reading = "玩家在分享信息，暂时没有明确的请求";
  } else if (!reading && repeat) {
    reading = "玩家可能在强调反复出现的内容，也可能只是说话时的重复";
  } else if (!reading && text) {
    reading = "这句话没有明确指向请求、同意或拒绝。还需要结合上一轮对话判断";
  }
  return { reading, evidence };
}
export function summarize(
  text: string,
  actions: string[],
  speech: Speech | null,
  spans: Segment[],
  model: string,
  intent: string | null,
) {
  const { timeline } = align(speech, spans);
  const { reading, evidence } = explain(text, actions, speech, spans, intent);
  const repeated = repeats(text);
  const emphasis = speech?.words.filter((w) => w.stress).map((w) => w.word) ?? [];
  const cues: string[] = [];
  if (speech && ["上扬", "下降"].includes(speech.tail)) cues.push("尾音" + speech.tail);
  if (speech?.pauses.length) cues.push("中途停顿" + speech.pauses.length + "次");
  for (const r of repeated.slice(0, 2)) cues.push("重复「" + r.phrase + "」" + r.count + "次");
  if (emphasis.length) cues.push("可能重读「" + emphasis.slice(0, 3).join("、") + "」");
  return {
    model,
    speech,
    timeline,
    spans,
    repeated,
    cues,
    interpretation: reading,
    evidence,
  };
}
export type Analysis = ReturnType<typeof summarize>;
export async function understand(
  text: string,
  actions: string[],
  speech: Speech | null,
  spans: Segment[],
) {
  const cues = [...actions.filter((a) => !/嘴唇微张|张开嘴/.test(a))];
  if (speech?.tail === "上扬") cues.push("尾音上扬");
  if (speech?.pauses.length) cues.push("停顿");
  if (repeats(text).length) cues.push("重复");
  if (speech?.words.some((w) => w.stress)) cues.push("重读");
  try {
    const res = await fetch("/local-meaning", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.slice(0, 96), cues: cues.join("，") }),
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const result = await res.json();
      return summarize(text, actions, speech, spans, result.model, result.intent);
    }
  } catch {
    /* Local rules remain available without model files. */
  }
  return summarize(text, actions, speech, spans, "本地规则", null);
}
