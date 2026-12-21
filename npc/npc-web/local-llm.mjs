import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadEnv } from 'vite';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const prefix = '/__npc_llm/';

// 仅由 Node 读取。每次发起对话时重新读取，替换文件后无需重启 Vite。
async function readConfig(root) {
  const data = JSON.parse((await readFile(join(root, '.llm.local.json'), 'utf8')).replace(/^\uFEFF/, ''));
  const endpoint = new URL(data.endpoint.trim());
  const model = data.model.trim();
  const apiKey = (data.apiKey ?? data.key).trim();
  if (!apiKey || !model || /[\r\n]/.test(apiKey) || endpoint.username || endpoint.password ||
      !(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' && loopback.has(endpoint.hostname)))) {
    throw new Error('invalid config');
  }
  let path = endpoint.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/chat/completions')) path += '/chat/completions';
  endpoint.pathname = path;
  return { endpoint, model, apiKey };
}

function localRequest(req) {
  const host = req.headers.host;
  const scheme = req.socket.encrypted ? 'https:' : 'http:';
  const expected = scheme + '//' + host;
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && loopback.has(new URL(expected).hostname)
    && (!req.headers.origin || req.headers.origin === expected)
    && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
    && (req.method !== 'POST' || req.headers.origin === expected);
}

async function chatBody(req, model) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error('body too large');
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(input.messages) || !input.messages.length) throw new Error('empty');
  const messages = input.messages.map(({ role, content }) => {
    if (!['user', 'system', 'assistant'].includes(role) || typeof content !== 'string') throw new Error('message');
    return { role, content };
  });
  const body = { model, messages, stream: input.stream === true, temperature: 0.85, max_tokens: 900 };
  if (input.response_format?.type === 'json_object') body.response_format = { type: 'json_object' };
  if (body.stream && input.stream_options) body.stream_options = { include_usage: true };
  return JSON.stringify(body);
}

function install(server) {
  // A local-only path can point at the original project without copying its key.
  const { NPC_LLM_CONFIG_DIR } = loadEnv(server.config.mode, server.config.envDir, 'NPC_LLM_CONFIG_DIR');
  const configRoot = resolve(server.config.root, NPC_LLM_CONFIG_DIR || '.');
  server.middlewares.use(async (req, res, next) => {
    const path = req.url.split('?')[0];
    // 包含 ?raw、大小写和编码形式。另有 server.fs.deny 保护静态文件。
    try {
      if (/\.local\.json/i.test(decodeURIComponent(path))) {
        res.writeHead(403).end();
        return;
      }
    } catch { res.writeHead(400).end(); return; }
    if (!path.startsWith(prefix)) return next();
    res.setHeader('Cache-Control', 'no-store');
    function reply(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    }
    let allowed = false;
    try { allowed = localRequest(req); } catch { /* malformed Host */ }
    if (!allowed) return reply(403, { error: '仅限本机同源页面' });
    const status = path === prefix + 'status' && req.method === 'GET';
    const chat = path === prefix + 'chat/completions' && req.method === 'POST';
    if (!status && !chat) return reply(404, {});
    const config = await readConfig(configRoot).catch(() => null);
    if (status) return reply(200, config
      ? { ready: true, model: config.model, host: config.endpoint.hostname }
      : { ready: false });
    if (!config) return reply(503, { error: '本地配置缺失或格式错误，请检查 .llm.local.json' });
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return reply(415, {});
    const body = await chatBody(req, config.model).catch(() => null);
    if (!body) return reply(400, { error: '请求格式错误' });
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      // 目标、模型和认证均由文件决定，浏览器不能改写转发地址或授权头。
      const upstream = await fetch(config.endpoint, {
        method: 'POST', redirect: 'error', body,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey },
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60000)]),
      });
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel();
        return reply(upstream.ok ? 502 : upstream.status, { error: '模型服务请求失败，请检查本地配置或服务状态' });
      }
      const stream = upstream.headers.get('content-type')?.includes('text/event-stream');
      res.writeHead(200, { 'Content-Type': stream ? 'text/event-stream' : 'application/json' });
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else reply(502, { error: '无法连接模型服务' });
    }
  });
}

export const localLLM = {
  name: 'npc-local-llm',
  configureServer: install,
  configurePreviewServer: install,
};
