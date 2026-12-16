import sys
sys.path.insert(0, r"K:\study\AAAmuln\.pylibs")

import pyrealsense2 as rs

print("librealsense", rs.__version__ if hasattr(rs, "__version__") else "?")

ctx = rs.context()
devs = ctx.query_devices()
print("设备数:", len(devs))
for d in devs:
    print(" -", d.get_info(rs.camera_info.name), "| sn:", d.get_info(rs.camera_info.serial_number),
          "| fw:", d.get_info(rs.camera_info.firmware_version))

if len(devs):
    try:
        cfg = rs.config()
        cfg.enable_stream(rs.stream.depth, 640, 480, rs.format.z16, 30)
        cfg.enable_stream(rs.stream.color, 640, 480, rs.format.bgr8, 30)
        pipe = rs.pipeline()
        prof = pipe.start(cfg)
        align = rs.align(rs.stream.color)
        for _ in range(5):
            frames = align.process(pipe.wait_for_frames())
        depth = frames.get_depth_frame()
        color = frames.get_color_frame()
        print("深度帧:", depth.get_width(), depth.get_height(), "中心距离(mm):", round(depth.get_distance(320, 240) * 1000))
        print("彩色帧:", color.get_width(), color.get_height())
        pipe.stop()
        print("OK")
    except Exception as e:
        print("打开失败:", e)
