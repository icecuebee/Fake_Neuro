/**
 * 流式客户端自检（假 fetch，不联网）
 *
 * 跑：node scripts/check-llm-stream.js
 *
 * 传输层最容易被忽略的失败不是"报错"，是**静默少一个字**。真实的 SSE 由网络
 * 切块，边界可能落在一行中间、甚至落在一个 UTF-8 汉字的三个字节中间。
 * 所以这里不测"能不能连通"，只测：
 *   1. 任意切块下拼出来的 content 逐字相同
 *   2. onDelta 拿到的增量之和 === 最终 content
 *   3. 后端的三种脾气（不支持 stream / 不支持 json_object / 不支持 stream_options）
 *      各走各的降级路径，且**降级不改变输出**
 */

import { createLLM } from '../src/brain/llm.js';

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

/** 把若干 delta 拼成标准 SSE 文本 */
function sseOf(deltas, { withDone = true, usage = null, model = 'deepseek-flash' } = {}) {
  let s = '';
  for (const d of deltas) {
    s += `data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { content: d } }] })}\n\n`;
  }
  if (usage) {
    s += `data: ${JSON.stringify({ model, choices: [], usage })}\n\n`;
  }
  if (withDone) s += 'data: [DONE]\n\n';
  return s;
}

/** 把字符串按给定的字节偏移切开，模拟网络分块（可能切在多字节字符中间） */
function bytesSplit(text, cuts) {
  const bytes = enc.encode(text);
  const pos = [0, ...cuts.filter((c) => c > 0 && c < bytes.length).sort((a, b) => a - b), bytes.length];
  const out = [];
  for (let i = 1; i < pos.length; i++) out.push(bytes.slice(pos[i - 1], pos[i]));
  return out;
}

function streamResponse(chunks) {
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** 装一个按顺序返回预设响应的 fetch，并记录请求体 */
function installFetch(script) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const next = script[calls.length - 1];
    if (!next) throw new Error(`没预料到第 ${calls.length} 次请求`);
    return typeof next === 'function' ? next() : next;
  };
  return calls;
}

const DELTAS = ['{"turn_id":1,', '"utterance":{"text":"', '你', '好', '呀', '"}', ',"timeline":[]}'];
const FULL = DELTAS.join('');
const MESSAGES = [{ role: 'user', content: 'hi' }];

/* ── A 整块 / 逐字节 / 随机切块 ────────────────────── */
console.log('A 切块');
{
  const whole = sseOf(DELTAS);
  const cases = [
    ['整块', [enc.encode(whole)]],
    ['逐字节', bytesSplit(whole, Array.from({ length: enc.encode(whole).length - 1 }, (_, i) => i + 1))],
    ['切在汉字中间', bytesSplit(whole, [40, 41, 42, 57])],
    ['每个事件一块', [enc.encode(sseOf([DELTAS[0]])), enc.encode(sseOf([]))].slice(0, 1)],
  ];

  for (const [name, chunks] of cases) {
    installFetch([() => streamResponse(chunks)]);
    const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k' });
    const seen = [];
    try {
      const r = await llm.requestStream(MESSAGES, { onDelta: (d) => seen.push(d) });
      check(r.content === (name === '每个事件一块' ? DELTAS[0] : FULL),
        `A1 ${name}：content 逐字相同`, JSON.stringify(r.content));
      check(seen.join('') === r.content, `A2 ${name}：增量之和 === content`,
        `${JSON.stringify(seen.join(''))} vs ${JSON.stringify(r.content)}`);
    } catch (e) {
      check(false, `A3 ${name}：不该抛错`, e.message);
    }
  }
}

/* ── B 随机切分 100 次 ─────────────────────────────── */
console.log('B 随机切分');
{
  const whole = sseOf(DELTAS);
  const total = enc.encode(whole).length;
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let mismatch = 0;
  for (let t = 0; t < 100; t++) {
    const cuts = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => Math.floor(rnd() * total));
    installFetch([() => streamResponse(bytesSplit(whole, cuts))]);
    const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k' });
    try {
      const r = await llm.requestStream(MESSAGES);
      if (r.content !== FULL) mismatch += 1;
    } catch {
      mismatch += 1;
    }
  }
  check(mismatch === 0, 'B1 100 次随机切块结果都一致', `不一致 ${mismatch} 次`);
}

/* ── C 有 content 为空的 keep-alive 块 ─────────────── */
console.log('C 心跳与空 delta');
{
  let s = '';
  s += ': ping\n\n';                                                  // 注释行
  s += `data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant' } }] })}\n\n`; // 只有 role
  for (const d of DELTAS) s += `data: ${JSON.stringify({ choices: [{ delta: { content: d } }] })}\n\n`;
  s += 'data: [DONE]\n\n';
  installFetch([() => streamResponse([enc.encode(s)])]);
  const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k' });
  const seen = [];
  const r = await llm.requestStream(MESSAGES, { onDelta: (d) => seen.push(d) });
  check(r.content === FULL, 'C1 注释行 / 空 delta 不影响内容', JSON.stringify(r.content));
  check(seen.length === DELTAS.length, 'C2 只对真有内容的 delta 回调', `实际 ${seen.length} 次`);
}

/* ── D usage 在最后一块 ───────────────────────────── */
console.log('D usage');
{
  installFetch([() => streamResponse([enc.encode(sseOf(DELTAS, { usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 } }))])]);
  const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k' });
  const r = await llm.requestStream(MESSAGES);
  check(r.usage?.total_tokens === 46, 'D1 流末尾的 usage 被收下', JSON.stringify(r.usage));
  check(r.streamed === true, 'D2 标记为流式');
}

/* ── E 后端无视 stream ────────────────────────────── */
console.log('E 后端不支持流');
{
  const events = [];
  installFetch([() => jsonResponse({ model: 'm', choices: [{ message: { content: FULL } }], usage: { total_tokens: 9 } })]);
  const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k', onEvent: (e) => events.push(e) });
  const seen = [];
  const r = await llm.requestStream(MESSAGES, { onDelta: (d) => seen.push(d) });
  check(r.content === FULL, 'E1 当成整包收下，内容不丢');
  check(r.streamed === false, 'E2 标记为非流式');
  check(seen.length === 1 && seen[0] === FULL, 'E3 仍然回调一次，上层逻辑不用分叉');
  check(events.some((e) => e.type === 'streamIgnored'), 'E4 记一条事件（报表能看出后端不支持）');
}

/* ── F 不支持 json_object ─────────────────────────── */
console.log('F json_object 降级');
{
  const calls = installFetch([
    () => jsonResponse({ error: 'response_format not supported' }, 400),
    () => streamResponse([enc.encode(sseOf(DELTAS))]),
  ]);
  const events = [];
  const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k', onEvent: (e) => events.push(e) });
  const r = await llm.requestStream(MESSAGES, { jsonMode: true });
  check(calls.length === 2, 'F1 发了两次请求', `实际 ${calls.length}`);
  check(calls[0].body.response_format, 'F2 第一次带了 response_format');
  check(!calls[1].body.response_format, 'F3 第二次去掉了');
  check(r.content === FULL, 'F4 输出不受影响');
  check(events.some((e) => e.type === 'jsonModeFallback'), 'F5 记一条降级事件');
}

/* ── G 不支持 stream_options ──────────────────────── */
console.log('G stream_options 降级');
{
  const calls = installFetch([
    () => jsonResponse({ error: 'unknown field stream_options' }, 400),
    () => streamResponse([enc.encode(sseOf(DELTAS))]),
  ]);
  const events = [];
  const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k', onEvent: (e) => events.push(e) });
  const r = await llm.requestStream(MESSAGES);
  check(calls.length === 2, 'G1 发了两次（重试一次）', `实际 ${calls.length}`);
  check(calls[0].body.stream_options, 'G2 第一次带了 stream_options');
  check(!calls[1].body.stream_options, 'G3 第二次去掉了');
  check(r.content === FULL && r.usage === null, 'G4 输出正常、usage 为 null（可接受）');
  check(events.some((e) => e.type === 'streamOptionsFallback'), 'G5 记一条降级事件');
}

/* ── H 空流 → 必须报错，不能当成功 ────────────────── */
console.log('H 空流');
{
  installFetch([() => streamResponse([enc.encode('data: [DONE]\n\n')])]);
  const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k' });
  let threw = null;
  try {
    await llm.requestStream(MESSAGES);
  } catch (e) {
    threw = e;
  }
  check(!!threw, 'H1 一个 delta 都没有时必须抛错');
  check(/为空/.test(threw?.message ?? ''), 'H2 错误信息说清是"空"', threw?.message);

  installFetch([() => new Response('not-json-no-sse', { status: 200, headers: { 'content-type': 'text/plain' } })]);
  let threw2 = null;
  try {
    await createLLM({ endpoint: 'https://x/v1', model: 'm' }).requestStream(MESSAGES);
  } catch (e) {
    threw2 = e;
  }
  check(!!threw2, 'H3 非 SSE 非 JSON 的内容必须抛错');
}

/* ── I HTTP 错误 ──────────────────────────────────── */
console.log('I HTTP 错误');
{
  installFetch([() => jsonResponse({ error: 'bad key' }, 401)]);
  let err = null;
  try {
    await createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k' }).requestStream(MESSAGES, { jsonMode: true });
  } catch (e) {
    err = e;
  }
  check(/401/.test(err?.message ?? ''), 'I1 401 直接报错，不做无意义的降级', err?.message);
}

/* ── J 非流式 request() 没被改坏 ──────────────────── */
console.log('J 回归');
{
  const calls = installFetch([() => jsonResponse({ model: 'm', choices: [{ message: { content: '{}' } }], usage: { total_tokens: 3 } })]);
  const llm = createLLM({ endpoint: 'https://x/v1', model: 'm', apiKey: 'k' });
  const r = await llm.request(MESSAGES, { jsonMode: true });
  check(r.content === '{}', 'J1 request() 仍然返回 content');
  check(calls[0].body.stream === false, 'J2 request() 不带 stream');
  check(!calls[0].body.stream_options, 'J3 request() 不塞 stream_options（省一次降级）');
}

console.log(`\n${n} 项断言，失败 ${bad} 项`);
if (bad) process.exitCode = 1;
