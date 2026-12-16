/**
 * VMC 接收端：监听 UDP 39539，解析 OSC 包。
 *
 * VMC（VirtualMotionCapture 协议）是 VTuber 圈通用的骨骼传输协议，
 * Warudo / VSeeFace / VirtualMotionCapture 都能往外发。
 *
 * 用到的地址：
 *   /VMC/Ext/OK          i 1            开始发送
 *   /VMC/Ext/T           f 时间戳
 *   /VMC/Ext/Root/Pos    s名字 f xyz f qxyzw    根节点（位移+旋转）
 *   /VMC/Ext/Bone/Pos    s名字 f xyz f qxyzw    每根骨骼
 *   /VMC/Ext/Blend/Val   s名字 f 值              表情
 *   /VMC/Ext/Blend/Apply                        表情生效
 *
 * 不依赖任何第三方库：OSC 的二进制格式很简单，自己解析。
 */

import dgram from "node:dgram";

/** 读一个 \0 结尾、4 字节对齐的字符串 */
function readString(buf, offset) {
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end += 1;
  const str = buf.toString("utf8", offset, end);
  const next = Math.ceil((end + 1) / 4) * 4;
  return [str, next];
}

/** 解析单个 OSC 消息 { address, args } */
function parseMessage(buf, offset = 0) {
  const [address, afterAddress] = readString(buf, offset);
  if (!address.startsWith("/")) return null;

  const [tags, afterTags] = readString(buf, afterAddress);
  if (!tags.startsWith(",")) return { address, args: [] };

  const args = [];
  let p = afterTags;
  for (let i = 1; i < tags.length; i += 1) {
    const t = tags[i];
    if (t === "i") {
      args.push(buf.readInt32BE(p));
      p += 4;
    } else if (t === "f") {
      args.push(buf.readFloatBE(p));
      p += 4;
    } else if (t === "s") {
      const [s, next] = readString(buf, p);
      args.push(s);
      p = next;
    } else if (t === "h" || t === "d") {
      args.push(buf.readBigInt64BE ? Number(buf.readBigInt64BE(p)) : 0);
      p += 8;
    } else if (t === "b") {
      const size = buf.readInt32BE(p);
      p += 4;
      args.push(buf.subarray(p, p + size));
      p += Math.ceil(size / 4) * 4;
    } else if (t === "T") args.push(true);
    else if (t === "F") args.push(false);
    else break;
  }
  return { address, args };
}

/** 解析 OSC 包（可能是 bundle，里面套多条消息） */
export function parseOscPacket(buf) {
  const messages = [];
  const walk = (start, length) => {
    const slice = buf.subarray(start, start + length);
    if (slice.length >= 16 && slice.toString("ascii", 0, 7) === "#bundle") {
      let p = 16; // "#bundle\0"(8) + timetag(8)
      while (p + 4 <= slice.length) {
        const size = slice.readInt32BE(p);
        p += 4;
        if (size <= 0 || p + size > slice.length) break;
        walk(start + p, size);
        p += size;
      }
      return;
    }
    const msg = parseMessage(slice);
    if (msg) messages.push(msg);
  };
  walk(0, buf.length);
  return messages;
}

/** VMC 状态：每秒被调用一次，读出当前骨骼 */
export function createVmcState() {
  return {
    active: false,
    lastPacketAt: 0,
    packetCount: 0,
    time: 0,
    root: null, // { name, pos:[x,y,z], rot:[x,y,z,w] }
    bones: new Map(), // name -> { pos:[x,y,z], rot:[x,y,z,w] }
    blends: new Map(), // name -> value
  };
}

export function applyMessages(state, messages) {
  for (const { address, args } of messages) {
    if (address === "/VMC/Ext/OK") {
      state.active = args[0] === 1;
    } else if (address === "/VMC/Ext/T") {
      state.time = Number(args[0]) || 0;
    } else if (address === "/VMC/Ext/Root/Pos") {
      const [name, x, y, z, qx, qy, qz, qw] = args;
      state.root = { name, pos: [x, y, z], rot: [qx, qy, qz, qw] };
    } else if (address === "/VMC/Ext/Bone/Pos") {
      const [name, x, y, z, qx, qy, qz, qw] = args;
      state.bones.set(name, { pos: [x, y, z], rot: [qx, qy, qz, qw] });
    } else if (address === "/VMC/Ext/Blend/Val") {
      const [name, value] = args;
      state.blends.set(name, value);
    }
  }
}

/**
 * 启动接收端。
 * @param {number} port
 * @param {(state:object)=>void} [onPacket] 每收到一个包调用一次（可选，用于调试）
 */
export function startVmcReceiver(port = 39539, onPacket) {
  const state = createVmcState();
  const socket = dgram.createSocket("udp4");

  socket.on("message", (buf) => {
    if (process.env.VMC_DEBUG) console.log(`[VMC] 收到原始包 ${buf.length} 字节`);
    try {
      const messages = parseOscPacket(buf);
      if (!messages.length) return;
      state.lastPacketAt = Date.now();
      state.packetCount += 1;
      applyMessages(state, messages);
      onPacket?.(state);
    } catch (err) {
      console.error("[VMC] 解析失败:", err.message);
    }
  });

  socket.on("error", (err) => {
    console.error("[VMC] 端口错误:", err.message, "（可能是已经有一个实例在跑了，这里就不再监听）");
    try {
      socket.close();
    } catch {
      /* 已经关了 */
    }
  });

  socket.bind(port, "0.0.0.0", () => {
    console.log(`[VMC] 已监听 UDP ${port}（把 Warudo 的 VMC Sender 指向本机这个端口）`);
  });

  return {
    state,
    close: () => new Promise((resolve) => socket.close(resolve)),
  };
}


