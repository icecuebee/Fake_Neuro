/**
 * 假的 VMC 发送端：模拟 Warudo 往外发骨骼，用来验证我们的接收端。
 * 运行： node tools/vmc-test-sender.mjs [秒数] [端口]
 */

import dgram from "node:dgram";

const SECONDS = Number(process.argv[2] || 6);
const PORT = Number(process.argv[3] || 39539);

const pad4 = (n) => (n + 3) & ~3;

function oscString(s) {
  const raw = Buffer.from(s + "\0", "utf8");
  return Buffer.concat([raw, Buffer.alloc(pad4(raw.length) - raw.length)]);
}

function oscMessage(address, args) {
  let tags = ",";
  const parts = [];
  for (const a of args) {
    if (typeof a === "number" && Number.isInteger(a)) {
      tags += "i";
      const b = Buffer.alloc(4);
      b.writeInt32BE(a);
      parts.push(b);
    } else if (typeof a === "number") {
      tags += "f";
      const b = Buffer.alloc(4);
      b.writeFloatBE(a);
      parts.push(b);
    } else if (typeof a === "string") {
      tags += "s";
      parts.push(oscString(a));
    }
  }
  return Buffer.concat([oscString(address), oscString(tags), ...parts]);
}

function oscBundle(messages) {
  const header = Buffer.concat([oscString("#bundle"), Buffer.alloc(8)]); // timetag = 0
  const chunks = [header];
  for (const m of messages) {
    const size = Buffer.alloc(4);
    size.writeInt32BE(m.length);
    chunks.push(size, m);
  }
  return Buffer.concat(chunks);
}

const eulerToQuat = (x, y, z) => {
  const cx = Math.cos(x / 2), sx = Math.sin(x / 2);
  const cy = Math.cos(y / 2), sy = Math.sin(y / 2);
  const cz = Math.cos(z / 2), sz = Math.sin(z / 2);
  return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ];
};

const socket = dgram.createSocket("udp4");
let sent = 0;
const t0 = Date.now();

const timer = setInterval(() => {
  const t = (Date.now() - t0) / 1000;
  const wave = Math.sin(t * 2) * 0.6; // 大臂左右摆

  const msgs = [
    oscMessage("/VMC/Ext/OK", [1]),
    oscMessage("/VMC/Ext/T", [t]),
    oscMessage("/VMC/Ext/Root/Pos", ["Root", 0, 0, 0, 0, 0, 0, 1]),
  ];

  // 不对称测试姿势：左臂向前伸、右臂向上举、头往一边转
  const bones = {
    Hips: [0, 0, 0],
    LeftUpperArm: [0, 0, 0.9],
    LeftLowerArm: [0, 0, 0],
    LeftHand: [0, 0, 0],
    LeftIndexProximal: [0, 0, -0.8],
    RightUpperArm: [0, 0, -1.57],
    Head: [0, 0, 0],
  };

  for (const [name, [rx, ry, rz]] of Object.entries(bones)) {
    const q = eulerToQuat(rx, ry, rz);
    msgs.push(oscMessage("/VMC/Ext/Bone/Pos", [name, 0, 0, 0, q[0], q[1], q[2], q[3]]));
  }

  // 模拟 Warudo 发的表情系数（VRM 名字）
  msgs.push(oscMessage("/VMC/Ext/Blend/Val", ["happy", 0.9]));
  msgs.push(oscMessage("/VMC/Ext/Blend/Val", ["A", 0.7]));
  msgs.push(oscMessage("/VMC/Ext/Blend/Val", ["Blink_R", 1.0]));
  msgs.push(oscMessage("/VMC/Ext/Blend/Val", ["Brows up", 0.8]));
  msgs.push(oscMessage("/VMC/Ext/Blend/Apply", []));

  socket.send(oscBundle(msgs), PORT, "127.0.0.1");
  sent += 1;

  if (t >= SECONDS) {
    clearInterval(timer);
    socket.close();
    console.log(`已发送 ${sent} 个 VMC 包到 127.0.0.1:${PORT}`);
  }
}, 33);



