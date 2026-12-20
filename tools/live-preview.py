"""Local development launcher. Keep camera on main thread, speech in the kit."""
from pathlib import Path
from contextlib import nullcontext
import os, runpy, subprocess, sys, threading, webbrowser, time, socket

voice_only = "--voice-only" in sys.argv
webcam = "--webcam" in sys.argv
use_depth = not (voice_only or webcam)
root = Path(__file__).resolve().parents[1]
kit = root / "NPC-Link-v1"
app = root / "avatar-mocap"


def open_preview(web, joint):
    from urllib.request import urlopen
    for _ in range(60):
        if web and web.poll() is not None:
            return
        try:
            with urlopen("http://127.0.0.1:4180/npc/v1/health",timeout=.6) as res:
                if res.status == 200:
                    break
        except OSError:
            time.sleep(.15)
    else:
        print("预览服务没有响应，请检查 4180 端口。",flush=True)
        return
    query = "cam=default&safe=1" if webcam else "cam=realsense"
    url = "http://127.0.0.1:4180/?" + query + ("&joint=1" if joint else "") + ("&voiceOnly=1" if voice_only else "")
    print("预览窗口",url,flush=True)
    for folder, exe in [("ProgramFiles", "Google/Chrome/Application/chrome.exe"),
                        ("ProgramFiles(x86)", "Microsoft/Edge/Application/msedge.exe")]:
        browser = Path(os.environ.get(folder, "")) / exe
        if browser.is_file():
            try:
                options = []
                if webcam and os.name == "nt" and "LOCALAPPDATA" in os.environ:
                    profile = Path(os.environ["LOCALAPPDATA"]) / "Fake_Neuro" / "JointBrowser"
                    options = ["--user-data-dir=" + str(profile), "--no-first-run", "--no-default-browser-check"]
                subprocess.Popen([str(browser), *options, "--new-window", url])
                return
            except OSError:
                continue
    webbrowser.open_new(url)


def main():
    os.chdir(root)
    if "--joint" in sys.argv and use_depth:
        from urllib.request import urlopen
        try:
            with urlopen("http://127.0.0.1:4180/npc/v1/health",timeout=1) as check, urlopen("http://127.0.0.1:8091/health",timeout=1) as res:
                if res.status==200:
                    print("沿用已有相机服务，请关闭旧预览标签页，避免重复识别。",flush=True)
                    if "--test" not in sys.argv:
                        open_preview(None, True)
                    try:
                        while True:
                            time.sleep(1)
                    except KeyboardInterrupt:
                        return 0
        except OSError:
            pass
    for port in ((4180, 8091) if use_depth else (4180,)):
        with socket.socket() as sock:
            if sock.connect_ex(("127.0.0.1", port)) == 0:
                print(f"端口 {port} 已被占用，请先关闭旧的联调或相机服务。")
                return 1
    if webcam or not (app / "dist-preview/index.html").exists():
        # A cached dev-player preview may still gate the joint scene on RealSense.
        subprocess.run(["node", "tools/prepare-camera.mjs"], cwd=app, check=True)
        env = dict(os.environ, TEMP=str(root / ".tmp"), TMP=str(root / ".tmp"))
        subprocess.run(["node", "handoff/build.mjs", "--preview"], cwd=app, env=env, check=True)
    os.environ["RS_NO_EXPORT"] = "1"
    joint = "--joint" in sys.argv
    test = "--test" in sys.argv
    # --rs selects the full preview and local voice service in the kit.
    # --external-rs leaves the actual depth device under this launcher's control.
    with subprocess.Popen([str(kit / "runtime/python.exe"), "-B", "-X", "utf8",
                           "avatar-mocap/handoff/server.py", "--rs", "--external-rs", "--test"], cwd=kit) as web:
        try:
            if not test:
                threading.Thread(target=open_preview, args=(web,joint), daemon=True).start()
            if not use_depth:
                print("普通摄像头联调 · 由网页控制相机。Ctrl+C 退出。" if webcam else
                      "仅语音联调，未启动相机。Ctrl+C 退出。", flush=True)
                return web.wait()
            sys.argv = [str(root / "depth-tool/rs_service.py"), "8091", str(root / ".tmp")]
            runpy.run_path(sys.argv[0], run_name="__main__")
        finally:
            if web.poll() is None:
                web.terminate()
    return 0


def joint_session():
    print("正在启动真人联调，浏览器将自动打开。请保留服务窗口，按 Ctrl+C 停止。",flush=True)
    from urllib.request import urlopen
    # Check before spawning Vite, which requires exclusive access to port 5178.
    try:
        with urlopen("http://127.0.0.1:5178/__joint_ready", timeout=1) as ready:
            running = ready.read(32) == b"joint-v1"
    except OSError:
        running = False
    if running:
        for _ in range(60):
            try:
                with urlopen("http://127.0.0.1:4180/npc/v1/health", timeout=1), \
                     (nullcontext() if voice_only else urlopen("http://127.0.0.1:8091/health", timeout=1)):
                    print("联调服务已运行，复用现有服务。", flush=True)
                    if "--test" not in sys.argv:
                        open_preview(None, True)
                    return 0
            except OSError:
                time.sleep(.25)
        raise SystemExit("NPC 已启动，但预览或相机服务未就绪。请检查原启动窗口。")
    from prepare_npc import prepare
    npc = prepare()
    if not (app / "node_modules/vite/dist/node/index.js").exists():
        subprocess.run(["npm.cmd","ci","--no-audit","--no-fund"],cwd=app,check=True)
    if not (npc / "node_modules/vite/dist/node/index.js").exists():
        subprocess.run(["npm.cmd","ci","--no-audit","--no-fund"],cwd=npc,check=True)
    subprocess.run(["node","scripts/prepare-avatar.mjs"],cwd=npc,check=True)
    with subprocess.Popen(["node",str(root / "tools/joint-npc.mjs")],cwd=npc) as node:
        try:
            for _ in range(100):
                if node.poll() is not None:
                    raise SystemExit("NPC 启动失败，请检查 5178 端口。")
                try:
                    with urlopen("http://127.0.0.1:5178/__joint_ready",timeout=.5) as res:
                        if res.read(32)==b"joint-v1":
                            return main()
                except OSError:
                    pass
                time.sleep(.2)
            raise SystemExit("NPC 启动超时，请检查依赖。")
        finally:
            if node.poll() is None:
                node.terminate()


if __name__ == "__main__":
    sys.exit(joint_session() if "--joint" in sys.argv else main())
