/**
 * 假 LLM 后端（只给 `llm:soak` 自检用，不是产品代码）
 *
 * 存在的理由：真 key 是要花钱和额度的，而「压测脚本本身对不对」必须先验。
 * 一个只会返回合法 JSON 的假后端什么也证明不了 —— 必须让它**按已知比例**坏掉，
 * 才能确认 soak 数出来的 repaired / invalid / transport 三档是真在数东西。
 *
 *   假后端的行为（按请求序号，确定性，不看随机数）
 *     每 3 的倍数        第一次就给坏 JSON（缺 utterance）→ 触发"喂回错误让它自己改"
 *     每 3 的倍数里再挑 1/4   连"修正请求"也给坏 JSON → 计入解析失败
 *     每 5 的倍数        返回 HTTP 500 → 计入传输失败
 *     其余              合法计划
 *
 * 用法：
 *     node scripts/fake-llm.mjs --port 5199
 *     npm run llm:soak -- --mode llm --turns 30 \
 *        --endpoint http://127.0.0.1:5199/v1 --model fake
 *
 * 它只实现 `/v1/chat/completions`（含 `json_object` 的 400 降级分支不需要，
 * 因为这里永远接受 response_format）。
 */

import http from 'node:http';

function argOf(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

const PORT = Number(argOf('port', 5199));

/** 一个**合法**计划。timeline 故意留空：这一档测的是解析/校验成功率，不是动作语义 */
function validPlan() {
  return {
    turn_id: 1,
    intent: '（假后端）收到，先应一声',
    self_check: { want_to_convey: ['在听', '不急着展开'] },
    utterance: { text: '嗯，我在。', prosody: { rate: 1, pitch_shift: 0, volume: 0.95 } },
    timeline: [],
    gaze: [{ t0: 0, dur: 1.2, target: 'player' }],
    expression: [{ t0: 0, dur: 1.2, emotion: 'relaxed', intensity: 0.3 }],
    locomotion: null,
  };
}

/** 过不了校验的那种坏：有 JSON 形状，但缺 utterance 对象 */
function brokenJSON() {
  return { turn_id: 1, intent: '坏样本', timeline: [] };
}

let n = 0;

const server = http.createServer((req, res) => {
  if (!req.url?.includes('/chat/completions')) {
    res.writeHead(404).end('not found');
    return;
  }

  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    n += 1;
    let messages = [];
    try {
      messages = JSON.parse(body).messages ?? [];
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const isRepair = String(lastUser).includes('没通过校验');

    // 修正请求：4 个里有 1 个仍然给坏的（考验"两次都不行 → 安全计划"）
    if (isRepair) {
      if (n % 4 === 0) {
        reply(res, 200, JSON.stringify(brokenJSON()));
        return;
      }
      reply(res, 200, JSON.stringify(validPlan()));
      return;
    }

    if (n % 5 === 0) {
      reply(res, 500, JSON.stringify({ error: { message: '假后端的 500' } }));
      return;
    }
    if (n % 3 === 0) {
      reply(res, 200, JSON.stringify(brokenJSON()));
      return;
    }
    reply(res, 200, JSON.stringify(validPlan()));
  });
});

function reply(res, status, content) {
  const payload = {
    id: `fake-${n}`,
    object: 'chat.completion',
    model: 'fake',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 420, completion_tokens: 60, total_tokens: 480 },
  };
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake LLM on http://127.0.0.1:${PORT}/v1  (model=fake)`);
  console.log('  每 3 次给一次坏 JSON · 每 5 次给一次 500 · 修正请求 1/4 仍坏');
});
