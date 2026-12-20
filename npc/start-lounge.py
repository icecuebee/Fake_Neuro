"""Launch only the local lounge. Never take over another service or start sensors."""
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import urlopen
import webbrowser

WEB = Path(__file__).resolve().parent / 'npc-web'
URL = 'http://127.0.0.1:5186/lounge.html'


def ready():
    try:
        with urlopen(URL, timeout=1) as response:
            return response.geturl() == URL and b'/src/lounge/main.js' in response.read(32768)
    except OSError:
        return False


def show(url=URL):
    print('多人场景', url, flush=True)
    if '--check' in sys.argv and url == URL:
        return
    for folder, exe in [('ProgramFiles', 'Google/Chrome/Application/chrome.exe'),
                        ('ProgramFiles(x86)', 'Microsoft/Edge/Application/msedge.exe')]:
        browser = Path(os.environ.get(folder, '')) / exe
        if browser.is_file() and os.environ.get('LOCALAPPDATA'):
            profile = Path(os.environ['LOCALAPPDATA']) / 'Fake_Neuro' / 'JointBrowser'
            subprocess.Popen([str(browser), '--user-data-dir=' + str(profile),
                              '--no-first-run', '--no-default-browser-check', '--new-window', url])
            return
    webbrowser.open_new(url)


def main():
    if ready():
        show()
        return
    vite = WEB / 'node_modules/vite/bin/vite.js'
    if not vite.is_file():
        subprocess.run(['npm.cmd' if os.name == 'nt' else 'npm', 'ci', '--no-audit', '--no-fund'],
                       cwd=WEB, check=True)
    subprocess.run(['node', 'scripts/prepare-avatar.mjs'], cwd=WEB, check=True)
    with subprocess.Popen(['node', str(vite), '--host', '127.0.0.1', '--port', '5186',
                           '--strictPort'], cwd=WEB) as server:
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise SystemExit('启动失败，请检查端口 5186 是否被其他程序占用。')
                if ready():
                    show()
                    if '--check' not in sys.argv:
                        print('体验期间请保留此窗口。按 Ctrl+C 关闭客厅。', flush=True)
                        server.wait()
                    return
                time.sleep(.2)
            raise SystemExit('客厅没有及时响应，请查看上方报错。')
        except KeyboardInterrupt:
            pass
        finally:
            if server.poll() is None:
                server.terminate()


if __name__ == '__main__':
    main()
