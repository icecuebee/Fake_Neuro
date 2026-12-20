import { MIND_NAMES, validateMind } from '../plan/mind.js';

// 本地只判断新信息的分量，具体感受和意图仍由模型提出。
// 使用的是识别通过的动作，绝不读取语C备注或按键。
export function appraisal(text, signs, cue, boundary) {
  const compact = text.replace(/[\s\p{P}]/gu,'');
  if (boundary || /拒绝|别碰|不愿意|住手|不舒服|不安全|不要再/.test(compact)) return 'boundary';
  if (/不一致|顾虑|犹豫|未必同意|需要确认/.test(cue?.meaning ?? '') ||
      signs.includes('nod') && signs.includes('shake')) return 'conflict';
  if (/对不起|抱歉|我错了|你误会|因为|其实|我保证|我害怕|我难过|出事|受伤|分手|我喜欢你|我讨厌|救命/.test(compact)) return 'disclosure';
  if (/^(嗯+|哦+|好+|行|可以|同意|知道了|明白了|收到|是|是的|对|谢谢|没问题|当然|没事|随便|再见)[的啊呀吧啦呢哦嘛]*$/.test(compact)
      && signs.every(s=>['nod','wave','thumbs_up'].includes(s))) return 'ack';
  return 'conversation';
}

const tendencies = {
  guarded:'你仍在保护自己的边界。可以接受提议，同时保留一点判断空间。反应收小，视线或短暂停顿常已足够。没有新依据不要主动示好、亲近或挑衅。',
  eager:'你有想继续了解或参与的冲动。愿意接续话题，语气可以亮起来，身体可以稍向对方打开。遇到疑问也愿意给对方留余地。',
  excited:'兴奋让你更想分享。留出对方回应的空隙，主动作只取最有意义的一次。',
  hesitant:'先停一拍再回应，允许试探或留白，不必急着下结论。',
  nervous:'暂时紧绷，可能有所顾虑，表达可以短而谨慎。',
  caring:'关注对方此刻的需要，先给对方说下去的空间。',
  tired:'精力有限，回答简短，避免连续大动作。',
  shy:'有接近的意愿但表达含蓄，容许目光短暂停留或移开。',
  firm:'态度明确，简明地表达立场，一次清晰的强调即可。',
  calm:'自然从容，不必把简单回应演成情绪转折。',
};
const signals = {
  ack:'这句只增加了少量信息。保留原有感受，强度可以变化。达成共识与建立信任是两件事。',
  conflict:'对方的意愿尚不清楚。先温和确认或给对方改口的空间，不要敲定。把疑问落在事情或意愿上，不说出对方做过的动作，不替对方命名情绪。',
  boundary:'优先尊重对方表达的界限，允许马上收手、停顿或改变立场。',
  disclosure:'出现了新的事实或情感信息。根据它和上文的关系决定心态是否变化。',
  conversation:'衡量新增信息的分量，只有确实触动你时才转变态度。',
};

export function continuityPrompt(c) {
  const prior=c.mood;
  const guide=prior && prior.intensity>=0.35 ? tendencies[prior.state] : tendencies.calm;
  return [
    '## 从上一刻接着演',
    guide, signals[c.signal],
    '先决定此刻要不要表态，再选择行为。如果去掉手势意思也很清楚，用 none 配合表情或目光即可。面对看不见的人不要靠手势传递必要信息。避免机械重复上一动作。',
    '接住对方刚刚表达的意思即可。不要凭空补出以往的失约、坏习惯、动机或共同经历。避免无端提醒、指责、反问和套用同一句调侃。不要在对白里复述观测报告。',
    'utterance.mind.state 表示开口时的真实心态。普通回应延续原心态；有实质变化才换。只有说话途中真的改变才写 to 和 pivot，pivot 必须逐字出现在这句原话里。',
    'mind.state 和 to 只允许 '+Object.keys(MIND_NAMES).join(' / ')+'。表情名称只填在 expression 里。动作、脸和语气共同传达意图。',
  ].join('\n');
}

// 每次只从已演到的时刻求一次结果。纯函数供早播和正式播放共用。
export function continueMind(context, raw, text) {
  const prior=validateMind(context.mood,text);
  const proposal=validateMind(raw,text);
  const trace={signal:context.signal, proposed:proposal, rawState:typeof raw?.state==='string'?raw.state.slice(0,40):null};
  const result=(mind,rule)=>({...trace,mind,rule});
  if (!proposal) return result(prior,prior?'restore':'absent');
  if (!prior || !prior.intensity) return result(proposal,'initial');
  const signal=context.signal;
  const changing=prior.state!==proposal.state;
  const round=n=>Math.round(n*100)/100;
  // 微弱的社交信号可慢慢消解强烈心态，连续多轮后允许真正转向。
  if (signal==='ack' && prior.intensity>=0.5 && (changing || proposal.to)) {
    return result({state:prior.state,intensity:round(prior.intensity*0.78)},'ease');
  }
  // 出现直接边界、言行冲突、袒露新信息时不延迟变化。
  if (changing && signal==='conversation' && prior.intensity>=0.75 &&
      (prior.state==='guarded' && ['eager','excited'].includes(proposal.state) ||
       prior.state==='excited' && proposal.state==='tired')) {
    return result({state:prior.state,intensity:round(prior.intensity*0.7)},'ease');
  }
  if (changing || ['boundary','disclosure','conflict'].includes(signal)) return result(proposal,'respond');
  const inertia=signal==='ack'?0.68:0.32;
  const intensity=round(inertia*prior.intensity+(1-inertia)*proposal.intensity);
  return result({...proposal,intensity},'blend');
}
