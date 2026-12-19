"""Prepare the tested NPC revision without modifying either developer's checkout."""
from pathlib import Path
import io
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
BASE = "fd5ecf0363cff9ff1d6f90cd7f42816020248cf7"
PATCH = ROOT / "tools/npc-panels-fd5ecf0.patch"
CACHE = ROOT / ".tmp/npc-fd5ecf0"


def git(*args, **kwargs):
    return subprocess.run(["git", *args], cwd=ROOT, **kwargs)


def prepare(dest=CACHE):
    dest = dest.resolve()
    rel = dest.relative_to(ROOT).as_posix()
    if not rel.startswith(".tmp/"):
        raise ValueError("NPC staging must be under .tmp/")
    dest.parent.mkdir(exist_ok=True)
    if not dest.exists():
        if git("cat-file", "-e", BASE+"^{commit}", stderr=subprocess.DEVNULL).returncode:
            git("fetch", "origin", "dev-npc", check=True)
        archive = git("archive", "--format=zip", BASE, "npc/npc-web",
                      check=True, stdout=subprocess.PIPE).stdout
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            temp = Path(tmp)
            with zipfile.ZipFile(io.BytesIO(archive)) as src:
                src.extractall(temp)
            git("-c", "core.autocrlf=false", "apply", "--directory="+temp.relative_to(ROOT).as_posix(),
                str(PATCH), check=True)
            dest.mkdir()
            (temp / "npc").rename(dest / "npc")
    npc = dest / "npc/npc-web"
    if not (npc / "src/interaction/room.js").is_file():
        raise RuntimeError(f"NPC 副本不完整，已保留现场：{dest}")
    models = ROOT / "avatar-mocap/src/assets/models"
    for name, source in (("avatar","8087383217573817818"), ("player-preview","3859814441197244330")):
        target = npc / f"public/{name}.vrm"
        if not target.exists():
            target.parent.mkdir(exist_ok=True)
            shutil.copyfile(models / f"{source}.vrm", target)
    return npc


if __name__ == "__main__":
    print(prepare())
