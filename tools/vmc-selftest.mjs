// 一个进程里同时跑接收端和发送端：验证 OSC 解析 + UDP 收发
import { startVmcReceiver, parseOscPacket } from "../avatar-mocap/bridge/vmc.mjs";
import dgram from "node:dgram";

const pad4 = (n) => (n + 3) & ~3;
const oscString = (s) => {
  const raw = Buffer.from(s + "\0", "utf8");
  return Buffer.concat([raw, Buffer.alloc(pad4(raw.length) - raw.length)]);
};
const msg = (addr, args) => {
  let tags = ",";
  const parts = [];
  for (const a of args) {
    if (Number.isInteger(a)) { tags += "i"; const b = Buffer.alloc(4); b.writeInt32BE(a); parts.push(b); }
    else if (typeof a === "number") { tags += "f"; const b = Buffer.alloc(4); b.writeFloatBE(a); parts.push(b); }
    else { tags += "s"; parts.push(oscString(a)); }
  }
  return Buffer.concat([oscString(addr), oscString(tags), ...parts]);
};
// VMC 的 bundle：每个元素里只放一条消息
const bundleOf = (msgs) => {
  const head = Buffer.concat([oscString("#bundle"), Buffer.alloc(8)]);
  const chunks = [head];
  for (const m of msgs) {
    const size = Buffer.alloc(4);
    size.writeInt32BE(m.length);
    chunks.push(size, m);
  }
  return Buffer.concat(chunks);
};

const messages = [
  msg("/VMC/Ext/OK", [1]),
  msg("/VMC/Ext/T", [1.5]),
  msg("/VMC/Ext/Bone/Pos", ["LeftUpperArm", 0, 0, 0, 0, 0.3, 0, 0.9539]),
  msg("/VMC/Ext/Bone/Pos", ["LeftHand", 0, 0, 0, 0, 0, 0, 1]),
];
const packet = bundleOf(messages);

const parsed = parseOscPacket(packet);
console.log(`解析：${parsed.length} 条 -> ${parsed.map((m) => m.address).join(", ")}`);
console.log(`首个参数示例：${JSON.stringify(parsed[2]?.args)}`);

const PORT = 39551;
const recv = startVmcReceiver(PORT, () => {});

setTimeout(async () => {
  const s = dgram.createSocket("udp4");
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => s.send(packet, PORT, "127.0.0.1", resolve));
  }
  setTimeout(() => s.close(), 200);
}, 400);

setTimeout(() => {
  const ok = recv.state.packetCount > 0 && recv.state.bones.size === 2 && recv.state.active;
  console.log(
    `收到 ${recv.state.packetCount} 个包，骨骼 ${[...recv.state.bones.keys()].join(",")}，active=${recv.state.active} => ${ok ? "通过" : "失败"}`,
  );
  process.exit(ok ? 0 : 1);
}, 2500);
