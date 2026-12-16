/**
 * 用 Node 下载文件（PowerShell 的 TLS 在这台机器上不可用，Node 正常）
 * 用法： node tools/download.mjs <url> <保存路径>
 */

import fs from "node:fs";
import path from "node:path";

const [url, out] = process.argv.slice(2);
if (!url || !out) {
  console.error("用法: node tools/download.mjs <url> <保存路径>");
  process.exit(1);
}

fs.mkdirSync(path.dirname(out), { recursive: true });

const res = await fetch(url, {
  headers: { "User-Agent": "Mozilla/5.0" },
  redirect: "follow",
});
if (!res.ok) {
  console.error(`下载失败: HTTP ${res.status}`);
  process.exit(1);
}

const total = Number(res.headers.get("content-length") || 0);
const file = fs.createWriteStream(out);
let received = 0;
let lastReport = 0;

const reader = res.body.getReader();
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  received += value.byteLength;
  file.write(Buffer.from(value));
  if (Date.now() - lastReport > 3000) {
    lastReport = Date.now();
    const pct = total ? ((received / total) * 100).toFixed(0) + "%" : "";
    process.stdout.write(`\r${(received / 1048576).toFixed(1)}MB ${pct}`);
  }
}
await new Promise((r) => file.end(r));
process.stdout.write("\n");
console.log(`已保存: ${out}  (${(received / 1048576).toFixed(1)}MB)`);
