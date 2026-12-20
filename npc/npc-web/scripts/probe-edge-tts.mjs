/**
 * 探针：这台机器能不能从 Node 直连 edge-tts
 *
 * 跑：node scripts/probe-edge-tts.mjs [文本] [--hdr]
 *
 * 要验证三件事：
 *   ① WebSocket 握手能不能过（2024 之后微软加了 Sec-MS-GEC，旧实现会 403）
 *   ② 能不能拿到 audio 帧（mp3）
 *   ③ 能不能拿到 WordBoundary（逐词时间戳）—— 这才是"口型对得上"的前提
 *
 * 先探再写：过不去就要换方案（Python edge-tts / Azure / 退回 SAPI onboundary），
 * 不能先写一整层再发现连不上。
 *
 * ⚠ 2026-12-09 实测结论：**403 Forbidden，此路不通**。
 *   试过 5 个 Sec-MS-GEC-Version（130~134）、无 GEC 头、GEC 时间前后偏移、
 *   裸连 / 自定义头 —— 全部 403。本机与服务端时钟只差 12 s，不是时间问题。
 *   判断是这个"免费 readAloud"端点对本网络关闭，或协议已换。
 *   `pip install edge-tts` 被环境安全策略拦下，无法用官方实现交叉验证。
 *   结论：不要在这条路上继续投入。真 TTS 走 Windows SAPI 的逐词边界
 *   （已验证可用，见 probe-sapi-boundary.mjs 与 lipsync-ab.mjs）。
 *
 * `--hdr` 走 non-standard 的 options.headers（Node 的 WebSocket 是 undici 实现，
 * 可能支持第三参；不支持就直接报错，不重试 —— 上一次写成递归重试把栈打爆了）。
 */

import crypto from 'node:crypto';

const TRUSTED = process.env.EDGE_TTS_TRUSTED_CLIENT_TOKEN;
if (!TRUSTED) throw new Error('此历史探针需设置 EDGE_TTS_TRUSTED_CLIENT_TOKEN。日常语音无需设置。');
const GEC_VERSION = '1-130.0.2849.68';
const URL_BASE = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';

const argv = process.argv.slice(2);
const withHdr = argv.includes('--hdr');
const words = argv.filter((a) => !a.startsWith('--'));
const text = words[0] ?? '你今天看起来有点累，是不是没睡好？';
const voice = words[1] ?? 'zh-CN-XiaoxiaoNeural';

/** Sec-MS-GEC：Windows file time（5 分钟对齐）× 1e7 + 固定 token，再 SHA256 */
function secMsGec() {
  const WIN_EPOCH = 11644473600;
  let ticks = Math.floor(Date.now() / 1000) + WIN_EPOCH;
  ticks -= ticks % 300;
  return crypto
    .createHash('sha256')
    .update(`${ticks * 1e7}${TRUSTED}`, 'ascii')
    .digest('hex')
    .toUpperCase();
}

const connId = crypto.randomUUID().replace(/-/g, '');
const url = `${URL_BASE}?TrustedClientToken=${TRUSTED}&ConnectionId=${connId}`;

const headers = {
  Pragma: 'no-cache',
  'Cache-Control': 'no-cache',
  Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  'Accept-Encoding': 'gzip, deflate, br',
  'Sec-MS-GEC': secMsGec(),
  'Sec-MS-GEC-Version': GEC_VERSION,
};

console.log(`文本：${text}`);
console.log(`音色：${voice}`);
console.log(`方式：${withHdr ? 'options.headers' : '裸连'}`);

const t0 = Date.now();
let ws;
try {
  ws = withHdr ? new WebSocket(url, [], { headers }) : new WebSocket(url);
} catch (e) {
  console.log(`构造直接失败：${e.message}`);
  process.exit(1);
}

/** 等握手。undici 把 HTTP 状态塞在 e.error.message 里，一定要打出来 */
const opened = await new Promise((resolve) => {
  const timer = setTimeout(() => {
    console.log('握手超时 8 s');
    resolve(false);
  }, 8000);
  ws.addEventListener('open', () => {
    clearTimeout(timer);
    console.log(`握手成功（${Date.now() - t0} ms）`);
    resolve(true);
  });
  ws.addEventListener('error', (e) => {
    clearTimeout(timer);
    const detail = e?.error?.message ?? e?.message ?? JSON.stringify(Object.keys(e ?? {}));
    console.log(`握手失败：${detail}`);
    resolve(false);
  });
});

if (!opened) {
  process.exit(1);
}

/** 消息队列：先挂监听再发，避免漏帧 */
const queue = [];
let wake = null;
ws.addEventListener('message', (ev) => {
  queue.push(ev.data);
  wake?.();
  wake = null;
});
ws.addEventListener('close', (e) => {
  console.log(`连接关闭 code=${e.code} reason=${e.reason || '（空）'}`);
  wake?.();
  wake = null;
});

const take = (ms) =>
  new Promise((resolve) => {
    if (queue.length) return resolve(queue.shift());
    const t = setTimeout(() => resolve(null), ms);
    wake = () => {
      clearTimeout(t);
      resolve(queue.shift() ?? null);
    };
  });

const now = () => new Date().toUTCString();
const iso = () => new Date().toISOString();

ws.send(
  `X-Timestamp:${now()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
    JSON.stringify({
      context: {
        synthesis: {
          audio: {
            metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'true' },
            outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
          },
        },
      },
    }),
);

const ssml =
  `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
  `<voice name='${voice}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${text}</prosody></voice></speak>`;
ws.send(
  `X-RequestId:${crypto.randomUUID().replace(/-/g, '')}\r\n` +
    'Content-Type:application/ssml+xml\r\n' +
    `X-Timestamp:${iso()}Z\r\nPath:ssml\r\n\r\n${ssml}`,
);

let audioBytes = 0;
const marks = [];
let ended = false;
let guard = 0;

while (!ended && guard < 200) {
  guard += 1;
  const msg = await take(6000);
  if (msg === null) {
    console.log('等消息超时');
    break;
  }
  if (typeof msg === 'string') {
    if (msg.includes('Path:turn.end')) {
      ended = true;
    } else if (msg.includes('Path:audio.metadata')) {
      const body = msg.slice(msg.indexOf('\r\n\r\n') + 4);
      try {
        for (const m of JSON.parse(body).Metadata ?? []) {
          if (m.Type === 'WordBoundary') {
            marks.push({
              text: m.Data?.text?.Text ?? '',
              offsetMs: Math.round((m.Data?.Offset ?? 0) / 10000),
              durMs: Math.round((m.Data?.Duration ?? 0) / 10000),
            });
          }
        }
      } catch (e) {
        console.log('metadata 解析失败：', e.message);
      }
    }
  } else {
    const buf = Buffer.from(await msg.arrayBuffer());
    const headLen = buf.readUInt16BE(0);
    const head = buf.slice(2, 2 + headLen).toString('utf8');
    if (head.includes('Path:audio')) audioBytes += buf.length - 2 - headLen;
  }
}
try { ws.close(); } catch {}

console.log(`\n结果（${Date.now() - t0} ms）`);
console.log(`  音频 ${(audioBytes / 1024).toFixed(1)} KB`);
console.log(`  逐词时间戳 ${marks.length} 条`);
for (const m of marks.slice(0, 14)) {
  console.log(`    ${String(m.offsetMs).padStart(5)} ms +${String(m.durMs).padStart(4)}  「${m.text}」`);
}
if (marks.length > 14) console.log(`    … 共 ${marks.length} 条`);
if (marks.length) {
  const last = marks[marks.length - 1];
  console.log(`  末词结束 ${last.offsetMs + last.durMs} ms（= 真实语音时长）`);
}

const ok = audioBytes > 1000 && marks.length > 0;
console.log(`\n${ok ? '✅ 可用' : '❌ 不可用'}：${ok ? '音频 + 逐词时间戳都拿到了' : '至少缺一样'}`);
process.exitCode = ok ? 0 : 1;
