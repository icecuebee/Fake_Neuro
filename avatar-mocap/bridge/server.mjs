/**
 * 语义桥接服务（不需要安装任何依赖，Node.js 18+ 直接跑）
 *
 *  网页（每秒发来一帧骨骼数据） --POST /api/describe--> 这个服务
 *  这个服务：数字 → 规则翻译 → （可选）DeepSeek 润色 → 一句中文
 *  返回给网页显示，同时写进 bridge/logs/*.jsonl 方便以后训练/回看
 *
 * 启动：node bridge/server.mjs
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createSession,
  deriveFeatures,
  describeWithRules,
  frameToLlmPayload,
  HEAD_YAW_SIGN,
} from "./lib/features.mjs";
import { describeWithLlm, describeWindowWithLlm, llmConfig } from "./lib/llm.mjs";
import { buildWindowMessages, summarizeWindow } from "./lib/window.mjs";
import { startVmcReceiver } from "./vmc.mjs";
import { computeArmPose } from "./lib/vmc-angles.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 极简 .env 读取：文件里写 DEEPSEEK_API_KEY=sk-xxx 就行，不用配系统环境变量 */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    const value = line
      .slice(i + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(path.join(__dirname, ".env"));

const PORT = Number(process.env.BRIDGE_PORT || 8787);
const LOG_DIR = path.join(__dirname, "logs");
const MAX_BODY = 512 * 1024;

const session = createSession();
const startedAt = Date.now();
let frameCount = 0;
const recent = [];

// ---- VMC 接收端（Warudo / VSeeFace 往外发骨骼时用） ----
const vmc = startVmcReceiver(Number(process.env.VMC_PORT || 39539));

/** 网页端选定的坐标换算（默认原样），语义计算要跟它保持一致 */
let vmcSigns = [1, 1, 1];

/** 校准得到的“手臂自然下垂方向”（左/右），没有就用世界向下 */
const CALIB_FILE = path.join(__dirname, "vmc-calibration.json");
const armRefs = { left: null, right: null };

/** 把校准结果存盘，重启后不用重新点 */
function loadCalibration() {
  try {
    if (!fs.existsSync(CALIB_FILE)) return;
    const data = JSON.parse(fs.readFileSync(CALIB_FILE, "utf8"));
    if (Array.isArray(data.signs) && data.signs.length === 3) vmcSigns = data.signs;
    if (Array.isArray(data.refs?.left)) armRefs.left = data.refs.left;
    if (Array.isArray(data.refs?.right)) armRefs.right = data.refs.right;
    console.log(`[VMC] 已读取校准：signs=(${vmcSigns.join(",")}) 下垂基准=${armRefs.left ? "有" : "无"}`);
  } catch (err) {
    console.warn("[VMC] 读取校准文件失败:", err.message);
  }
}

function saveCalibration() {
  try {
    fs.writeFileSync(CALIB_FILE, JSON.stringify({ signs: vmcSigns, refs: armRefs }, null, 2), "utf8");
  } catch (err) {
    console.warn("[VMC] 保存校准失败:", err.message);
  }
}

const armsCalibrated = () => Boolean(armRefs.left && armRefs.right);

loadCalibration();

// ---- 深度图（由 depth-tool\depth_probe.exe 持续写到磁盘）----
// 两路深度：Astra Pro（奥比）和 RealSense（Intel），网页上可以切换
const DEPTH_DIRS = {
  astra: process.env.DEPTH_DIR || path.join(__dirname, "..", "..", "orbbec", "depth-out"),
  realsense: path.join(__dirname, "..", "..", "realsense", "depth-out"),
};
// 默认用 RealSense；网页上仍可切回 Astra
let depthSource = "realsense";
const depthDir = () => DEPTH_DIRS[depthSource] ?? DEPTH_DIRS.astra;

function readDepthMeta() {
  try {
    return JSON.parse(fs.readFileSync(path.join(depthDir(), "depth.json"), "utf8"));
  } catch {
    return null;
  }
}

/** 取某个归一化坐标 (u,v ∈ 0..1) 的深度，单位毫米；0 表示无效 */
function depthAt(u, v) {
  const meta = readDepthMeta();
  if (!meta) return { ok: false, error: "还没有深度帧（先运行深度取帧程序）" };
  const w = meta.w;
  const h = meta.h;
  const col = Math.min(w - 1, Math.max(0, Math.round(u * (w - 1))));
  const row = Math.min(h - 1, Math.max(0, Math.round(v * (h - 1))));
  const offset = (row * w + col) * 2;
  const fd = fs.openSync(path.join(depthDir(), "depth.bin"), "r");
  try {
    const buf = Buffer.alloc(2);
    fs.readSync(fd, buf, 0, 2, offset);
    const mm = buf.readInt16LE(0);
    return { ok: true, mm, u, v, w, h, frame: meta.frame, ageMs: Date.now() - Number(meta.ts) * 1000 };
  } finally {
    fs.closeSync(fd);
  }
}

/** 取一个表情系数的当前值（Warudo 发来的是 VRM 名字：happy / Blink_L / A …） */
function blend(name) {
  const v = vmc.state.blends.get(name);
  return typeof v === "number" ? v : 0;
}

fs.mkdirSync(LOG_DIR, { recursive: true });
const logFile = path.join(LOG_DIR, `motion-${new Date().toISOString().slice(0, 10)}.jsonl`);

function logLine(record) {
  try {
    fs.appendFileSync(logFile, JSON.stringify(record) + "\n", "utf8");
  } catch (err) {
    console.error("[日志写入失败]", err.message);
  }
}

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve(null);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("不是合法的 JSON"));
      }
    });
    req.on("error", reject);
  });
}

function normalizeFrame(raw) {
  const frame = raw && typeof raw === "object" ? raw : {};
  const tracking = Boolean(frame.tracking);
  const metrics = frame.metrics && typeof frame.metrics === "object" ? frame.metrics : {};
  return {
    v: 1,
    t: Number(frame.t) || Date.now(),
    source: typeof frame.source === "string" ? frame.source : "unknown",
    tracking,
    bones: frame.bones && typeof frame.bones === "object" ? frame.bones : {},
    hipsY: Number(frame.hipsY) || 0,
    metrics,
  };
}

async function handleDescribe(req, res) {
  const t0 = Date.now();
  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    return json(res, 400, { ok: false, error: err.message });
  }

  const frame = normalizeFrame(raw);
  const features = deriveFeatures(frame, session);
  const rules = describeWithRules(features);

  let text = rules.text;
  let provider = "rules";

  const cfg = llmConfig();
  if (cfg.enabled && features.present) {
    try {
      // AI 直接根据数据写句子（规则版只作为兜底，不再当“参考答案”）
      text = await describeWithLlm(frameToLlmPayload(features, frame));
      provider = "deepseek";
    } catch (err) {
      provider = "rules(降级)";
      console.warn(`[DeepSeek 不可用，已降级为规则版] ${err.message}`);
    }
  }

  const latencyMs = Date.now() - t0;
  frameCount += 1;

  const record = {
    seq: frameCount,
    at: new Date().toISOString(),
    source: frame.source,
    tracking: features.present,
    provider,
    latencyMs,
    text,
    rules: rules.text,
    metrics: frame.metrics,
    forward: frame.forward,
    sequence: frame.sequence,
    debug: frame.debug,
    features: { wave: features.wave, posture: features.posture, smile: features.face.smile },
  };
  recent.unshift(record);
  if (recent.length > 30) recent.pop();
  logLine(record);

  const stamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  console.log(`[${stamp}] #${frameCount} ${provider} ${latencyMs}ms  ${text}`);

  return json(res, 200, {
    ok: true,
    text,
    provider,
    latencyMs,
    seq: frameCount,
    features,
    llmEnabled: cfg.enabled,
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    });
    return res.end();
  }

  try {
    if (req.method === "GET" && url.pathname === "/cameras") {
      // 摄像头自检页：列出系统里所有摄像头，并能逐个预览（用浏览器自己的摄像头 API）
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>摄像头自检</title>
<style>
body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#15181d;color:#e8eaed;margin:0;padding:28px;line-height:1.7}
h1{font-size:20px;margin:0 0 6px}
button{background:#2b6cb0;color:#fff;border:0;border-radius:8px;padding:8px 14px;margin:4px 6px 4px 0;cursor:pointer;font-size:14px}
button:hover{background:#3182ce}
video{width:360px;background:#000;border-radius:10px;margin-top:10px}
small{color:#9aa4b2}
pre{background:#0f1216;padding:10px;border-radius:8px;font-size:12px;overflow:auto}
</style></head><body>
<h1>摄像头自检</h1>
<small>这个页面用浏览器自己的摄像头接口，列出系统里所有能用的摄像头。</small>
<div id="list" style="margin:16px 0"></div>
<video id="v" autoplay muted playsinline></video>
<pre id="log">点上面的按钮试。</pre>
<script>
const log = (s) => { document.getElementById('log').textContent = s; };
async function list(){
  const box = document.getElementById('list');
  box.innerHTML = '正在枚举…';
  try{
    // 先请求一次权限，否则拿不到设备名
    const tmp = await navigator.mediaDevices.getUserMedia({video:true});
    tmp.getTracks().forEach(t=>t.stop());
  }catch(e){ log('拿摄像头权限失败：' + e.message); }
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput');
  box.innerHTML = '';
  if(!devs.length){ box.textContent = '系统里没有可用的摄像头'; return; }
  devs.forEach((d,i)=>{
    const b = document.createElement('button');
    b.textContent = (i+1) + '. ' + (d.label || '(未命名摄像头)');
    b.onclick = () => open(d.deviceId, d.label);
    box.appendChild(b);
  });
  log('找到 ' + devs.length + ' 个摄像头');
}
let stream=null;
async function open(id, label){
  if(stream) stream.getTracks().forEach(t=>t.stop());
  try{
    stream = await navigator.mediaDevices.getUserMedia({video:{deviceId:{exact:id}}});
    document.getElementById('v').srcObject = stream;
    const s = stream.getVideoTracks()[0].getSettings();
    log('已打开：' + label + '\\n分辨率 ' + s.width + 'x' + s.height + ' @' + Math.round(s.frameRate||0) + 'fps');
  }catch(e){ log('打不开：' + label + '\\n' + e.name + ': ' + e.message); }
}
list();
</script>
</body></html>`;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html),
        "Cache-Control": "no-store",
      });
      return res.end(html);
    }

    if (req.method === "GET" && url.pathname === "/bones") {
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>骨骼实时监视</title>
<style>
body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#15181d;color:#e8eaed;margin:0;padding:24px;line-height:1.6}
h1{font-size:20px;margin:0 0 4px}small{color:#9aa4b2}
table{border-collapse:collapse;margin-top:16px;font-family:ui-monospace,Consolas,monospace;font-size:14px}
td,th{border-bottom:1px solid #2c323a;padding:6px 16px 6px 0;text-align:left}
th{color:#9aa4b2;font-weight:500}
.changed{color:#7ee0a1}
.hint{margin-top:18px;color:#9aa4b2;font-size:13px;max-width:760px}
</style></head><body>
<h1>骨骼实时监视</h1>
<small>每 0.2 秒刷新；数值变化的行会变绿</small>
<table id="t"></table>
<p class="hint">
测试方法：<b>只拧手掌，不要动大臂</b>。<br>
如果 <code>LeftUpperArm</code> 那一行也变绿了 → 是 Warudo 自己改的大臂（它的解算器把手掌朝向也算进去了），不是网页的错。<br>
如果只有 <code>LeftHand</code> / <code>LeftLowerArm</code> 变绿 → 数据没问题，是网页显示的问题，我再修渲染。
</p>
<script>
const WANT = ['LeftUpperArm','LeftLowerArm','LeftHand','RightUpperArm','RightLowerArm','RightHand'];
let prev = {};
async function tick(){
  try{
    const d = await (await fetch('/api/vmc/state',{cache:'no-store'})).json();
    let rows = '<tr><th>骨骼</th><th>四元数 (x, y, z, w)</th></tr>';
    for(const name of WANT){
      const b = d.bones && d.bones[name];
      if(!b){ rows += '<tr><td>'+name+'</td><td>—</td></tr>'; continue; }
      const q = b.rot;
      const old = prev[name];
      const changed = old && q.some((v,i)=>Math.abs(v-old[i])>0.02);
      prev[name] = q.slice();
      rows += '<tr class="'+(changed?'changed':'')+'"><td>'+name+'</td><td>'+q.map(v=>v.toFixed(3)).join(', ')+'</td></tr>';
    }
    document.getElementById('t').innerHTML = rows;
  }catch(e){}
}
tick(); setInterval(tick,200);
</script></body></html>`;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(html), "Cache-Control": "no-store" });
      return res.end(html);
    }

    if (req.method === "GET" && url.pathname === "/depth") {
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>深度取点测试</title>
<style>
body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#15181d;color:#e8eaed;margin:0;padding:24px}
h1{font-size:20px;margin:0 0 6px}canvas{background:#000;border-radius:10px;max-width:100%}
.big{font-size:30px;font-weight:600;margin:12px 0 4px}small{color:#9aa4b2}
</style></head><body>
<h1>深度取点测试</h1>
<small>鼠标移到画面上，看那个点的真实距离（越亮越近，黑色=测不到）</small>
<div class="big" id="val">—</div>
<div><small id="pos">把鼠标移到图上</small></div>
<canvas id="c" width="480" height="360"></canvas>
<script>
const c = document.getElementById('c');
const ctx = c.getContext('2d');
const img = ctx.createImageData(160, 120);
async function frame(){
  try{
    const r = await fetch('/api/depth/raw', {cache:'no-store'});
    if(!r.ok) return;
    const buf = new Uint16Array(await r.arrayBuffer());
    for(let i=0;i<img.data.length/4;i++){
      const mm = buf[i];
      let g = 0;
      if(mm > 0){ g = Math.max(0, Math.min(255, 255 - (mm / 6000) * 255)); }
      img.data[i*4] = g; img.data[i*4+1] = g; img.data[i*4+2] = g; img.data[i*4+3] = 255;
    }
    const tmp = document.createElement('canvas');
    tmp.width = 160; tmp.height = 120;
    tmp.getContext('2d').putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, 0, 0, c.width, c.height);
  }catch(e){}
}
c.addEventListener('mousemove', async (e) => {
  const r = c.getBoundingClientRect();
  const u = (e.clientX - r.left) / r.width;
  const v = (e.clientY - r.top) / r.height;
  try{
    const d = await (await fetch('/api/depth?u=' + u.toFixed(4) + '&v=' + v.toFixed(4))).json();
    document.getElementById('val').textContent = d.ok ? (d.mm > 0 ? d.mm + ' mm' : '测不到（太近或太远）') : (d.error || '—');
    document.getElementById('pos').textContent = 'u=' + u.toFixed(3) + '  v=' + v.toFixed(3);
  }catch(e){}
});
frame(); setInterval(frame, 300);
</script></body></html>`;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html),
        "Cache-Control": "no-store",
      });
      return res.end(html);
    }

    if (req.method === "GET" && url.pathname === "/vmc") {
      // 给人看的 VMC 通道状态页（不用看原始 JSON）
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>Warudo 通道状态</title>
<style>
body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#15181d;color:#e8eaed;margin:0;padding:32px;line-height:1.7}
h1{font-size:22px;margin:0 0 4px}
.state{font-size:28px;font-weight:600;margin:20px 0}
.ok{color:#7ee0a1}.wait{color:#ffcf70}
.sentence{font-size:20px;margin:18px 0 4px;color:#cfe3ff}table{border-collapse:collapse;margin-top:16px;font-size:14px}
td,th{border-bottom:1px solid #2c323a;padding:6px 14px 6px 0;text-align:left}
th{color:#9aa4b2;font-weight:500}
small{color:#9aa4b2}
code{background:#23282f;padding:2px 6px;border-radius:5px}
</style></head><body>
<h1>Warudo 通道</h1>
<small>每 0.5 秒自动刷新；地址 <code>UDP 39539</code></small>
<div class="state" id="s">正在检查…</div>
<div id="meta"><small>—</small></div>
<h2 style="font-size:16px;margin:26px 0 0;color:#9aa4b2;font-weight:500">手臂角度（从 Warudo 骨骼算出来的）</h2>
<table id="arms"></table>
<div class="sentence" id="sentence"></div>
<h2 style="font-size:16px;margin:26px 0 0;color:#9aa4b2;font-weight:500">原始骨骼</h2>
<table id="bones"></table>
<p id="hint"></p>
<script>
async function tick(){
  try{
    const r = await fetch('/api/vmc/state',{cache:'no-store'});
    const d = await r.json();
    const fresh = d.ageMs !== null && d.ageMs < 1500;
    const s = document.getElementById('s');
    if(d.active && fresh){ s.className='state ok'; s.textContent='● 已连上 Warudo，正在收数据'; }
    else if(d.packets>0){ s.className='state wait'; s.textContent='● 收到过数据，但已经停了（' + Math.round((d.ageMs||0)/1000) + ' 秒没更新）'; }
    else { s.className='state wait'; s.textContent='○ 还没收到 Warudo 的数据'; }
    document.getElementById('meta').innerHTML = '<small>包数 ' + d.packets + ' · 骨骼 ' + d.boneCount + ' · 表情 ' + Object.keys(d.blends||{}).length + '</small>';

    try{
      const a = await (await fetch('/api/vmc/angles',{cache:'no-store'})).json();
      const row = (label, s, hand) => s
        ? '<tr><td>'+label+'</td><td>抬 '+s.raise+'°</td><td>肘 '+s.elbow+'°</td><td>'+(hand?hand.gesture:'—')+'</td><td>'+s.dir.join(', ')+'</td></tr>'
        : '<tr><td>'+label+'</td><td colspan="4">—</td></tr>';
      document.getElementById('arms').innerHTML =
        '<tr><th>部位</th><th>抬起</th><th>手肘</th><th>手势</th><th>方向 (x,y,z)</th></tr>'
        + row('左臂', a.left, a.leftHand) + row('右臂', a.right, a.rightHand);
    }catch(e){}
    const want=['LeftUpperArm','LeftLowerArm','LeftHand','RightUpperArm','RightLowerArm','RightHand','Hips'];
    let rows='<tr><th>骨骼</th><th>旋转 (x, y, z, w)</th></tr>';
    for(const k of want){
      const b=d.bones&&d.bones[k];
      rows += '<tr><td>'+k+'</td><td>'+(b? b.rot.map(v=>v.toFixed(2)).join(', ') : '—')+'</td></tr>';
    }
    document.getElementById('bones').innerHTML=rows;
    document.getElementById('hint').innerHTML = d.packets>0 ? '' :
      '<small>一直“还没收到”？检查 Warudo 里 VMC Sender 的 IP 是不是 127.0.0.1、Port 是不是 39539，并且已经勾选启用。</small>';
  }catch(e){
    document.getElementById('s').className='state wait';
    document.getElementById('s').textContent='○ 连不上语义服务（这个页面本身没关的话不该出现，刷新试试）';
  }
}
async function sentence(){
  try{
    const r = await (await fetch('/api/describe/vmc',{cache:'no-store'})).json();
    const el = document.getElementById('sentence');
    if(r.ok){ el.textContent = '“' + r.text + '”'; }
    else { el.textContent = ''; }
  }catch(e){}
}
tick(); setInterval(tick,500);
sentence(); setInterval(sentence, 2000);
</script>
</body></html>`;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html),
        "Cache-Control": "no-store",
      });
      return res.end(html);
    }

    if (req.method === "GET" && url.pathname === "/api/vmc/motion") {
      const pose = computeArmPose(vmc.state.bones, vmcSigns, armRefs);
      if (!pose.present) return json(res, 200, { ok: true, present: false });
      const frame = {
        v: 1,
        t: Date.now(),
        source: "vmc",
        tracking: true,
        bones: {},
        hipsY: 0,
        metrics: {
          leftArmRaise: pose.left?.raise ?? 0,
          leftElbowBend: pose.left?.elbow ?? 0,
          rightArmRaise: pose.right?.raise ?? 0,
          rightElbowBend: pose.right?.elbow ?? 0,
          headYaw: pose.head?.yaw ?? 0,
          headPitch: pose.head?.pitch ?? 0,
          headRoll: 0,
          mouthOpen: Math.max(blend("A"), blend("I"), blend("U"), blend("O")),
          smile: blend("happy"),
          blinkLeft: blend("Blink_L"),
          blinkRight: blend("Blink_R"),
          browUp: Math.max(blend("Brows up"), blend("surprised")),
          leftGesture: pose.leftHand?.gesture ?? "unknown",
          rightGesture: pose.rightHand?.gesture ?? "unknown",
        },
      };
      return json(res, 200, { ok: true, present: true, frame, pose });
    }

    if (req.method === "POST" && url.pathname === "/api/describe/window") {
      // 5 秒窗口总结：进来的是 20 帧结构化数据，出去是一句中文
      const body = await readBody(req).catch(() => null);
      const frames = body && Array.isArray(body.frames) ? body.frames : [];
      const summary = summarizeWindow(frames);
      if (!summary.ok) return json(res, 400, { ok: false, error: summary.reason });

      const started = Date.now();
      let text = summary.text;
      let provider = "rules";
      if (llmConfig().enabled) {
        try {
          text = await describeWindowWithLlm(
            buildWindowMessages(frames, summary.stats, summary.text),
          );
          provider = "deepseek";
        } catch (err) {
          console.warn("[window] AI 总结失败，用规则版：", err.message);
        }
      }

      frameCount += 1;
      const record = {
        seq: frameCount,
        at: new Date().toISOString(),
        source: "window",
        provider,
        latencyMs: Date.now() - started,
        frames: frames.length,
        stats: summary.stats,
        text,
        rules: summary.text,
      };
      try {
        fs.appendFileSync(
          path.join(LOG_DIR, `motion-${new Date().toISOString().slice(0, 10)}.jsonl`),
          JSON.stringify(record) + "\n",
          "utf8",
        );
      } catch {
        /* 日志失败不影响主流程 */
      }

      return json(res, 200, {
        ok: true,
        text,
        provider,
        latencyMs: record.latencyMs,
        seq: frameCount,
        stats: summary.stats,
      });
    }

    if (req.method === "GET" && url.pathname === "/api/describe/vmc") {
      const pose = computeArmPose(vmc.state.bones, vmcSigns, armRefs);
      if (!pose.present) return json(res, 200, { ok: false, error: "还没收到 VMC 数据" });
      const frame = {
        v: 1,
        t: Date.now(),
        source: "vmc",
        tracking: true,
        bones: {},
        hipsY: 0,
        metrics: {
          leftArmRaise: pose.left?.raise ?? 0,
          leftElbowBend: pose.left?.elbow ?? 0,
          rightArmRaise: pose.right?.raise ?? 0,
          rightElbowBend: pose.right?.elbow ?? 0,
          headYaw: pose.head?.yaw ?? 0,
          headPitch: pose.head?.pitch ?? 0,
          headRoll: 0,
          mouthOpen: Math.max(blend("A"), blend("I"), blend("U"), blend("O")),
          smile: blend("happy"),
          blinkLeft: blend("Blink_L"),
          blinkRight: blend("Blink_R"),
          browUp: Math.max(blend("Brows up"), blend("surprised")),
          leftGesture: pose.leftHand?.gesture ?? "unknown",
          rightGesture: pose.rightHand?.gesture ?? "unknown",
        },
      };
      const features = deriveFeatures(frame, session);
      features.armCalibrated = armsCalibrated();
      const rules = describeWithRules(features);
      return json(res, 200, {
        ok: true,
        text: rules.text,
        provider: "rules（来自 Warudo 骨骼）",
        pose,
      });
    }

    if (req.method === "GET" && ["/api/rs/color.jpg","/api/rs/rgbd"].includes(url.pathname)) {
      const paired = url.pathname.endsWith("/rgbd");
      const after = Number(url.searchParams.get("after")) || 0;
      // 把 RealSense 服务的彩色帧转给网页：同源请求，避开浏览器的跨域/私有网络限制
      return new Promise((resolve) => {
        const upstream = http.get(
          { host: "127.0.0.1", port: 8091, path: paired ? `/rgbd?after=${after}` : "/color.jpg", timeout: 3000 },
          (r) => {
            if (r.statusCode !== 200) {
              res.writeHead(503, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "realsense stream not ready" }));
              r.resume();
              resolve();
              return;
            }
            res.writeHead(200, {
              "Content-Type": paired ? "application/octet-stream" : "image/jpeg",
              ...(paired ? {"X-Capture-Ms":r.headers["x-capture-ms"] || "0"} : {}),
              "Cache-Control": "no-store",
              "Access-Control-Allow-Origin": "*",
            });
            r.pipe(res);
            r.on("end", resolve);
          },
        );
        upstream.on("error", () => {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "realsense service down" }));
          resolve();
        });
        upstream.on("timeout", () => {
          upstream.destroy();
        });
      });
    }

    if (req.method === "GET" && url.pathname === "/api/depth/source") {
      const meta = readDepthMeta();
      return json(res, 200, { ok: true, source: depthSource, available: Object.keys(DEPTH_DIRS), recent: Boolean(meta) });
    }

    if (req.method === "POST" && url.pathname === "/api/depth/source") {
      const body = await readBody(req).catch(() => null);
      const s = body && typeof body.source === "string" ? body.source : "";
      if (!DEPTH_DIRS[s]) return json(res, 400, { ok: false, error: "未知的深度源" });
      depthSource = s;
      console.log(`[深度] 已切换到 ${s}`);
      return json(res, 200, { ok: true, source: depthSource });
    }

    if (req.method === "GET" && url.pathname === "/api/depth") {
      const u = Number(url.searchParams.get("u") ?? 0.5);
      const v = Number(url.searchParams.get("v") ?? 0.5);
      if (!Number.isFinite(u) || !Number.isFinite(v)) {
        return json(res, 400, { ok: false, error: "u/v 必须是 0~1 的数字" });
      }
      return json(res, 200, depthAt(u, v));
    }

    if (req.method === "GET" && url.pathname === "/api/depth/raw") {
      const meta = readDepthMeta();
      if (!meta) return json(res, 200, { ok: false, error: "还没有深度帧" });
      const step = Math.max(1, Math.round(meta.w / 320));
      const w = Math.floor(meta.w / step);
      const h = Math.floor(meta.h / step);
      const full = fs.readFileSync(path.join(depthDir(), "depth.bin"));
      const out = Buffer.alloc(w * h * 2);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const v = full.readInt16LE(((y * step) * meta.w + x * step) * 2);
          out.writeInt16LE(v < 0 ? 0 : v, (y * w + x) * 2);
        }
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": out.length,
        "Cache-Control": "no-store",
        "X-Depth-Width": String(w),
        "X-Depth-Height": String(h),
        "Access-Control-Allow-Origin": "*",
      });
      return res.end(out);
    }

    if (req.method === "GET" && url.pathname === "/api/depth/stats") {
      const meta = readDepthMeta();
      if (!meta) return json(res, 200, { ok: false, error: "还没有深度帧" });
      const samples = [];
      for (const [u, v] of [[0.5, 0.5], [0.35, 0.45], [0.65, 0.45], [0.5, 0.75], [0.1, 0.1]]) {
        samples.push({ u, v, ...depthAt(u, v) });
      }
      return json(res, 200, { ok: true, meta, samples });
    }

    if (req.method === "POST" && url.pathname === "/api/client-log") {
      // 浏览器测试日志：每秒一条，方便事后分析“当时的数据 + 输出”
      let raw = null;
      try {
        raw = await readBody(req);
      } catch {
        raw = null;
      }
      if (raw && typeof raw === "object") {
        const file = path.join(LOG_DIR, `client-${new Date().toISOString().slice(0, 10)}.jsonl`);
        try {
          fs.appendFileSync(file, JSON.stringify(raw) + "\n", "utf8");
        } catch (err) {
          console.warn("[client-log] 写入失败:", err.message);
        }
      }
      return json(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/vmc/calibration") {
      return json(res, 200, { ok: true, calibrated: armsCalibrated(), signs: vmcSigns, refs: armRefs });
    }

    if (req.method === "POST" && url.pathname === "/api/vmc/calibrate") {
      // 让用户摆一个“手臂自然下垂”的姿势，把当前方向记成基准
      const pose = computeArmPose(vmc.state.bones, vmcSigns, armRefs);
      if (!pose.present) return json(res, 400, { ok: false, error: "还没收到 VMC 数据，没法校准" });
      if (pose.left?.dir) armRefs.left = pose.left.dir;
      if (pose.right?.dir) armRefs.right = pose.right.dir;
      saveCalibration();
      console.log(`[VMC] 已校准下垂方向 左=${JSON.stringify(armRefs.left)} 右=${JSON.stringify(armRefs.right)}`);
      return json(res, 200, { ok: true, refs: armRefs });
    }

    if (req.method === "POST" && url.pathname === "/api/vmc/variant") {
      const body = await readBody(req).catch(() => null);
      const s = body && Array.isArray(body.signs) ? body.signs : null;
      if (!s || s.length !== 3 || s.some((n) => n !== 1 && n !== -1)) {
        return json(res, 400, { ok: false, error: "signs 必须是三个 1 或 -1" });
      }
      vmcSigns = s;
      saveCalibration();
      console.log(`[VMC] 坐标换算已设为 (${s.join(",")})`);
      return json(res, 200, { ok: true, signs: vmcSigns });
    }

    if (req.method === "GET" && url.pathname === "/api/vmc/angles") {
      return json(res, 200, { ok: true, ...computeArmPose(vmc.state.bones, vmcSigns, armRefs) });
    }

    if (req.method === "GET" && url.pathname === "/api/vmc/state") {
      const s = vmc.state;
      const bones = {};
      for (const [name, v] of s.bones) {
        bones[name] = { pos: v.pos.map((n) => Math.round(n * 1000) / 1000), rot: v.rot };
      }
      return json(res, 200, {
        ok: true,
        active: s.active,
        packets: s.packetCount,
        ageMs: s.lastPacketAt ? Date.now() - s.lastPacketAt : null,
        time: s.time,
        root: s.root,
        boneCount: s.bones.size,
        bones,
        blends: Object.fromEntries(s.blends),
      });
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      const cfg = llmConfig();
      return json(res, 200, {
        ok: true,
        service: "motion-semantics-bridge",
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        frames: frameCount,
        llmEnabled: cfg.enabled,
        model: cfg.enabled ? cfg.model : null,
        yawSign: HEAD_YAW_SIGN,
        logFile,
      });
    }

    if (req.method === "GET" && url.pathname === "/api/last") {
      const n = Math.min(Number(url.searchParams.get("n") || 10), 30);
      return json(res, 200, { ok: true, items: recent.slice(0, n) });
    }

    if (req.method === "POST" && url.pathname === "/api/describe") {
      return await handleDescribe(req, res);
    }

    if (req.method === "GET" && url.pathname === "/") {
      // 有人会顺手把 8787 当网页打开，这里直接告诉他网页在哪，省得看到 404 发懵
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>语义服务（不是网页）</title>
<style>body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#1b1f24;color:#e8eaed;
margin:0;display:grid;place-items:center;height:100vh}div{max-width:520px;line-height:1.9;padding:32px}
a{color:#7ee0a1}h1{font-size:22px;margin:0 0 12px}code{background:#2a3038;padding:2px 6px;border-radius:6px}
small{color:#9aa4b2}</style></head><body><div>
<h1>这里是「语义服务」，不是网页 🙂</h1>
<p>它只负责把每秒的骨架数字翻译成一句中文，不需要你打开。</p>
<p>你要看的网页在：<br><a href="http://localhost:5173">http://localhost:5173</a></p>
<p><small>如果上面那个打不开，说明网页窗口（her-eyes-2-web）没起来或已经关了。</small></p>
<p><small>健康检查：<code>/api/health</code></small></p>
</div></body></html>`;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html),
        "Cache-Control": "no-store",
      });
      return res.end(html);
    }

    if (req.method === "POST" && url.pathname === "/api/client-error") {
      // 网页里崩了/报错就发到这里，写进 logs/frontend-error.jsonl，方便不开控制台也能查
      let raw = null;
      try {
        raw = await readBody(req);
      } catch {
        raw = null;
      }
      const record = {
        ...(raw && typeof raw === "object" ? raw : { raw }),
        receivedAt: new Date().toISOString(),
      };
      try {
        fs.appendFileSync(path.join(LOG_DIR, "frontend-error.jsonl"), JSON.stringify(record) + "\n", "utf8");
      } catch (err) {
        console.error("[前端报错写入失败]", err.message);
      }
      console.log(`[前端报错] ${record.kind || "?"}: ${String(record.message || "").slice(0, 160)}`);
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { ok: false, error: "没有这个接口" });
  } catch (err) {
    console.error("[服务内部错误]", err);
    return json(res, 500, { ok: false, error: String(err && err.message) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  const cfg = llmConfig();
  console.log("======================================================");
  console.log(" 动作语义桥接服务已启动");
  console.log(`   地址： http://127.0.0.1:${PORT}`);
  console.log(`   文字模式： ${cfg.enabled ? `DeepSeek（${cfg.model}）` : "规则版（免费、不用联网）"}`);
  console.log(`   日志文件： ${logFile}`);
  console.log("======================================================");
  console.log("保持这个窗口开着。关闭它，网页就收不到文字了。\n");
});



















