// 离线试演和流式等待期间的局部动作。按每个分句的重音构造目标，不查动作库。
import { estimateSpeechMs } from '../compile/visemes.js';

const amount = x => Math.round(Math.min(1, Math.max(-1, x)) * 100) / 100;
export function phrasePoses(text, { energy = 0.65, hand = 'right', rate = 1, preview = false } = {}) {
  const beats = [];
  const clauses = text.matchAll(/[^，。！？；、…,.!?;\n]+[，。！？；、…,.!?;\n]*/gu);
  for (const match of clauses) {
    const phrase = match[0];
    const words = phrase.match(/[\p{L}\p{N}]+/gu);
    if (!words) continue;
    const word = words.at(-1);
    const accent = Array.from(word).slice(-2).join('');
    const offset = match.index;
    const start = offset + phrase.lastIndexOf(accent);
    const at = start > 0 ? estimateSpeechMs(text.slice(0, start), rate) / 1000 : 0;
    const ask = /[？?]|吗|哪|怎么|要不要/.test(phrase);
    const shy = /算了|不要|害怕|有点|不太|抱歉|对不起/.test(phrase);
    const emphatic = /[！!]|一定|真的|特别|非常/.test(phrase);
    const side = /左边|左手/.test(phrase) ? -1 : /右边|右手/.test(phrase) ? 1
      : (hand === 'left' ? -1 : 1) * (beats.length % 2 ? -1 : 1);
    const effort = Math.min(1, energy * (shy ? 0.58 : emphatic ? 1.32 : 1) * (0.72 + Math.min(8, phrase.length) * 0.05));
    const pose = {
      at: Math.min(30, at), accent,
      head: { tilt: amount(side * effort * (ask ? 0.62 : 0.18)), nod: amount(effort * (ask ? -0.16 : shy ? 0.46 : 0.25)) },
      torso: { lean: amount(effort * (shy ? -0.5 : ask ? 0.55 : 0.24)), turn: amount(side * effort * 0.42) },
    };
    if (!preview) {
      const main = side < 0 ? 'left' : 'right';
      const other = side < 0 ? 'right' : 'left';
      pose.shoulders = { [main]: amount(effort * (ask ? 0.55 : 0.28)), [other]: amount(-0.14 * effort) };
      pose[main] = { lift: amount(effort * (emphatic ? 0.74 : 0.58)), open: amount(effort * (shy ? 0.25 : 0.94)), fold: amount(Math.min(1, effort * 3) * (0.76 - 0.48 * effort)) };
      pose[other] = { lift: amount(effort * (ask ? 0.34 : 0.09)), open: amount(0.45 * effort), fold: amount(0.34 * effort) };
    } else {
      // 先用头和上身接话，完整计划到达前不猜挥手、指向等具体意图。
      pose.at = 0.34;
      delete pose.accent;
    }
    beats.push(pose);
    if (preview || beats.length >= 6 || at >= 29) break;
  }
  return beats;
}
