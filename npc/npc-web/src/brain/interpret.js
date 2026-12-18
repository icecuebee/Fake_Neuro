import { PERCEPTION } from '../perceive/config.js';
import { TURN_WINDOW } from '../perceive/turnWindow.js';

// 动作来源只有感知结果。给模型的是可质疑的解释，离线模式才使用示例台词。
export function reliableGesture(g, presence) {
  return g?.reason === 'ok' && g.certainty === 'observed' && !g.ambiguous &&
    g.conf >= TURN_WINDOW.uncertainBelow && g.seenRatio >= TURN_WINDOW.seenRatioBelow &&
    presence?.tier === 'clear' && presence.seen !== false;
}

export function interpret(text, g, presence, previous = '') {
  if (!reliableGesture(g, presence)) return null;

  const reply = text.trim().replace(/[啦啊吧呀。！!，,～~ ]+$/u, '');
  const short = /^(嗯+|好|行|好哒|好的|那好|就这样|那就这样|可以|对)$/.test(reply);
  const prev = typeof previous === 'string' ? previous : previous?.playerText ?? '';
  const question = typeof previous === 'object' ? previous?.herText ?? '' : '';
  const topic = short ? prev : text;
  const close = Number.isFinite(presence.distance) && presence.distance <= PERCEPTION.approachDist;
  const cue = (meaning, line, sem = 'nod', ch = 'head', emotion = 'relaxed') => ({
    hint: '可能是' + meaning + '，仅作参考。' +
      (/确认|顾虑|犹豫|有所认同/.test(meaning)
        ? '用一个简短问题确认对方的想法。别复述点头、摇头等动作，别替对方下结论。' : '') +
      (close ? '距离近，动作收小。' : '让动作重音贴合回应的关键词。'),
    meaning, line, sem, ch, emotion, close,
  });
  const clarify = (meaning, line) => cue(meaning, line, 'tilt_left', 'head', 'thinking');
  const sequence = g.sequence?.length ? g.sequence : [g.sem];
  const last = sequence.at(-1);
  const negative = !/不是不|并非不|没有不/.test(reply) && /不同意|不行|不赞成|不愿意|不可以|不想|不喜欢|拒绝|别继续|别靠近|不用了|不要了|算了|^不了|^不用$|^不要$/.test(reply);
  const positive = /^(?:好[，, ]*)?(我)?(同意|没问题|可以|愿意|好|好的|行|当然可以|赞成|没事|没关系|没意见|我没事)$/.test(reply);

  // 明确的语言边界优先，不能拿一个点头或笑脸抵消。
  if (/别靠近|离我远|退后|太近了|保持距离/.test(reply))
    return cue('需要一点空间', '好，我给你留点空间。', 'lean_back', 'torso');
  if (negative && sequence.includes('nod'))
    return clarify('点头表示听到了，未必同意', '我明白你不同意了。要说说顾虑吗？');
  if (negative && last === 'wave') return cue('婉拒', '好，那就先放一放。');
  if (negative && last === 'shake') return cue('明确拒绝', '好，先不继续了。');
  if (negative && /^(我)?(不行|不喜欢|不同意|不赞成|不愿意|不可以|不想|拒绝|别继续|不用了|不要了|算了|不了|不用|不要)$/.test(reply))
    return cue('表达不同意见', '我听到了，先按你的意思来。');

  const signs = sequence.filter(s => s === 'nod' || s === 'shake');
  if (new Set(signs).size > 1) return clarify(
    signs.at(-1) === 'shake' ? '先认可又有顾虑' : '先犹豫后有所认同',
    '你是有一部分赞同，另一部分还没想好吗？');
  if (last === 'shake' && positive)
    return clarify('言语和动作不一致，需要确认', '先不急着定。你还有什么顾虑吗？');
  if (sequence.includes('wave') && !/别走|不走|不回去|不说再见/.test(topic)) {
    if (/再见|拜拜|我先走|我得走|下次聊|晚安|回头见/.test(topic))
      return cue('道别', '拜拜，回头聊！', 'wave', 'arm_r');
    if (/你好|嗨|哈喽|我来了|早上好|好久不见/.test(topic))
      return cue('招呼', '嗨，今天怎么样？', 'wave', 'arm_r');
  }
  if (last === 'nod' && (short || positive)) {
    if (/要不要|可以吗|好吗|行吗|一起|继续/.test(question))
      return cue('回应上一句提议', '好，那就按刚才说的来。');
    return cue('表示听到了或认同', '嗯，我在听。');
  }
  if (last === 'shake' && /还好|没事|真的|确定/.test(text))
    return clarify('有些犹豫', '你要是还没想好，我们可以等等。');
  if (last === 'shrug' && /怎么选|哪个|去哪|怎么办|拿不准|不知道|随便|都行/.test(topic))
    return cue('拿不定主意', '要不要一起把选项捋一捋？', 'palm_up', 'arms', 'thinking');
  if (last === 'raise_hand' && /问|发言|我来说|我来答|等一下|等会/.test(text))
    return cue('想接话', '嗯，你说，我听着。', 'palm_up', 'arms');
  if (!negative && last === 'thumbs_up' && /方案|设计|作品|改稿|成品|很棒|不错|喜欢/.test(topic))
    return clarify('对作品的积极反馈', '你最喜欢哪一处？');
  if (last === 'palm_up' && /怎么办|怎么选|哪个|为什么|怎么会|都行|随便|不知道/.test(text))
    return clarify('在征询意见或表示困惑', '我们先看看，你最在意的是哪一点？');
  if (last === 'hand_chest' && /谢谢|感谢|多亏|真的很感激/.test(text))
    return cue('郑重致谢', '不用客气，能帮上忙我也很开心。', 'nod', 'head', 'happy');
  if (last === 'hand_chest' && /我来|保证|相信我|交给我|我负责/.test(text))
    return cue('主动承担', '好，交给你了。需要帮忙就叫我。');
  if (last === 'lean_forward' && /然后|接着|继续|细节|具体|后来|再讲|再说/.test(text))
    return cue('想听下文', '好，我接着刚才的地方讲。', 'lean_forward', 'torso', 'thinking');
  if (last === 'lean_back' && /还好|没事|没关系|可以|都行|随便|等等/.test(text))
    return clarify('可能想缓一缓', '我们要不要先停一下？');
  return null;
}
