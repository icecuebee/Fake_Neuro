import { preview } from "vite";
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
const pcm = readFileSync("../.tmp/speech-check.pcm");
let finish;
const done = new Promise((r) => {
  finish = r;
});
const server = await preview({
  preview: { host: "127.0.0.1", port: 14242, strictPort: true, open: false },
  plugins: [
    {
      name: "fixture",
      configurePreviewServer(s) {
        s.middlewares.use((req, res, next) => {
          if (req.url === "/fixture") return res.end(pcm);
          if (req.url.startsWith("/result/")) {
            finish(req.url);
            return res.end();
          }
          if (req.url !== "/") return next();
          res.writeHead(200, { "Content-Type": "text/html;charset=utf-8" });
          res.end(
            readFileSync("dist/index.html", "utf8") +
              `<script>
const pause=ms=>new Promise(r=>setTimeout(r,ms));
navigator.mediaDevices.enumerateDevices=async()=>[];
navigator.mediaDevices.getUserMedia=async()=>{
 const ctx=new AudioContext();
 const node=ctx.createMediaStreamDestination();
 const source=ctx.createBufferSource();
 const samples=new Int16Array(await (await fetch("/fixture")).arrayBuffer());
 source.buffer=ctx.createBuffer(1,samples.length,16000);
 source.buffer.getChannelData(0).set(Float32Array.from(samples,n=>n/32768));
 source.connect(node);source.start(ctx.currentTime+.25);
 return node.stream;
};
const click=t=>[...document.querySelectorAll("button")].find(b=>b.textContent===t)?.click();
window.addEventListener("player-input",async e=>{
 const d=e.detail;await pause(400);
 const ok=d.kind==="voice"&&d.analysis.timeline.length>1&&d.analysis.model==="BGE-small-zh"&&document.querySelector("summary")?.textContent.includes("语音");
 fetch("/result/"+(ok?"pass":"fail")+"?words="+d.analysis.timeline.length);
});
(async()=>{
 for(let i=0;i<50&&!document.querySelector("form");i++)await pause(100);
 click("说一句");await pause(4000);click("停止录音");
})();
</script>`,
          );
        });
      },
    },
  ],
});
const child = spawn(
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  [
    "--headless",
    "--no-first-run",
    "--disable-background-networking",
    "--autoplay-policy=no-user-gesture-required",
    "--user-data-dir=" + mkdtempSync(resolve("../.tmp/voice-ui-")),
    server.resolvedUrls.local[0],
  ],
  { windowsHide: true, stdio: "ignore" },
);
const timer = setTimeout(() => finish("timeout"), 22000);
try {
  const result = await done;
  console.log(result);
  if (!result.startsWith("/result/pass")) process.exitCode = 1;
} finally {
  clearTimeout(timer);
  child.kill();
  await server.close();
}
