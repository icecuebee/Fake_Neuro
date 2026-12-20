"""Local CPU speech models. Only in-memory PCM crosses the HTTP boundary."""
from pathlib import Path
import io, sys, threading, wave, re
from functools import lru_cache
root=Path(__file__).resolve().parents[2]/".tmp"/"voice-v2"
sys.path.insert(0,str(root/"lib"))
import os, ctypes
if os.name=="nt":
    ctypes.windll.kernel32.SetErrorMode(3)
    native=root/"lib"/"sherpa_onnx"/"lib"
    dll_path=os.add_dll_directory(str(native))
    ort=ctypes.WinDLL(str(native/"onnxruntime.dll"))
import numpy as np
import sherpa_onnx as sherpa
sys.path.insert(0,str(Path(__file__).resolve().parent))
from prosody import analyze

asr_lock=threading.Lock()
tts_lock=threading.Lock()

@lru_cache(maxsize=1)
def recognizer():
    folder=root/"sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
    return sherpa.OfflineRecognizer.from_sense_voice(model=str(folder/"model.int8.onnx"),
        tokens=str(folder/"tokens.txt"),language="zh",use_itn=True,num_threads=3)

@lru_cache(maxsize=1)
def synth():
    d=root/"kokoro-multi-lang-v1_1"
    # kaldifst on Windows cannot open a Chinese absolute path. The worker
    # runs inside the same repository, so use a relative path for FST files.
    fst_dir=Path(os.path.relpath(d)) if os.name=="nt" and d.drive==Path.cwd().drive else d
    k=sherpa.OfflineTtsKokoroModelConfig(model=str(d/"model.onnx"),voices=str(d/"voices.bin"),
        tokens=str(d/"tokens.txt"),
        lexicon=str(d/"lexicon-us-en.txt")+","+str(d/"lexicon-zh.txt"))
    cfg=sherpa.OfflineTtsConfig(model=sherpa.OfflineTtsModelConfig(kokoro=k,num_threads=3),
        rule_fsts=",".join(str(fst_dir/f) for f in ("phone-zh.fst","date-zh.fst","number-zh.fst")))
    if not cfg.validate():raise ValueError("Kokoro configuration")
    return sherpa.OfflineTts(cfg)

def recognize(pcm):
    signal=np.frombuffer(pcm,dtype="<i2").astype(np.float32)/32768
    with asr_lock:
        model=recognizer()
        stream=model.create_stream()
        stream.accept_waveform(16000,signal)
        model.decode_stream(stream)
        result=stream.result
        text=re.sub(r"<\|.*?\|>","",result.text).strip()
        pairs=[(t.replace("▁","").strip(),at) for t,at in zip(result.tokens,result.timestamps)
               if not t.startswith("<") and re.search(r"\w",t)]
    words=[]
    for i,(token,at) in enumerate(pairs):
        end=pairs[i+1][1] if i+1<len(pairs) else len(signal)/16000
        words.append(dict(word=token,start=at,end=min(end,at+.32)))
    return dict(text=text,speech=analyze(pcm,words),engine="SenseVoice")

def render(text,sid,speed):
    with tts_lock:
        audio=synth().generate(text,sid=sid,speed=speed)
        pcm=(np.clip(audio.samples,-1,1)*32767).astype("<i2")
        if not pcm.size:raise ValueError("Empty audio")
        out=io.BytesIO()
        with wave.open(out,"wb") as w:
            w.setparams((1,2,audio.sample_rate,0,"NONE",""))
            w.writeframes(pcm.tobytes())
        return out.getvalue()


if __name__=="__main__":
    import json,base64
    # A native runtime failure must not stop the camera or the event server.
    for raw in sys.stdin.buffer:
        try:
            kind, encoded=raw.split(b" ",1)
            data=base64.b64decode(encoded)
            if kind==b"asr":
                result=json.dumps(recognize(data),allow_nan=False).encode()
            elif kind==b"tts":
                req=json.loads(data)
                result=render(req["text"],req["sid"],req["speed"])
            else:
                raise ValueError()
            sys.stdout.buffer.write(base64.b64encode(result)+b"\n")
        except Exception as error:
            print("Local voice:",type(error).__name__,file=sys.stderr)
            sys.stdout.buffer.write(b"!\n")
        sys.stdout.buffer.flush()
