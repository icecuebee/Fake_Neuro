"""
RealSense 服务（参考常见 Realsense + MediaPipe 做法：一个进程独占相机）

这个进程独占 RealSense：
  1. 深度 + 彩色 一起读，并把深度「对齐到彩色」——这样同一个 (u,v) 指向同一个点；
  2. 把对齐后的深度写成 depth.bin / depth.json（格式和 Astra 那套完全一致）；
  3. 开一个很小的 HTTP 服务，把彩色画面以 MJPEG 推给网页。

网页那边：
  - /rgbd 同时返回 320×240 深度缩略图和同帧 JPEG，旧接口继续可用

用法：python rs_service.py [端口] [深度输出目录]
"""

import io
import json
import math
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, ".pylibs"))

INSTALL_HINT = (
    "缺少依赖。请在项目目录下运行：\n"
    "  python -m pip install --target .pylibs pyrealsense2 pillow\n"
)

try:
    import pyrealsense2 as rs
except ImportError:
    print(INSTALL_HINT + "（pyrealsense2 没装）", flush=True)
    sys.exit(1)

try:
    from PIL import Image
except ImportError:
    print(INSTALL_HINT + "（Pillow 没装）", flush=True)
    sys.exit(1)

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8091
OUT_DIR = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "realsense", "depth-out")
os.makedirs(OUT_DIR, exist_ok=True)

BIN_PATH = os.path.join(OUT_DIR, "depth.bin")
JSON_PATH = os.path.join(OUT_DIR, "depth.json")

latest_jpeg = b""
latest_jpeg_at = 0.0
lock = threading.Condition()
latest_depth = b""
# One pending disk snapshot at most. File sharing retries never block capture.
import queue
disk_queue = queue.Queue(maxsize=1)

def disk_writer():
    while True:
        raw, meta = disk_queue.get()
        try:
            for path, data in [(BIN_PATH, raw), (JSON_PATH, json.dumps(meta).encode())]:
                with open(path + ".tmp", "wb") as f:
                    f.write(data)
                safe_replace(path + ".tmp", path)
        except OSError as exc:
            print("[rs] depth export:", exc, flush=True)

stop_flag = threading.Event()


def safe_replace(src, dst, attempts=12, wait=0.02):
    """Windows 上如果目标文件正被别的进程读，os.replace 会拒绝访问 → 重试几次"""
    for i in range(attempts):
        try:
            os.replace(src, dst)
            return True
        except PermissionError:
            time.sleep(wait)
    # 还不行就退化成“就地覆盖”，保证数据不断
    try:
        with open(src, "rb") as f:
            data = f.read()
        with open(dst, "wb") as f:
            f.write(data)
        os.remove(src)
        return True
    except Exception as e:
        print(f"[rs] 写文件失败: {e}", flush=True)
        return False


camera_error = "正在连接 D435i"

def camera_loop():
    global latest_jpeg, latest_depth, latest_jpeg_at, camera_error
    while not stop_flag.is_set():
        try:
            capture()
        except Exception as exc:
            with lock:
                latest_jpeg = latest_depth = b""
                latest_jpeg_at = 0.0
                lock.notify_all()
            message = str(exc)
            if message != camera_error:
                print(f"[rs] {message}，3 秒后重新连接。请检查 USB 3 数据线及相机占用。", flush=True)
            camera_error = message
            stop_flag.wait(3)


def capture():
    global latest_jpeg, latest_jpeg_at, latest_depth

    pipeline = rs.pipeline()
    cfg = rs.config()
    cfg.enable_stream(rs.stream.depth, 640, 480, rs.format.z16, 30)
    cfg.enable_stream(rs.stream.color, 640, 480, rs.format.rgb8, 30)
    profile = pipeline.start(cfg)
    align = rs.align(rs.stream.color)

    intr = profile.get_stream(rs.stream.color).as_video_stream_profile().get_intrinsics()
    hfov = 2 * math.atan(intr.width / (2 * intr.fx))
    vfov = 2 * math.atan(intr.height / (2 * intr.fy))
    print(f"[rs] 就绪 {intr.width}x{intr.height} hfov={hfov:.4f} vfov={vfov:.4f}", flush=True)

    frame_idx = 0
    last_depth_write = 0.0

    try:
        while not stop_flag.is_set():
            frames = align.process(pipeline.wait_for_frames(3000))
            depth = frames.get_depth_frame()
            color = frames.get_color_frame()
            if not depth or not color:
                continue

            now = time.time()
            frame_idx += 1

            # 1) 彩色 → JPEG（网页用它当视频源）
            rgb = Image.frombytes(
                "RGB", (color.get_width(), color.get_height()), bytes(color.get_data())
            )
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=72)
            raw = bytes(depth.get_data())
            pixels = memoryview(raw).cast("H")
            thumb = b"".join(pixels[k:k+640:2].tobytes() for k in range(0,640*480,1280))
            with lock:
                latest_depth = thumb
                latest_jpeg = buf.getvalue()
                latest_jpeg_at = now
                lock.notify_all()

            # 2) 深度 → 文件（10 帧/秒足够，省 IO）
            if os.getenv("RS_NO_EXPORT") != "1" and now - last_depth_write >= 0.1:
                last_depth_write = now
                meta = {
                    "w": depth.get_width(),
                    "h": depth.get_height(),
                    "frame": frame_idx,
                    "ts": int(now),
                    "hfov": int(hfov * 1000),
                    "vfov": int(vfov * 1000),
                }
                try:
                    disk_queue.put_nowait((raw,meta))
                except queue.Full:
                    pass
    finally:
        pipeline.stop()


class Handler(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            # The browser cancelled a pending RGBD request during refresh.
            self.close_connection = True

    def log_message(self, fmt, *args):
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")

    def do_GET(self):
        if self.path.startswith("/health"):
            with lock:
                at = latest_jpeg_at
                ok = bool(at and time.time() - at < 1.5)
                body = json.dumps({"ok": ok, "at": at, "error": "" if ok else (camera_error if not at else "等待新帧")}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self._cors()
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path.startswith("/rgbd"):
            after = self.path.partition("after=")[2]
            with lock:
                lock.wait_for(lambda: latest_jpeg and str(int(latest_jpeg_at*1000)) != after, timeout=0.5)
                jpeg, depth, at = latest_jpeg, latest_depth, int(latest_jpeg_at*1000)
            if not jpeg or time.time()*1000-at > 750 or str(at)==after:
                self.send_error(503)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("X-Capture-Ms", str(at))
            self.send_header("Content-Length", str(len(depth)+len(jpeg)))
            self._cors()
            self.end_headers()
            try:
                self.wfile.write(depth + jpeg)
            except OSError:
                pass
            return

        if self.path.startswith("/color.jpg"):
            with lock:
                data = latest_jpeg
            if not data:
                self.send_response(503)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self._cors()
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if self.path.startswith("/color.mjpg"):
            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
            self._cors()
            self.end_headers()
            try:
                while not stop_flag.is_set():
                    with lock:
                        data = latest_jpeg
                    if not data:
                        time.sleep(0.05)
                        continue
                    self.wfile.write(b"--frame\r\n")
                    self.wfile.write(b"Content-Type: image/jpeg\r\n")
                    self.wfile.write(f"Content-Length: {len(data)}\r\n\r\n".encode())
                    self.wfile.write(data)
                    self.wfile.write(b"\r\n")
                    self.wfile.flush()
                    time.sleep(1 / 15)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                return
            return

        self.send_response(404)
        self.end_headers()


if __name__ == "__main__":
    threading.Thread(target=disk_writer, daemon=True).start()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"[rs] HTTP 服务 http://127.0.0.1:{PORT}/color.mjpg", flush=True)
    try:
        camera_loop()
    except KeyboardInterrupt:
        stop_flag.set()
    finally:
        server.shutdown()
        server.server_close()


