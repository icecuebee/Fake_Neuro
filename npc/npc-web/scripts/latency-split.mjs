/**
 * 2.04 s 拆解：一次回合的时间花在哪
 *
 * 跑：node scripts/latency-split.mjs [--n=12]
 *
 * 为什么要拆：
 *   P4 要求「首次出声 < 1.5 s」，而 llm:soak 的 P50 是 2.04 s。
 *   但那 2.04 s 只是「LLM 一次性返回完」的时间，不包含编译、起播、TTS。
 *   在改任何东西之前，先要知道这 2.04 s 里：
 *     - 有多少是服务端真的在生成（改成流式能不能拿回来）
 *     - 有多少是网络
 *     - 编译 / TTS 各占多少
 *
 * 四段：
 *   A 非流式请求（现状）：headers 到达 / 体读完
 *   B 流式请求（stream:true）：首 chunk 到达 / 全部完成
 *   C 本地编译：plan → 轨道
 *   D TTS 启动：speak() → onstart（浏览器实测）
 *
 * 注意：system prompt 用的是「空记忆 + 无手势 + 无方位」的版本，比真实回合短，
 * 所以绝对延迟会略低于 llm:soak 的 2.04 s；看**比例**，不看绝对值。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { buildSystemPrompt, buildUserMessage } from '../src/brain/prompt.js';
import { compilePlan } from '../src/compile/compile.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, '..');

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const N = Number(argOf('n', '12')) || 12;

const cfgPath = path.join(WEB_ROOT, '.llm.local.json');
const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
const persona = JSON.parse(await fs.readFile(path.join(WEB_ROOT, 'prompts/persona.json'), 'utf8'));

const endpoint = (() => {
  let b = (cfg.endpoint ?? '').trim().replace(/^(https?):?\/+/i, '$1://');
  b = b.replace(/^(https?:\/\/)(?:https?:\/\/)+/i, '$1').replace(/\/+$/, '');
  return /\/chat\/completions$/.test(b) ? b : `${b}/chat/completions`;
})();
const key = cfg.apiKey ?? cfg.key;
const model = cfg.model;

const LINES = [
  '你怎么在这儿？',
  '我刚才说的那个，你还记得吗',
  '别急着走，再待一会儿',
  '你刚才是不是在看窗外',
];

function buildMessages(i) {
  const system = buildSystemPrompt(persona, {
    memory: [],
    turnId: i + 1,
    gesture: null,
    presence: null,
  });
  const user = buildUserMessage(LINES[i % LINES.length], i + 1, null, null);
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

const bodyOf = (messages, stream) => ({
  model,
  messages,
  temperature: 0.85,
  max_tokens: 900,
  stream,
  response_format: { type: 'json_object' },
});

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
};
const ms = (v) => (v == null ? '—' : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(2)} s`);

/* ── A：非流式（现状） ───────────────────────────── */
async function runBlocking(i) {
  const messages = buildMessages(i);
  const t0 = performance.now();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(bodyOf(messages, false)),
    signal: AbortSignal.timeout(60_000),
  });
  const tHeaders = performance.now() - t0;
  const text = await res.text();
  const tBody = performance.now() - t0;
  let ok = false;
  let content = '';
  try {
    const data = JSON.parse(text);
    content = data.choices?.[0]?.message?.content ?? '';
    ok = !!content.trim();
  } catch (e) {
    ok = false;
  }
  return { i, tHeaders, tBody, ok, chars: content.length, status: res.status };
}

/* ── B：流式（看首 chunk 能不能提前） ─────────────── */
async function runStream(i) {
  const messages = buildMessages(i);
  const t0 = performance.now();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(bodyOf(messages, true)),
    signal: AbortSignal.timeout(60_000),
  });
  const tHeaders = performance.now() - t0;
  if (!res.ok || !res.body) {
    return { i, tHeaders, tFirst: null, tDone: null, chunks: 0, ok: false, status: res.status };
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let first = null;      // 第一个字节（可能只是 role 头）
  let firstText = null;  // 第一个**含内容**的 delta —— 这才是「能看到字」的时刻
  let chunks = 0;
  let chars = 0;
  let acc = '';          // 累积的 content，用来判断「台词字段什么时候能读出来」
  let tUtter = null;     // 第一次能完整读出 utterance.text 的时刻
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (first == null) first = performance.now() - t0;
    chunks += 1;
    buf += dec.decode(value, { stream: true });
    for (const line of buf.split('\n')) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      let d;
      try { d = JSON.parse(payload); } catch { continue; }
      const delta = d.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta) {
        chars += delta.length;
        if (firstText == null) firstText = performance.now() - t0;
        if (tUtter == null) {
          acc += delta;
          // JSON 模式下第一个字是 `{`，不是台词；要等 utterance.text 的字符串闭合
          const m = acc.match(/"(?:utterance)"\s*:\s*\{[^}]*?"text"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          if (m && m[1].length >= 2) tUtter = performance.now() - t0;
        }
      }
    }
    if (buf.length > 8192) buf = buf.slice(-2048);
  }
  return {
    i,
    tHeaders,
    tFirst: first,
    tFirstText: firstText,
    tUtter,
    tDone: performance.now() - t0,
    chunks,
    chars,
    ok: chunks > 1,
    status: res.status,
  };
}

/* ── 主流程 ──────────────────────────────────────── */
console.log(`端点 ${new URL(endpoint).host} · 模型 ${model} · 每段 ${N} 次\n`);

const A = [];
for (let i = 0; i < N; i++) {
  try {
    const r = await runBlocking(i);
    A.push(r);
    console.log(`  A${String(i + 1).padStart(2, '0')}  headers ${ms(r.tHeaders)}  体读完 ${ms(r.tBody)}  ${r.chars} 字 ${r.ok ? '' : '✗ ' + r.status}`);
  } catch (e) {
    console.log(`  A${String(i + 1).padStart(2, '0')}  失败：${e.message}`);
  }
}

console.log('');
const B = [];
for (let i = 0; i < N; i++) {
  try {
    const r = await runStream(i);
    B.push(r);
    console.log(`  B${String(i + 1).padStart(2, '0')}  首字节 ${ms(r.tFirst)}  首字 ${ms(r.tFirstText)}  台词可读 ${ms(r.tUtter)}  完成 ${ms(r.tDone)}`);
  } catch (e) {
    console.log(`  B${String(i + 1).padStart(2, '0')}  失败：${e.message}`);
  }
}

/* ── C：编译 ────────────────────────────────────── */
const samplePlan = {
  turn_id: 1,
  intent: '拆解测试',
  self_check: { want_to_convey: ['nod'] },
  utterance: { text: '那你先坐一会儿吧。', prosody: { rate: 1, pitch_shift: 0, volume: 0.95 } },
  timeline: [
    { t0: 0, dur: 0.6, ch: 'head', sem: 'nod' },
    { t0: 0.3, dur: 1.2, ch: 'arm_r', sem: 'palm_up' },
  ],
  gaze: [{ t0: 0, dur: 2.0, target: 'player' }],
  expression: [{ t0: 0, dur: 2.0, emotion: 'neutral', intensity: 0.8 }],
};
const EXPR = [
  'happy', 'angry', 'sad', 'relaxed', 'surprised',
  'aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight', 'neutral',
];
const cTimes = [];
for (let i = 0; i < N; i++) {
  const t0 = performance.now();
  compilePlan(samplePlan, { availableExpressions: new Set(EXPR) });
  cTimes.push(performance.now() - t0);
}

/* ── D：TTS 启动（浏览器） ───────────────────────── */
let tts = null;
try {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('about:blank');
  tts = await page.evaluate(async () => {
    if (!('speechSynthesis' in window)) return { supported: false };
    const voices = window.speechSynthesis.getVoices();
    const samples = [];
    for (let i = 0; i < 8; i++) {
      const text = ['那你先坐一会儿吧。', '我不太明白你的意思。', '外面好像要下雨了。'][i % 3];
      const t = await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(text);
        const zh = voices.find((v) => /^zh/i.test(v.lang));
        if (zh) u.voice = zh;
        u.lang = zh?.lang ?? 'zh-CN';
        const t0 = performance.now();
        let settled = false;
        const done = (label) => {
          if (settled) return;
          settled = true;
          resolve({ start: performance.now() - t0, label });
        };
        u.onstart = () => setTimeout(() => {}, 0) || done('start');
        u.onerror = (e) => done('error:' + e.error);
        window.speechSynthesis.speak(u);
        setTimeout(() => done('timeout'), 5000);
      });
      samples.push(t);
      window.speechSynthesis.cancel();
      await new Promise((r) => setTimeout(r, 120));
    }
    return { supported: true, voices: voices.length, samples };
  });
  await browser.close();
} catch (e) {
  tts = { supported: false, error: e.message };
}

/* ── 汇总 ───────────────────────────────────────── */
console.log('\n' + '='.repeat(62));
console.log('A 非流式（现状）');
const aOk = A.filter((r) => r.ok !== false && r.tBody);
if (aOk.length) {
  const th = aOk.map((r) => r.tHeaders);
  const tb = aOk.map((r) => r.tBody);
  console.log(`  计数 ${aOk.length}/${A.length}`);
  console.log(`  headers 到达  P50 ${ms(pct(th, 50))}   P95 ${ms(pct(th, 95))}`);
  console.log(`  体读完        P50 ${ms(pct(tb, 50))}   P95 ${ms(pct(tb, 95))}`);
  console.log(`  headers→体完  P50 ${ms(pct(aOk.map((r) => r.tBody - r.tHeaders), 50))}`);
}

console.log('\nB 流式（stream:true）');
const bOk = B.filter((r) => r.ok);
if (bOk.length) {
  const tf = bOk.map((r) => r.tFirst);
  const tt = bOk.filter((r) => r.tFirstText != null).map((r) => r.tFirstText);
  const td = bOk.map((r) => r.tDone);
  console.log(`  计数 ${bOk.length}/${B.length}`);
  console.log(`  首字节        P50 ${ms(pct(tf, 50))}   P95 ${ms(pct(tf, 95))}`);
  if (tt.length) console.log(`  首字（有内容） P50 ${ms(pct(tt, 50))}   P95 ${ms(pct(tt, 95))}`);
  const tu = bOk.filter((r) => r.tUtter != null).map((r) => r.tUtter);
  if (tu.length) console.log(`  台词可读      P50 ${ms(pct(tu, 50))}   P95 ${ms(pct(tu, 95))}   （${tu.length}/${bOk.length} 次测得）`);
  else console.log('  台词可读      —（未在流中捕获到 utterance.text）');
  console.log(`  完成          P50 ${ms(pct(td, 50))}   P95 ${ms(pct(td, 95))}`);
} else {
  console.log('  没有成功的流式样本（后端可能不支持 stream 或返回了非 SSE）');
  const st = [...new Set(B.map((r) => r.status))];
  console.log(`  状态码：${st.join(', ')}`);
}

console.log('\nC 本地编译');
console.log(`  P50 ${ms(pct(cTimes, 50))}   P95 ${ms(pct(cTimes, 95))}   max ${ms(Math.max(...cTimes))}`);

console.log('\nD TTS 启动（speak → onstart）');
if (tts?.supported) {
  const good = tts.samples.filter((s) => s.label === 'start').map((s) => s.start);
  console.log(`  音色 ${tts.voices} 个 · 成功 ${good.length}/${tts.samples.length}`);
  if (good.length) {
    console.log(`  P50 ${ms(pct(good, 50))}   P95 ${ms(pct(good, 95))}`);
  }
  const other = tts.samples.filter((s) => s.label !== 'start').map((s) => s.label);
  if (other.length) console.log(`  其它：${[...new Set(other)].join(', ')}`);
} else {
  console.log(`  跳过：${tts?.error ?? '浏览器不支持 speechSynthesis'}`);
}

console.log('\n' + '='.repeat(62));
const aP50 = aOk.length ? pct(aOk.map((r) => r.tBody), 50) : null;
const bText = bOk.filter((r) => r.tFirstText != null);
const bFirst = bText.length ? pct(bText.map((r) => r.tFirstText), 50) : (bOk.length ? pct(bOk.map((r) => r.tFirst), 50) : null);
const cT = pct(cTimes, 50);
const ttsT = tts?.supported && tts.samples.some((s) => s.label === 'start')
  ? pct(tts.samples.filter((s) => s.label === 'start').map((s) => s.start), 50)
  : null;

console.log('结论');
if (aP50) console.log(`  现状首声 ≈ LLM ${ms(aP50)} + 编译 ${ms(cT)} + TTS ${ms(ttsT)} ≈ ${ms(aP50 + cT + (ttsT ?? 0))}`);
if (bFirst) {
  console.log(`  若改流式（收到第一个字即可起播）≈ ${ms(bFirst)} + 编译 ${ms(cT)} + TTS ${ms(ttsT)} ≈ ${ms(bFirst + cT + (ttsT ?? 0))}`);
  console.log(`  → 流式可提前 ${ms(aP50 - bFirst)}，P4 的 1.5 s 门槛 ${bFirst + cT + (ttsT ?? 0) < 1500 ? '可达' : '仍不可达'}`);
  const tu = bOk.filter((r) => r.tUtter != null).map((r) => r.tUtter);
  if (tu.length) {
    const p = pct(tu, 50);
    console.log(`  但「台词可读」（JSON 里的 utterance.text 闭合）P50 ${ms(p)}`);
    console.log(`  → 直接复用现协议（JSON + 流式）首声 ≈ ${ms(p + cT + (ttsT ?? 0))}，1.5 s 门槛 ${p + cT + (ttsT ?? 0) < 1500 ? '仍可达' : '不可达'}`);
    console.log('  → 若要先出声再出动作，得把台词挪到 JSON 最前面，或改为「先纯文本台词 + 后 JSON」两段');
  }
}
