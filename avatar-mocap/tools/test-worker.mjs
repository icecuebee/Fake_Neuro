import { createServer } from "node:http";
import { readFileSync, readdirSync, mkdtempSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
const worker = readdirSync("dist/assets").find((f) => f.startsWith("face.worker-"));
const files = [
  "/assets/" + worker,
  "/face_landmarker.task",
  ...readdirSync("dist/face-wasm").map((f) => "/face-wasm/" + f),
];
const server = createServer((req, res) => {
  const path = req.url;
  if (path === "/")
    return res.writeHead(200, { "Content-Type": "text/html" }).end(`<script>
const w=new Worker('/assets/${worker}');
w.onerror=e=>fetch('/fail');
w.onmessage=async e=>{
 if(e.data.ready){
 const image=await createImageBitmap(document.createElement('canvas'));
 w.postMessage({image,at:123},[image]);
 }else fetch(e.data.at===123?'/pass':'/fail');
};
</script>`);
  if (files.includes(path))
    return res
      .writeHead(200, {
        "Content-Type": path.endsWith("js")
          ? "text/javascript"
          : path.endsWith("wasm")
            ? "application/wasm"
            : "application/octet-stream",
      })
      .end(readFileSync("dist" + path));
  res.writeHead(204).end();
  if (path === "/pass" || path === "/fail") finish(path);
});
let child;
const timer = setTimeout(() => finish("timeout"), 22000);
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
      "--user-data-dir=" + mkdtempSync(resolve("../.tmp/face-test-")),
      "http://127.0.0.1:" + server.address().port,
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  child.on("error", (e) => finish(e.message));
});
