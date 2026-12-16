import { build } from "esbuild";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { resolve } from "node:path";
const out = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import {createRoot} from "react-dom/client";
import {PersonalPanel} from "./src/components/personal-panel";
import {observer} from "./src/lib/observe";
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const click=name=>[...document.querySelectorAll("button")].find(b=>b.textContent.includes(name)).click();
async function run(){
createRoot(document.querySelector("main")).render(<PersonalPanel/>);
await wait(350);click("个人动作校准");await wait(100);
const picker=document.querySelector("select");picker.value="5";picker.dispatchEvent(new Event("change",{bubbles:true}));await wait(120);
const id=setInterval(()=>{observer.captureHand=Array(10).fill(1);observer.last=performance.now();observer.captureFace=Array(16).fill(0);},60);
click("开始采集");await wait(5400);clearInterval(id);
if(!document.body.innerText.includes("自然表情和握拳（十）已保存"))throw Error("save");
click("正常说话");await wait(120);
let phase=0;
const talk=setInterval(()=>{observer.last=performance.now();observer.captureFace=Array(16).fill(0);observer.captureFace[11]=phase++%5;},65);
click("开始采集");await wait(10300);clearInterval(talk);
if(!document.body.innerText.includes("正常说话已保存"))throw Error("speech");
click("返回预览");await wait(150);
if(observer.calibrating || !document.body.innerText.includes("3/11"))throw Error("return");
await fetch("/pass");
}
run().catch(e=>fetch("/fail?"+encodeURIComponent(e.message)));
`,
  },
  jsx: "automatic",
  alias: { "@": resolve("src") },
  bundle: true,
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = createServer((req, res) => {
  if (req.url === "/")
    return res
      .writeHead(200, { "content-type": "text/html;charset=utf-8" })
      .end('<main></main><script src="/app.js"></script>');
  if (req.url === "/app.js")
    return res
      .writeHead(200, { "content-type": "text/javascript" })
      .end(out.outputFiles[0].contents);
  res.writeHead(204).end();
  if (/^\/(pass|fail)/.test(req.url)) finish(req.url);
});
let child;
const timer = setTimeout(() => finish("timeout"), 26000);
function finish(status) {
  clearTimeout(timer);
  console.log(status);
  process.exitCode = status === "/pass" ? 0 : 1;
  child?.kill();
  server.close();
  server.closeAllConnections();
}
server.listen(0, "127.0.0.1", () => {
  child = spawn(
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    [
      "--headless",
      "--no-first-run",
      "--disable-background-networking",
      "--user-data-dir=" + mkdtempSync(resolve("../.tmp/profile-ui-")),
      "http://127.0.0.1:" + server.address().port,
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  child.on("error", (e) => finish(e.message));
});
