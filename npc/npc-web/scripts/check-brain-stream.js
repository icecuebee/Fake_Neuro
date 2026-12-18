/**
 * brain 层的流式早播自检（假 LLM，不联网）
 *
 * 跑：node scripts/check-brain-stream.js
 *
 * 这一版最危险的地方不是"快没快"，是**台词说出去之后收不回来**。
 * 流式让台词在整包校验之前出口；如果整包没过、走了修复重试，模型会给
 * 另一个答案。此时若照搬重试结果，观众会听到两句不一样的话，而气泡/记忆
 * 只记后一句 —— 日志和画面对不上，是最难查的那类 bug。
 *
 * 所以这里钉住的四件事：
 *   1. 台词闭合就回调 onPartial，且只回调一次
 *   2. 整包校验失败 → 走修复 → **台词仍是先前出口的那句**（锁死）
 *   3. 记忆里记的是**真正说出口的**那句
 *   4. 没早播（mock / 非流式）时行为与以前完全一致
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrain } from '../src/brain/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const persona = JSON.parse(fs.readFileSync(path.join(ROOT, 'prompts/persona.json'), 'utf8'));

let n = 0;
let bad = 0;
function check(cond, name, detail) {
  n += 1;
  if (!cond) {
    bad += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? `\n      → ${detail}` : ''}`);
  }
}

const enc = new TextEncoder();

/** 把一段文本切成 SSE 流；cuts 指定切成几块（模拟网络） */
function sseResponse(text, pieces = 6) {
  const step = Math.max(1, Math.ceil(text.length / pieces));
  const deltas = [];
  for (let i = 0; i < text.length; i += step) deltas.push(text.slice(i, i + step));
  let s = '';
  for (const d of deltas) {
    s += `data: ${JSON.stringify({ choices: [{ delta: { content: d } }] })}\n\n`;
  }
  s += 'data: [DONE]\n\n';
  const bytes = enc.encode(s);
  const stream = new ReadableStream({
    start(c) {
      // 再按字节切一次，故意切在汉字中间
      const chunk = Math.max(1, Math.ceil(bytes.length / 9));
      for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.slice(i, i + chunk));
      c.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

/**
 * 按顺序返回预设的 JSON 文本。
 * **按请求体决定形态**：请求要流就给 SSE，不要流就给整包 JSON ——
 * 真实的 OpenAI 兼容后端就是这样，测试里若一律给 SSE，非流式分支会被喂错东西。
 */
function installFetch(texts) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push(body);
    const t = texts[calls.length - 1];
    if (t === undefined) throw new Error(`没预料到第 ${calls.length} 次请求`);
    if (body.stream) return sseResponse(t);
    return new Response(
      JSON.stringify({
        model: 'm',
        choices: [{ message: { content: t } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  return calls;
}

const CFG = { endpoint: 'https://x/v1', model: 'm', apiKey: 'k', stream: true };
const EXPR = new Set(['happy', 'sad', 'neutral', 'tired', 'skeptical']);

const GOOD = JSON.stringify({
  turn_id: 1,
  intent: '点头',
  self_check: { want_to_convey: ['同意'] },
  utterance: { text: '嗯，我在听。', prosody: { rate: 1, volume: 0.9 } },
  timeline: [{ t0: 0, dur: 0.6, ch: 'head', sem: 'nod', amp: 'small' }],
  gaze: [{ t0: 0, dur: 1.2, target: 'player' }],
  expression: [{ t0: 0, dur: 1.2, emotion: 'neutral', intensity: 0.5 }],
});

/** 台词合法、但 timeline 里有一个不存在的动作 token → 整包校验必须失败 */
const BAD_BODY = JSON.stringify({
  turn_id: 1,
  intent: '乱写一个动作',
  self_check: { want_to_convey: ['同意'] },
  utterance: { text: '我先说了这一句。' },
  timeline: [{ t0: 0, dur: 0.6, sem: '这个动作不存在' }],
});

/** 修复重试给出的另一句（如果没锁死，观众会听到它） */
const REPAIR = JSON.stringify({
  turn_id: 1,
  intent: '重来一次',
  self_check: { want_to_convey: ['同意'] },
  utterance: { text: '这是修复之后的另一句话。' },
  timeline: [],
  gaze: [{ t0: 0, dur: 1.2, target: 'player' }],
});

/* ── A 正常流式：台词先到，整包后到 ───────────────── */
console.log('A 正常流式');
{
  installFetch([GOOD]);
  const brain = createBrain({ persona, mode: 'llm', llmConfig: CFG, availableExpressions: EXPR });
  const partials = [];
  const r = await brain.think('在吗', { onPartial: (p) => partials.push(p) });

  check(r.source === 'llm', 'A1 来源是 llm', r.source);
  check(partials.length === 1, 'A2 onPartial 恰好一次', `实际 ${partials.length}`);
  check(partials[0]?.text === '嗯，我在听。', 'A3 台词内容正确', JSON.stringify(partials[0]?.text));
  check(partials[0]?.prosody?.volume === 0.9, 'A4 prosody 一起带出来');
  check(r.utteranceLocked === true, 'A5 标记为已早播');
  check(r.plan.utterance.text === '嗯，我在听。', 'A6 计划里的台词与出口的一致');
  check(r.timings.streamed === true, 'A7 标记为真流式');
  check(r.timings.firstDeltaMs != null && r.timings.utteranceMs != null && r.timings.completeMs != null,
    'A8 四格计时都有值', JSON.stringify(r.timings));
  check(r.timings.utteranceMs <= r.timings.completeMs, 'A9 台词不晚于整包',
    `${r.timings.utteranceMs} vs ${r.timings.completeMs}`);
  check(r.timings.utteranceMs < r.latencyMs, 'A10 台词确实早于"整包可用"');
  check(partials[0].atMs === r.timings.utteranceMs, 'A11 回调里的时刻与 timings 一致');
}

/* ── B 整包校验失败 → 修复 → 台词必须锁死 ─────────── */
console.log('B 修复重试');
{
  const calls = installFetch([BAD_BODY, REPAIR]);
  const brain = createBrain({ persona, mode: 'llm', llmConfig: CFG, availableExpressions: EXPR });
  const partials = [];
  const r = await brain.think('在吗', { onPartial: (p) => partials.push(p) });

  check(calls.length === 2, 'B1 确实走了修复重试（两次请求）', `实际 ${calls.length}`);
  check(r.repaired === true || r.source === 'fallback', 'B2 标记为修复过 / 退回安全计划', `${r.source}/${r.repaired}`);
  check(partials.length === 1, 'B3 只早播一次', `实际 ${partials.length}`);
  check(r.plan.utterance.text === '我先说了这一句。',
    'B4 **台词锁死**：说出口的那句不能被修复结果替换', JSON.stringify(r.plan.utterance.text));
  check(r.plan.utterance.text !== '这是修复之后的另一句话。',
    'B5 没有把重试的那句当成最终台词');
  check(r.utteranceLocked === true, 'B6 标记为已早播');
  check(Array.isArray(r.plan.timeline), 'B7 身体部分仍然来自新的计划（有 timeline 字段）');

  const mem = brain.memory.join('\n');
  check(mem.includes('我先说了这一句。'), 'B8 记忆里记的是真正说出口的那句', mem.slice(0, 200));
  check(!mem.includes('这是修复之后的另一句话。'), 'B9 记忆里没有那句没说出口的话');
}

/* ── C 两次都失败 → 退回安全计划，但台词仍是已出口的 ── */
console.log('C 全失败');
{
  installFetch([BAD_BODY, BAD_BODY]);
  const brain = createBrain({ persona, mode: 'llm', llmConfig: CFG, availableExpressions: EXPR });
  const partials = [];
  const r = await brain.think('在吗', { onPartial: (p) => partials.push(p) });

  check(r.source === 'fallback', 'C1 退回安全计划', r.source);
  check(r.plan.utterance.text === '我先说了这一句。',
    'C2 安全计划也不能替换已出口的台词', JSON.stringify(r.plan.utterance.text));
  check(partials.length === 1, 'C3 仍然只早播一次');
  const mem = brain.memory.join('\n');
  check(mem.includes('我先说了这一句。'), 'C4 记忆记的是说出口的那句');
}

/* ── D 台词超长：不提前播（校验器会截断，提前播就等于播了未截断版） ── */
console.log('D 超长台词');
{
  const LONG = JSON.stringify({
    turn_id: 1,
    intent: '超长',
    self_check: { want_to_convey: ['x'] },
    utterance: { text: '啊'.repeat(260) },
    timeline: [],
  });
  installFetch([LONG]);
  const brain = createBrain({ persona, mode: 'llm', llmConfig: CFG, availableExpressions: EXPR });
  const partials = [];
  const r = await brain.think('在吗', { onPartial: (p) => partials.push(p) });
  check(partials.length === 0, 'D1 超长台词不提前播', `实际 ${partials.length}`);
  check(r.utteranceLocked !== true, 'D2 没标记早播');
  check(r.plan.utterance.text.length <= 200, 'D3 由校验器截断', String(r.plan.utterance.text.length));
}

/* ── E 关掉流式：行为与以前一致（不早播） ─────────── */
console.log('E 非流式');
{
  installFetch([GOOD]);
  const brain = createBrain({ persona, mode: 'llm', llmConfig: { ...CFG, stream: false }, availableExpressions: EXPR });
  const partials = [];
  const r = await brain.think('在吗', { onPartial: (p) => partials.push(p) });
  check(partials.length === 0, 'E1 非流式不早播', `实际 ${partials.length}`);
  check(r.utteranceLocked !== true, 'E2 没标记早播');
  check(r.plan.utterance.text === '嗯，我在听。', 'E3 台词照常');
  check(r.source === 'llm', 'E4 来源是 llm', r.source);
}

/* ── F 单次覆盖 stream 参数（A/B 对照要用） ───────── */
console.log('F 单次开关');
{
  installFetch([GOOD]);
  const brain = createBrain({ persona, mode: 'llm', llmConfig: CFG, availableExpressions: EXPR });
  const partials = [];
  const r = await brain.think('在吗', { stream: false, onPartial: (p) => partials.push(p) });
  check(partials.length === 0, 'F1 opts.stream=false 能压过配置', `实际 ${partials.length}`);
  check(r.timings.streamed === false, 'F2 标记为非流式');
}

/* ── G mock 模式不受影响 ─────────────────────────── */
console.log('G mock');
{
  const brain = createBrain({ persona, mode: 'mock', availableExpressions: EXPR });
  const partials = [];
  const r = await brain.think('在吗', { onPartial: (p) => partials.push(p) });
  check(r.source === 'mock', 'G1 仍是规则大脑', r.source);
  check(partials.length === 0, 'G2 不触发早播');
  check(r.plan.utterance.text.length > 0, 'G3 台词照常');
}

console.log(`\n${n} 项断言，失败 ${bad} 项`);
if (bad) process.exitCode = 1;
