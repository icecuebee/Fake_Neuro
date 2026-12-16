"""
RealSense D435i 深度写入器（和 Astra 那个 depth_probe 输出格式完全一样）

作用：把「对齐到彩色相机」的深度图写成 depth.bin（uint16，毫米）+ depth.json，
      每秒约 10 帧。本地服务读到这两个文件就能回答“画面某点的距离”。

为什么对齐到彩色相机：
      MediaPipe 用的是 RGB 画面，手腕坐标在 RGB 像素坐标系里；
      只有把深度图对齐到 RGB，同一个 (u,v) 才指向同一个点。

用法：python rs_depth.py <输出目录> [间隔毫秒]
"""

import json
import os
import sys
import time

sys.path.insert(0, r"K:\study\AAAmuln\.pylibs")
import pyrealsense2 as rs

out_dir = sys.argv[1] if len(sys.argv) > 1 else r"K:\study\AAAmuln\realsense\depth-out"
interval = int(sys.argv[2]) if len(sys.argv) > 2 else 100

os.makedirs(out_dir, exist_ok=True)
bin_path = os.path.join(out_dir, "depth.bin")
json_path = os.path.join(out_dir, "depth.json")

pipeline = rs.pipeline()
config = rs.config()
# 只开深度：彩色那一路留给浏览器（同一台 UVC 相机不能被两个程序同时打开）
config.enable_stream(rs.stream.depth, 640, 480, rs.format.z16, 30)
profile = pipeline.start(config)

# 彩色相机的视场角（给网页端反投影用）
intr = profile.get_stream(rs.stream.depth).as_video_stream_profile().get_intrinsics()
import math

hfov = 2 * math.atan(intr.width / (2 * intr.fx))
vfov = 2 * math.atan(intr.height / (2 * intr.fy))
print(f"RealSense 就绪 {intr.width}x{intr.height} fx={intr.fx:.1f} fy={intr.fy:.1f} hfov={hfov:.4f} vfov={vfov:.4f}", flush=True)

frame_idx = 0
try:
    while True:
        frames = pipeline.wait_for_frames()
        depth = frames.get_depth_frame()
        if not depth:
            time.sleep(interval / 1000)
            continue

        w = depth.get_width()
        h = depth.get_height()
        data = depth.get_data()  # uint16 缓冲，单位毫米
        raw = bytes(data)

        tmp = bin_path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(raw)
        os.replace(tmp, bin_path)

        frame_idx += 1
        meta = {
            "w": w,
            "h": h,
            "frame": frame_idx,
            "ts": int(time.time()),
            "hfov": int(hfov * 1000),
            "vfov": int(vfov * 1000),
        }
        tmpj = json_path + ".tmp"
        with open(tmpj, "w", encoding="utf-8") as f:
            json.dump(meta, f)
        os.replace(tmpj, json_path)

        time.sleep(interval / 1000)
finally:
    pipeline.stop()

