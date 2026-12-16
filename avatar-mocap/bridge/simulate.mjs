/**
 * 不打开网页，直接模拟“动捕 → 每秒一帧 → 服务 → 中文”，
 * 用来验证整条链路通不通（也能让你在命令行里看到文字不断冒出来）。
 *
 * 先启动服务： node bridge/server.mjs
 * 再运行：     node bridge/simulate.mjs        （默认 12 秒）
 */

const PORT = Number(process.env.BRIDGE_PORT || 8787);
const URL = `http://127.0.0.1:${PORT}/api/describe`;
const SECONDS = Number(process.argv[2] || 12);

const frames = [
  { name: "挥手", hipsY: 0, metrics: { rightArmRaise: 152, rightElbowBend: 42, rightGesture: "open", headYaw: 10, smile: 0.64, mouthOpen: 0.1 } },
  { name: "挥手", hipsY: 0, metrics: { rightArmRaise: 148, rightElbowBend: 38, rightGesture: "open", headYaw: 14, smile: 0.7, mouthOpen: 0.15 } },
  { name: "抱臂", hipsY: 0, metrics: { leftArmRaise: 56, leftElbowBend: 104, leftGesture: "fist", rightArmRaise: 54, rightElbowBend: 100, rightGesture: "fist", headYaw: -20, smile: 0.1 } },
  { name: "竖大拇指", hipsY: 0, metrics: { rightArmRaise: 118, rightElbowBend: 86, rightGesture: "thumb_up", headRoll: 9, smile: 0.82, mouthOpen: 0.22 } },
  { name: "蹲下大笑", hipsY: -0.22, metrics: { leftArmRaise: 28, leftElbowBend: 70, leftGesture: "open", rightArmRaise: 26, rightElbowBend: 72, rightGesture: "open", headPitch: 24, smile: 0.92, mouthOpen: 0.6 } },
];

const empty = {
  leftArmRaise: 8, leftElbowBend: 10, leftGesture: "unknown",
  rightArmRaise: 8, rightElbowBend: 10, rightGesture: "unknown",
  headYaw: 0, headPitch: 0, headRoll: 0,
  mouthOpen: 0, smile: 0, blinkLeft: 0, blinkRight: 0, browUp: 0,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log(`每秒一帧，模拟 ${SECONDS} 秒……\n`);
  for (let i = 0; i < SECONDS; i += 1) {
    const f = frames[Math.floor(i / 3) % frames.length];
    const frame = {
      v: 1,
      t: Date.now(),
      source: "sim",
      tracking: true,
      bones: {},
      hipsY: f.hipsY,
      metrics: { ...empty, ...f.metrics },
    };

    try {
      const res = await fetch(URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(frame),
      });
      const data = await res.json();
      console.log(`${String(i + 1).padStart(2, "0")}s  [${f.name}]  ${data.text}   (${data.provider}, ${data.latencyMs}ms)`);
    } catch (err) {
      console.error("请求失败：服务是不是没启动？", err.message);
      process.exit(1);
    }
    await sleep(1000);
  }
  console.log("\n完成。");
})();
