import { playerGestureDuration } from '../compile/playerGesture.js';

// v1 没有连续关节。只在玩家侧将白名单标签转成已有动作，NPC 仍从骨骼判断。
const poses = new Map([
  ['右手挥手', 'wave'], ['挥手', 'wave'], ['左手挥手', 'wave_left'],
  ['点头', 'nod'], ['摇头', 'shake'], ['耸肩', 'shrug'], ['举右手', 'raise_hand'],
  ['右手举手', 'raise_hand'], ['竖拇指', 'thumbs_up'], ['双手比心', 'hands_clasp'],
]);

export function toPlayerLine(event) {
  if (event.version !== 1 || !['text', 'voice', 'motion'].includes(event.kind) ||
      !Array.isArray(event.actions) || typeof event.utterance !== 'string') return null;
  const text = event.kind === 'motion' ? '' : event.utterance;
  const actions = [];
  for (const label of event.actions) {
    const token = poses.get(label);
    if (!token || actions.some(a => a.token === token)) continue;
    actions.push({ token, label: token === 'hands_clasp' ? '双手合拢（比心近似）' : label,
      offset: 0, duration: playerGestureDuration(token), delay: 0 });
    if (actions.length === 3) break;
  }
  return text.trim() || actions.length ? { text, actions } : null;
}

export function createInbox() {
  let session = null, after = 0, missed = 0, skipped = 0;
  const queue = [];
  return {
    get path() { return session === null ? '/health' : '/events?after=' + after; },
    get pending() { return queue.length; },
    get hasSpeech() { return queue.some(e=>e.line.text.trim()); },
    get missed() { return missed; },
    get skipped() { return skipped; },
    take() { return queue.shift(); },
    ingest(batch) {
      if (batch.version !== 1 || typeof batch.session !== 'string' || !batch.session ||
          !Number.isSafeInteger(batch.latest) || !Number.isSafeInteger(batch.oldest) ||
          batch.latest < 0 || batch.oldest < 1 || batch.oldest > batch.latest + 1) throw Error('invalid v1');
      if (session === null) {
        session = batch.session;
        after = batch.latest;
        return;
      }
      if (batch.session !== session) {
        session = batch.session;
        after = 0;
        skipped += queue.length;
        queue.length = 0;
        return; // 上次请求带的是旧会话游标，按新会话从零重读。
      }
      if (!Array.isArray(batch.events)) throw Error('invalid events');
      if (after < batch.oldest - 1) {
        missed += batch.oldest - 1 - after;
        after = batch.oldest - 1;
      }
      for (const e of batch.events) {
        if (queue.length >= 16) break; // 暂停推进，余下的留给下一次拉取。
        if (e?.session !== session || !Number.isSafeInteger(e.id) || e.id <= after || e.id > batch.latest) continue;
        // 未识别的纯动作也要确认单轮结束，不能让外层一直等待。
        const once = e.oneShot === true && e.version === 1;
        const line = toPlayerLine(e) ?? (once && e.kind === 'motion' && Array.isArray(e.actions)
          ? {text:'', actions:[]} : null);
        if (line && once) line.ticket = e.session + '/' + e.id;
        if (line) queue.push({ line, kind: e.kind, id: e.id });
        else skipped++;
        after = e.id;
      }
    },
  };
}
