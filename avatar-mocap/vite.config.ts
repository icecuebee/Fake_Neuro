import { defineConfig, type Connect } from "vite";
import { spawn } from "node:child_process";

const activeTasks = new Set<string>();
function speech(server: { middlewares: Connect.Server }) {
  for (const task of ["speech", "meaning"]) {
    const audio = task === "speech";
    const limit = audio ? 480000 : 8192;
    server.middlewares.use("/local-" + task, (req, res) => {
      const origin = req.headers.origin;
      if (
        req.method !== "POST" ||
        req.headers["content-type"] !== (audio ? "application/octet-stream" : "application/json") ||
        !/^((localhost|127\.0\.0\.1)(:\d+)?)$/.test(req.headers.host ?? "") ||
        origin !== "http://" + req.headers.host
      ) {
        res.writeHead(403).end();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= limit) chunks.push(chunk);
      });
      req.on("end", () => {
        if (size > limit || size < (audio ? 3200 : 2)) {
          res.writeHead(400).end();
          return;
        }
        if (activeTasks.has(task)) {
          res.writeHead(429).end();
          return;
        }
        activeTasks.add(task);
        const child = spawn("python", [audio ? "tools/transcribe.py" : "tools/meaning.py"], {
          windowsHide: true,
          timeout: 25000,
        });
        let data = "";
        child.stdout.on("data", (chunk) => (data += chunk));
        child.stdin.on("error", () => {});
        child.on("error", () => {
          res.writeHead(503).end();
        });
        child.on("close", (code) => {
          activeTasks.delete(task);
          if (!res.writableEnded)
            res
              .writeHead(code === 0 ? 200 : 503, {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              })
              .end(data);
        });
        child.stdin.end(Buffer.concat(chunks));
      });
    });
  }
}
import react from "@vitejs/plugin-react-swc";
import path from "path";
import tailwindcss from "@tailwindcss/vite";

// 语义桥接服务（bridge/server.mjs）的地址；网页里调用 /api/... 会自动转给它
const BRIDGE = process.env.BRIDGE_ORIGIN ?? "http://127.0.0.1:8787";

// https://vite.dev/config/
export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? "/",
  assetsInclude: ["**/*.fbx", "**/*.glb", "**/*.vrm"],
  plugins: [
    react(),
    tailwindcss(),
    { name: "local-speech", configureServer: speech, configurePreviewServer: speech },
  ],
  resolve: {
    alias: [{ find: "@", replacement: path.resolve(__dirname, "src") }],
  },
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      "/api": { target: BRIDGE, changeOrigin: true },
    },
    watch: {
      // 重要：bridge 里每秒写日志、改校准文件。不排除的话，
      // Vite 会以为项目变了，一直整页刷新（就是“疯狂自己刷新”）。
      ignored: ["**/bridge/**", "**/dist/**", "**/.verify/**", "**/.tmp/**"],
    },
  },
  preview: {
    port: 4173,
    proxy: {
      "/api": { target: BRIDGE, changeOrigin: true },
    },
  },
});
