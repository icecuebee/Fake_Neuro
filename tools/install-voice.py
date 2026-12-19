"""Install the optional local models with 64-bit Windows Python 3.12."""
import hashlib
from pathlib import Path
import subprocess
import sys
import tarfile
import urllib.request

if sys.version_info[:2] != (3, 12) or sys.platform != "win32" or sys.maxsize <= 2**32:
    raise SystemExit("Use Windows x64 Python 3.12 to match NPC-Link-v1/runtime")
root = Path(__file__).resolve().parents[1] / ".tmp" / "voice-v2"
root.mkdir(parents=True, exist_ok=True)
for kind, name, digest, marker in [
    ("asr", "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17",
     "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e", "model.int8.onnx"),
    ("tts", "kokoro-multi-lang-v1_1",
     "b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed", "voices.bin"),
]:
    archive = root / (kind + ".tar.bz2")
    if not archive.exists():
        url = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/{kind}-models/{name}.tar.bz2"
        tmp = archive.with_suffix(".part")
        urllib.request.urlretrieve(url, tmp)
        tmp.replace(archive)
    with archive.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != digest:
            raise SystemExit(f"Checksum mismatch. Move {archive} aside and retry.")
    if not (root / name / marker).is_file() or not (root / name / "tokens.txt").is_file():
        with tarfile.open(archive, "r:bz2") as models:
            models.extractall(root, filter="data")
lib = root / "lib"
if not (lib / "sherpa_onnx/lib/onnxruntime.dll").exists() or not (lib / "sherpa_onnx/__init__.py").exists():
    subprocess.check_call([sys.executable, "-m", "pip", "install", "--no-deps",
                           "--target", str(lib), "--upgrade",
                           "sherpa-onnx==2.0.4", "sherpa-onnx-core==2.0.4"])
print("Local voice models ready. Restart RealSense-NPC.cmd.")
