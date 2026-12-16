/**
 * 启动器：由 启动.bat 调用。
 * 中文提示放在这里（Node 能正确输出中文），batch 文件本身只用英文，
 * 这样不管你的电脑是 GBK 还是 UTF-8 控制台，都不会乱码、也不会把中文当成命令执行。
 *
 * 测试用参数： --no-browser   只起服务、不开浏览器
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const noBrowser = argv.includes("--no-browser") || process.env.HER_EYES_NO_BROWSER === "1";

const BRIDGE_PORT = Number(process.env.BRIDGE_PORT || 8787);
const WEB_PORT = 5173;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe(url, timeoutMs = 2500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.status < 500;
  } catch {
    return false;
  }
}

async function waitFor(urls, totalMs) {
  const end = Date.now() + totalMs;
  while (Date.now() < end) {
    for (const u of urls) {
      if (await probe(u)) return true;
    }
    await sleep(600);
  }
  return false;
}

/**
 * 打开一个新的命令行窗口运行 tools 里的 .cmd。
 * 用 `start "" 文件` 的写法：第一个 "" 是窗口标题（必须占位），
 * 否则 start 会把文件当成标题 → 弹「Windows 找不到文件」。
 * 路径传相对路径，避免空格引起的引号问题。
 */
function openConsole(cmdFile) {
  const child = spawn(`start "" ${cmdFile}`, {
    cwd: root,
    shell: true,
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.on("error", (err) => console.log("打开窗口失败：", err.message));
  child.unref();
}

function openBrowser(url) {
  const child = spawn(`start "" ${url}`, {
    cwd: root,
    shell: true,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

console.log("");
console.log("============================================");
console.log("  她的「眼睛」· 动捕每秒变一句话");
console.log("============================================");
console.log("");

if (!fs.existsSync(path.join(root, "node_modules"))) {
  console.log("依赖还没装好。请先在这个文件夹里运行： npm install");
  process.exit(1);
}

// ---- 1. 语义服务 ----
const bridgeUrl = `http://127.0.0.1:${BRIDGE_PORT}/api/health`;
if (await probe(bridgeUrl)) {
  console.log(`语义服务已经在运行（端口 ${BRIDGE_PORT}），不再重复开。`);
} else {
  console.log("正在打开窗口 1/2：语义服务（把骨架数字翻译成中文）…");
  openConsole("tools\\run-bridge.cmd");
}

if (!(await waitFor([bridgeUrl], 25000))) {
  console.log("");
  console.log("语义服务没有起来。");
  console.log("请看那个标题是 her-eyes-1-bridge 的黑窗口里的红字，截图发出去。");
  process.exit(1);
}
console.log(`  ✓ 语义服务就绪（端口 ${BRIDGE_PORT}，这个窗口不要关）`);

// ---- 1.5 深度相机（Astra Pro）：只读深度流，和 Warudo 抢摄像头无关 ----
console.log("正在打开窗口 2/3：深度相机（Astra Pro）…");
openConsole("tools\\run-depth.cmd");

// ---- 2. 网页 ----
const webUrls = [`http://localhost:${WEB_PORT}/`, `http://127.0.0.1:${WEB_PORT}/`];
if (await probe(webUrls[0])) {
  console.log(`网页已经在运行（端口 ${WEB_PORT}），不再重复开。`);
} else {
  console.log("正在打开窗口 3/3：网页（显示小人和文字）…");
  openConsole("tools\\run-web.cmd");
}

if (!(await waitFor(webUrls, 120000))) {
  console.log("");
  console.log("网页服务没有起来。");
  console.log("请看那个标题是 her-eyes-2-web 的黑窗口里的红字，截图发出去。");
  console.log("（第一次打开要等它编译，慢的话要一两分钟。）");
  process.exit(1);
}
console.log(`  ✓ 网页就绪： http://localhost:${WEB_PORT}`);

// ---- 3. 打开浏览器 ----
if (!noBrowser) {
  openBrowser(`http://localhost:${WEB_PORT}`);
  console.log("  ✓ 已经在浏览器里打开了。");
}

console.log("");
console.log("--------------------------------------------------");
console.log(" 网页地址： http://localhost:5173   ← 只记这一个");
console.log(` 语义服务： http://127.0.0.1:${BRIDGE_PORT}  ← 不用打开，打开也只会看到一句提示`);
console.log("--------------------------------------------------");
console.log("");
console.log("接下来：点右下角的摄像机图标 → 允许摄像头 → 往后退，让上半身进画面。");
console.log("没有摄像头：点左上角「没有摄像头？点我模拟」。");
console.log("");
console.log("两个黑窗口要多开着一会儿，关掉它们网页就收不到文字了。");
console.log("");

