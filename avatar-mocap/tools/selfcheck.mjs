/**
 * 自检：不打开网页，直接跑两组合规测试，把中文结果打给你看。
 * 由 自检.bat 调用（batch 文件本身只用英文，避免不同电脑编码不一致导致乱码）。
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

console.log("");
console.log("============================================");
console.log("  自检：不打开网页，直接看「动作 → 中文」");
console.log("============================================");

function run(script) {
  console.log("");
  const result = spawnSync(process.execPath, [path.join(root, "bridge", script)], {
    stdio: "inherit",
    cwd: root,
  });
  return result.status === 0;
}

const okRules = run("test-describe.mjs");
const okLlm = run("test-llm.mjs");

console.log("");
if (okRules && okLlm) {
  console.log("全部通过：程序本身没问题。");
  console.log("");
  console.log("下一步：双击「启动.bat」→ 浏览器打开 http://localhost:5173");
  console.log("没有摄像头时，点左上角「没有摄像头？点我模拟」。");
} else {
  console.log("有项目没通过：把上面的内容截图发给帮你的人。");
}
console.log("");

process.exit(okRules && okLlm ? 0 : 1);
