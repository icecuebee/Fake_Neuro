import { existsSync, readFileSync } from "node:fs";
import { chooseMic } from "../src/lib/mic.ts";
const inputs = ["阵列", "新大白 - Find My Hands-Free"].map((label, i) => ({
  label,
  kind: "audioinput",
  deviceId: String(i),
}));
import assert from "node:assert/strict";
import { createServer, preview } from "vite";
assert.equal(chooseMic(inputs, ""), inputs[1]);
assert.equal(chooseMic(inputs, "0"), inputs[0]);
assert.equal(chooseMic(inputs.slice(0, 1), ""), undefined);
const app = await preview({ preview: { host: "localhost", port: 4174, open: false } });
try {
  const base = app.resolvedUrls.local[0];
  const sample = "../.tmp/speech-check.pcm";
  const response = await fetch(base + "local-speech", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", Origin: new URL(base).origin },
    body: existsSync(sample) ? readFileSync(sample) : Buffer.alloc(32000),
  });
  assert.equal(response.status, 200);
  const decoded = await response.json();
  assert.equal(decoded.text, existsSync(sample) ? "你好今天天气很好" : "");
  if (decoded.text) {
    assert.ok(decoded.speech.pitch > 0 && decoded.speech.words.length >= 2);
    assert.equal(decoded.speech.words.map((w) => w.word).join(""), decoded.text);
  }
  const model = await fetch(base + "local-meaning", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: new URL(base).origin },
    body: JSON.stringify({ text: "真的吗", cues: "瞪眼，尾音上扬" }),
  });
  assert.equal(model.status, 200);
  const classified = await model.json();
  assert.equal(classified.intent, "请求确认");
  console.log("Offline speech:", decoded.text, classified);
  for (const path of [
    "",
    "holistic/holistic.binarypb",
    "holistic/holistic_solution_packed_assets.data",
  ]) {
    const res = await fetch(base + path, { headers: { "accept-encoding": "identity" } });
    assert.equal(res.status, 200);
    assert.ok((await res.arrayBuffer()).byteLength > 100);
  }
} finally {
  await app.close();
}
const server = await createServer({
  server: { middlewareMode: true, watch: null },
  optimizeDeps: { noDiscovery: true },
});
try {
  globalThis.window = new EventTarget();
  globalThis.location = window.location = new URL("http://localhost:4173/");
  globalThis.BroadcastChannel = undefined;
  const { camera, depthMode } = await server.ssrLoadModule("/src/lib/preview.ts");
  assert.equal(camera, "realsense");
  assert.equal(depthMode, true);
  globalThis.location = window.location = new URL("http://localhost:4174/?cam=hp");
  const hp = await server.ssrLoadModule("/src/lib/preview.ts?hp-test");
  assert.equal(hp.camera, "hp");
  assert.equal(hp.depthMode, false);
  const { submitInput, useSemanticStore } = await server.ssrLoadModule(
    "/src/hooks/use-motion-sampler.ts",
  );
  const { observer } = await server.ssrLoadModule("/src/lib/observe.ts");
  let event;
  window.addEventListener("player-input", (e) => (event = e.detail));
  submitInput("text", "你好");
  assert.equal(event.text, "玩家输入「你好」。");
  observer.last = performance.now();
  observer.actions = ["面带微笑", "右手挥手"];
  submitInput("voice", "早上好");
  assert.equal(event.text, "玩家面带微笑，右手挥手，说「早上好」。");
  submitInput("motion");
  assert.equal(event.text, "玩家面带微笑，右手挥手。");
  observer.last -= 1000;
  submitInput("text", "再见");
  assert.deepEqual(event.actions, []);
  assert.equal(useSemanticStore.getState().seq, 4);
  console.log("Preview and input checks passed");
} finally {
  await server.close();
}
