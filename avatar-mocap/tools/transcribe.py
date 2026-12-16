"""Decode a single 16 kHz mono PCM utterance from stdin. No audio files."""
import ctypes as c
import json, os, sys
from pathlib import Path

assets = Path(__file__).resolve().parents[2] / ".tmp"
dll_dir = assets / "speech-libs" / "vosk"
pcm = sys.stdin.buffer.read(480001)
if not 3200 <= len(pcm) <= 480000 or len(pcm) % 2:
    raise ValueError("Invalid audio length")
with os.add_dll_directory(str(dll_dir)):
    lib = c.CDLL(str(dll_dir / "libvosk.dll"))
P = c.c_void_p
S = c.c_char_p

def bind(name, result, *args):
    fn = getattr(lib, "vosk_" + name)
    fn.argtypes = args
    fn.restype = result
    return fn

bind("set_log_level", None, c.c_int)(-1)
model = bind("model_new", P, S)(str(assets / "vosk-model-small-cn-0.22").encode())
if not model:
    raise RuntimeError("Missing model")
rec = bind("recognizer_new", P, P, c.c_float)(model, 16000)
if not rec:
    raise RuntimeError("Decoder unavailable")
accept = bind("recognizer_accept_waveform", c.c_int, P, S, c.c_int)
result = bind("recognizer_result", S, P)
bind("recognizer_set_words", None, P, c.c_int)(rec, 1)
parts = []
for i in range(0, len(pcm), 4000):
    chunk = pcm[i:i+4000]
    if accept(rec, chunk, len(chunk)) == 1:
        parts.append(json.loads(result(rec)))
parts.append(json.loads(bind("recognizer_final_result", S, P)(rec)))
text = "".join(part.get("text","") for part in parts).replace(" ", "")
words = [w for part in parts for w in part.get("result", [])]
try:
    from prosody import analyze
    speech = analyze(pcm, words)
except Exception as exc:
    print("Acoustic analysis unavailable:",type(exc).__name__,file=sys.stderr)
    speech = None
print(json.dumps({"text":text, "speech":speech}))
