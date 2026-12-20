"""Run the native NPC and dev-player's original capture server without its NPC overlay."""
import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time
import threading
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'npc' / 'npc-web'


def unified_ready(timeout=1):
    """The capture preview can be identical in the original and unified worktrees."""
    with urlopen('http://127.0.0.1:5178/__native_ready', timeout=timeout) as r:
        if r.read(32) != b'native-v1':
            return False
    with urlopen('http://127.0.0.1:5178/lounge.html', timeout=timeout) as r:
        if b'name="npc-runtime" content="unified-v1"' not in r.read(32768):
            sys.exit('5178 正在运行其他版本的 NPC。请先关闭原联调服务，再启动统一版。')
    return True


def webcam_ready(player):
    """Reuse a native server only when it serves this checkout's preview."""
    try:
        index = (player / 'avatar-mocap/dist-preview/index.html').read_bytes()
        if not index or len(index) > 65536:
            return False
        if not unified_ready():
            return False
        with urlopen('http://127.0.0.1:4180/npc/v1/health', timeout=1) as r:
            health = json.loads(r.read(4096))
            if not isinstance(health, dict) or health.get('version') != 1:
                return False
        with urlopen('http://127.0.0.1:4180/', timeout=1) as r:
            return r.read(len(index) + 1) == index
    except (OSError, ValueError):
        return False


def open_lounge(args):
    mode = 'default' if args.webcam else 'realsense'
    url = 'http://127.0.0.1:4180/?joint=1&safe=1&scene=lounge&cam=' + mode
    if not args.webcam and not args.camera:
        url += '&voiceOnly=1'
    for _ in range(240):
        try:
            with urlopen('http://127.0.0.1:4180/npc/v1/health', timeout=1) as r:
                if json.loads(r.read(4096)).get('version') == 1:
                    show = runpy.run_path(str(ROOT / 'npc/start-lounge.py'))['show']
                    show(url)
                    return
        except (OSError, ValueError):
            pass
        time.sleep(.5)
    print('等待玩家服务超时，请检查 4180 端口。', flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--player', type=Path, default=os.environ.get('NPC_PLAYER_ROOT', ROOT))
    camera = parser.add_mutually_exclusive_group()
    camera.add_argument('--camera', action='store_true', help='RealSense RGB-D')
    camera.add_argument('--webcam', action='store_true', help='Browser webcam, without depth')
    parser.add_argument('--test', action='store_true')
    parser.add_argument('--lounge', action='store_true', help='Multiplayer NPC scene')
    args = parser.parse_args()
    player = args.player.resolve()
    launcher = player / 'tools/live-preview.py'
    if not launcher.is_file():
        sys.exit('需要 dev-player 工作树。请把玩家仓库目录拖到 start-joint.cmd 上，或用 --player 指定。')
    if args.webcam and '--webcam' not in launcher.read_text(encoding='utf-8'):
        sys.exit('此玩家目录不支持普通摄像头同窗，请使用合并后的仓库目录。')
    if args.lounge:
        preview = player / 'avatar-mocap/dist-preview/assets'
        reuse = not args.camera and not args.test and webcam_ready(player)
        if (reuse or not args.webcam) and not any(
                b'5178/lounge.html' in file.read_bytes() for file in preview.glob('index-*.js')):
            app = player / 'avatar-mocap'
            if not (app / 'node_modules/vite/dist/node/index.js').is_file():
                subprocess.run(['npm.cmd' if os.name == 'nt' else 'npm', 'ci', '--no-audit', '--no-fund'],
                               cwd=app, check=True)
            subprocess.run(['node', 'tools/prepare-camera.mjs'], cwd=app, check=True)
            subprocess.run(['node', 'handoff/build.mjs', '--preview'], cwd=app, check=True)
        if reuse:
            open_lounge(args)
            return 0
    if args.webcam and not args.test and webcam_ready(player):
        print('已找到本项目的服务，正在打开普通摄像头专用窗口。')
        sys.argv = [str(launcher), '--joint', '--webcam']
        runpy.run_path(str(launcher))['open_preview'](None, True)
        return 0
    (player / '.tmp').mkdir(exist_ok=True)
    os.environ['NPC_PLAYER_ROOT'] = str(player)
    for folder in (WEB, player / 'avatar-mocap'):
        if not (folder / 'node_modules/vite/dist/node/index.js').is_file():
            subprocess.run(['npm.cmd' if os.name == 'nt' else 'npm', 'ci', '--no-audit', '--no-fund'],
                           cwd=folder, check=True)
    subprocess.run(['node', 'scripts/prepare-avatar.mjs'], cwd=WEB, check=True)
    with subprocess.Popen(['node', 'scripts/joint-server.mjs'], cwd=WEB) as npc:
        try:
            for _ in range(100):
                if npc.poll() is not None:
                    sys.exit('NPC 启动失败，请检查 5178 端口。')
                try:
                    if unified_ready(timeout=.5):
                        break
                except OSError:
                    pass
                time.sleep(.2)
            else:
                sys.exit('NPC 启动超时。')
            # Call only the player-side entry point. joint_session() would restore the old NPC.
            sys.argv = [str(launcher), '--joint']
            if args.webcam:
                sys.argv.append('--webcam')
            elif not args.camera:
                sys.argv.append('--voice-only')
            if args.test or args.lounge:
                sys.argv.append('--test')  # suppress the original auto-open
            entry = runpy.run_path(str(launcher))['main']
            if args.lounge and not args.test:
                threading.Thread(target=open_lounge, args=(args,), daemon=True).start()
            return entry()
        finally:
            if npc.poll() is None:
                npc.terminate()


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        pass
