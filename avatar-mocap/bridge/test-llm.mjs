/**
 * 不用真实 API Key，也能验证「DeepSeek 润色」这条支路是通的：
 * 起一个假的 DeepSeek 服务，把地址指过去，看客户端能不能正确取回文字。
 *
 * 运行： node bridge/test-llm.mjs
 */

import http from "node:http";
import { describeWithLlm } from "./lib/llm.mjs";

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const ok = req.headers.authorization === "Bearer test-key" && req.url === "/chat/completions";
    const payload = JSON.parse(body || "{}");
    res.writeHead(ok ? 200 : 401, { "Content-Type": "application/json" });
    if (!ok) return res.end(JSON.stringify({ error: "bad request" }));
    // 简单回显：证明请求里确实带了 system + user 两条消息
    const messages = payload.messages || [];
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: `你抬起右手，像是在打招呼。（收到 ${messages.length} 条消息，模型 ${payload.model}）`,
            },
          },
        ],
      }),
    );
  });
});

server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  process.env.DEEPSEEK_API_KEY = "test-key";
  process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${port}`;

  let failed = 0;
  try {
    const text = await describeWithLlm({ 测试: true }, "你站着，右手举得高高的。");
    const ok = text.includes("打招呼") && text.includes("2 条消息") && text.includes("deepseek-chat");
    console.log(`${ok ? "✓" : "✗"} 能正常取回润色结果：${text}`);
    if (!ok) failed += 1;
  } catch (err) {
    console.log(`✗ 请求失败：${err.message}`);
    failed += 1;
  }

  // 再把 Key 弄错，确认它是「抛错」而不是悄悄返回半截东西（服务端会据此降级为规则版）
  process.env.DEEPSEEK_API_KEY = "wrong-key";
  try {
    await describeWithLlm({ 测试: true }, "参考说法");
    console.log("✗ 错误 Key 竟然成功了");
    failed += 1;
  } catch (err) {
    console.log(`✓ 错误 Key 会抛错（上层会降级成规则版）：${String(err.message).slice(0, 40)}…`);
  }

  // 先把连接关干净再退出：Windows 上「一边关服务一边 exit」会触发 libuv 断言
  if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));

  console.log(failed === 0 ? "\n全部通过。" : `\n${failed} 项失败。`);
  process.exitCode = failed === 0 ? 0 : 1;
});
