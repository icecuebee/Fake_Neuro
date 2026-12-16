/**
 * 让 AI 直接读动作数据，生成一句中文语义（不依赖规则版）。
 * 没填 API Key 时自动退回规则版，项目照样能跑。
 */

const DEFAULT_BASE = "https://api.deepseek.com";

export function llmConfig() {
  const key = (process.env.DEEPSEEK_API_KEY || "").trim();
  return {
    enabled: key.length > 0,
    key,
    baseUrl: (process.env.DEEPSEEK_BASE_URL || DEFAULT_BASE).replace(/\/+$/, ""),
    model: process.env.DEEPSEEK_MODEL || "deepseek-chat",
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 9000),
  };
}

const SYSTEM_PROMPT = [
  "你是一个「动作识别器」。",
  "用户每秒发来一帧人体数据：手臂抬高角度、手肘弯曲、手势、头部朝向、表情系数、手往前伸了多少米。",
  "你的任务：直接根据这些数字，用一句自然的中文说出这个人此刻在做什么、情绪如何。",
  "规则：",
  "1) 只输出这一句话，不要解释、不要列点、不要引号；",
  "2) 不超过 35 个字；",
  "3) 用「你」称呼画面里的人；",
  "4) 只能说数据支持的内容，不要编造（比如没写手上有东西就不要说拿了东西）；",
  "5) 角度参考：抬起 0°=自然下垂，90°=平举，180°=举过头顶；手肘 0°=伸直，越大越弯。",
].join("\n");
export async function describeWithLlm(payload) {
  const cfg = llmConfig();
  if (!cfg.enabled) throw new Error("没有配置 DEEPSEEK_API_KEY");

  const body = {
    model: cfg.model,
    temperature: 0.8,
    max_tokens: 80,
    stream: false,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content:
          "这一帧的数据：\n" +
          JSON.stringify(payload, null, 0) +
          "",
      },
    ],
  };

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.key}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`DeepSeek 返回 ${res.status}：${detail.slice(0, 200)}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new Error("DeepSeek 返回了空内容");
  return text.trim().replace(/^["“]|["”]$/g, "");
}



/**
 * 5 秒窗口总结：把 20 帧结构化数据交给 AI，让它讲一句。
 * @param {Array} messages 由 buildWindowMessages 生成
 */
export async function describeWindowWithLlm(messages) {
  const cfg = llmConfig();
  if (!cfg.enabled) throw new Error("没有配置 DeepSeek Key");

  const body = {
    model: cfg.model,
    temperature: 0.5,
    max_tokens: 120,
    messages,
  };

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.key}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`DeepSeek 返回 ${res.status}：${detail.slice(0, 200)}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new Error("DeepSeek 返回了空内容");
  return text.trim().replace(/^["“]|["”]$/g, "");
}
