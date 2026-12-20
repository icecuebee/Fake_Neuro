/**
 * LLM 客户端（OpenAI 兼容）
 *
 * 只负责 HTTP，不负责校验 —— 校验和修复重试在 brain/index.js 里做。
 * 这样换后端（vLLM / Ollama / 各家云 API / 本地 llama.cpp）只改这一个文件。
 *
 * 兼容性处理：
 *   - response_format=json_object 不是所有后端都支持，400 时自动去掉重试一次
 *   - 有些后端把 reasoning 内容也塞进 content，解析时靠「取第一个 { 到最后一个 }」兜住
 */

function normalizeEndpoint(endpoint) {
  let base = (endpoint ?? '').trim();

  // 手填地址的两个常见错法，都会让请求以「传输失败」的形式死掉，
  // 而错误信息里看不出是地址本身写错了：
  //   https//api.deepseek.com/v1        —— 冒号漏了
  //   https://https://api.deepseek.com  —— 协议头写了两遍
  // 先规整协议头，再把重复的压掉。这一步是纯字符串修正，不改语义。
  base = base.replace(/^(https?):?\/+/i, '$1://');
  base = base.replace(/^(https?:\/\/)(?:https?:\/\/)+/i, '$1');

  base = base.replace(/\/+$/, '');
  if (!base) throw new Error('Endpoint 为空');
  // 允许用户直接填完整的 .../chat/completions
  if (/\/chat\/completions$/.test(base)) return base;
  return `${base}/chat/completions`;
}

/**
 * @param {{ endpoint: string, model: string, apiKey?: string, temperature?: number, maxTokens?: number }} cfg
 */
export function createLLM(cfg) {
  function headersOf() {
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    return headers;
  }

  /**
   * 发请求，处理「后端不支持 json_object」的降级。
   * 降级对调用方是**隐形**的，但延迟和 token 都翻倍，所以要通过 onEvent 数出来。
   */
  async function send(url, body, signal, { jsonMode } = {}) {
    let res = await fetch(url, {
      method: 'POST',
      headers: headersOf(),
      body: JSON.stringify(body),
      signal: cfg.sessionSignal ? AbortSignal.any([cfg.sessionSignal, ...(signal ? [signal] : [])]) : signal,
    });

    if (!res.ok && jsonMode && (res.status === 400 || res.status === 422)) {
      const text = await res.text().catch(() => '');
      console.warn('[llm] json_object 不被支持，降级重试：', res.status, text.slice(0, 200));
      cfg.onEvent?.({ type: 'jsonModeFallback', status: res.status, detail: text.slice(0, 200) });
      delete body.response_format;
      res = await fetch(url, {
        method: 'POST',
        headers: headersOf(),
        body: JSON.stringify(body),
        signal: cfg.sessionSignal ? AbortSignal.any([cfg.sessionSignal, ...(signal ? [signal] : [])]) : signal,
      });
    }

    return res;
  }

  async function request(messages, { jsonMode, signal } = {}) {
    const url = normalizeEndpoint(cfg.endpoint);

    const body = {
      model: cfg.model,
      messages,
      temperature: cfg.temperature ?? 0.85,
      max_tokens: cfg.maxTokens ?? 900,
      stream: false,
    };
    if (jsonMode) body.response_format = { type: 'json_object' };

    const res = await send(url, body, signal, { jsonMode });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      cfg.onEvent?.({ type: 'httpError', status: res.status, detail: text.slice(0, 200) });
      throw new Error(`LLM 返回 ${res.status} ${res.statusText}：${text.slice(0, 400)}`);
    }

    const data = await res.json();

    const choice = data.choices?.[0];
    const content =
      choice?.message?.content ??
      data.output_text ??
      data.text ??
      (typeof choice?.text === 'string' ? choice.text : null);

    if (typeof content !== 'string' || !content.trim()) {
      throw new Error(`LLM 返回内容为空或格式不认识：${JSON.stringify(data).slice(0, 300)}`);
    }

    return {
      content,
      usage: data.usage ?? null,
      model: data.model ?? cfg.model,
    };
  }

  /**
   * 流式请求。
   *
   * 为什么要它：`10-延迟拆解` 实测整段 2.02 s，其中 93% 是服务端逐 token 生成。
   * 非流式时这 2 秒里调用方手里什么都没有；流式之后第一个字节 ~143 ms 就到，
   * `utterance` 闭合在 ~1.38 s，剩下 0.6 s 在写 timeline —— 台词可以先出口。
   *
   * 三个必须自己处理的兼容问题：
   *   1. **块边界不归我们管**。一个 `data:` 行可能被切成两半，所以行缓冲必须
   *      留着不完整的那一截，不能每块都 `split('\n')` 完事。
   *   2. **有的后端无视 `stream:true`**，直接返回一整包 JSON。这时按 SSE 解
   *      会一个字都读不到（内容为空），得看 content-type 退回非流式解析。
   *   3. **usage 只出现在最后一个块**，而且多数实现要显式要（`stream_options`）。
   *      要不到就算了 —— 它只是报表用的，不值得为它多一次请求。
   *
   * @param {{onDelta?: (delta: string, acc: string) => void}} [opts]
   * @returns {Promise<{content: string, usage: object|null, model: string, streamed: boolean}>}
   */
  async function requestStream(messages, { jsonMode, signal, onDelta } = {}) {
    const url = normalizeEndpoint(cfg.endpoint);

    const body = {
      model: cfg.model,
      messages,
      temperature: cfg.temperature ?? 0.85,
      max_tokens: cfg.maxTokens ?? 900,
      stream: true,
      // 只有部分实现支持；不支持的后端会 400，那时由下面的降级去掉它
      stream_options: { include_usage: true },
    };
    if (jsonMode) body.response_format = { type: 'json_object' };

    let res = await send(url, body, signal, { jsonMode });

    // `stream_options` 不被认识 → 去掉它再试一次（输出本身不受影响，只是没有 usage）
    if (!res.ok && (res.status === 400 || res.status === 422)) {
      const text = await res.text().catch(() => '');
      if (body.stream_options) {
        console.warn('[llm] stream_options 不被支持，去掉重试：', res.status, text.slice(0, 160));
        cfg.onEvent?.({ type: 'streamOptionsFallback', status: res.status, detail: text.slice(0, 200) });
        delete body.stream_options;
        res = await send(url, body, signal, { jsonMode });
      }
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      cfg.onEvent?.({ type: 'httpError', status: res.status, detail: text.slice(0, 200) });
      throw new Error(`LLM 返回 ${res.status} ${res.statusText}：${text.slice(0, 400)}`);
    }

    const ctype = res.headers.get('content-type') ?? '';

    /* 后端无视了 stream:true，回了一整包 JSON —— 按非流式收，别当失败 */
    if (!/text\/event-stream/i.test(ctype)) {
      const raw = await res.text();
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error(`LLM 返回了非 SSE、也非 JSON 的内容：${raw.slice(0, 300)}`);
      }
      cfg.onEvent?.({ type: 'streamIgnored', detail: `content-type ${ctype || '（空）'}` });
      const content =
        data.choices?.[0]?.message?.content ??
        data.output_text ??
        (typeof data.choices?.[0]?.text === 'string' ? data.choices[0].text : null) ??
        '';
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error(`LLM 返回内容为空或格式不认识：${raw.slice(0, 300)}`);
      }
      onDelta?.(content, content);
      return { content, usage: data.usage ?? null, model: data.model ?? cfg.model, streamed: false };
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let acc = '';
    let usage = null;
    let model = cfg.model;
    let buf = '';
    /** 一条 SSE 事件可能由多行 `data:` 组成，按规范要拼接 */
    let pending = null;

    /** 一条完整 SSE 事件的载荷 → 累加进 acc。返回 'done' 表示遇到 [DONE] */
    const handlePayload = (payload) => {
      if (payload === '[DONE]') return 'done';
      let d;
      try {
        d = JSON.parse(payload);
      } catch {
        return null; // 不是完整 JSON，交给调用方继续拼
      }
      if (d?.usage) usage = d.usage;
      if (d?.model) model = d.model;
      const delta = d?.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta) {
        acc += delta;
        onDelta?.(delta, acc);
      }
      return 'ok';
    };

    const flushLine = (line) => {
      const t = line.trim();
      if (!t) {
        // 空行 = 一个事件结束（SSE 规范）
        if (pending == null) return null;
        const payload = pending;
        pending = null;
        return handlePayload(payload);
      }
      if (!t.startsWith('data:')) return null; // `: ping` 之类的心跳注释
      const payload = t.slice(5).trim();
      pending = pending == null ? payload : pending + payload;
      /* 有些实现不发空行分隔，每个 `data:` 自成一条 —— 那样 pending 会一直攒着。
       * 判据：攒到现在本身已是合法 JSON，就当一条处理掉。 */
      if (pending !== '[DONE]' && pending.startsWith('{')) {
        let ok = false;
        try {
          JSON.parse(pending);
          ok = true;
        } catch {
          /* 还没拼完 */
        }
        if (ok) {
          const full = pending;
          pending = null;
          return handlePayload(full);
        }
      }
      return null;
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (flushLine(line) === 'done') {
          buf = '';
          try { await reader.cancel(); } catch {}
          break;
        }
      }
    }
    if (buf.trim()) flushLine(buf);
    // 收尾：最后一个事件可能没有尾随空行
    if (pending != null) flushLine('');

    if (!acc.trim()) {
      throw new Error('LLM 流式返回的内容为空（可能后端不支持 stream，或连的是非 OpenAI 兼容接口）');
    }

    return { content: acc, usage, model, streamed: true };
  }

  return { request, requestStream };
}

/**
 * 从可能带 markdown 包裹 / 前后有废话的文本里抠出 JSON 对象。
 * @param {string} text
 * @returns {object}
 */
export function extractJSON(text) {
  let s = String(text).trim();

  // 去 markdown 代码块
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();

  // 取第一个 { 到最后一个 }（容忍前后废话）
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) s = s.slice(start, end + 1);

  return JSON.parse(s);
}
