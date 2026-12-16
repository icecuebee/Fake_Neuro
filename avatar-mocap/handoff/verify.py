import subprocess,os,time,sys,json,ctypes,tempfile
from pathlib import Path
from urllib.request import build_opener,ProxyHandler,Request
ctypes.windll.kernel32.SetErrorMode(3)
tmp=Path(__file__).resolve().parents[2]/".tmp"
root=Path((tmp/"npc-test-location.txt").read_text("utf8"))
assert tmp in root.parents and root.name=="NPC-Link-v1"
os.chdir(root)
os.environ["PATH"]=os.environ["SystemRoot"]+"\\System32;"+os.environ["SystemRoot"]
base="http://127.0.0.1:4180"
http=build_opener(ProxyHandler({}))
def run(*args):
    return subprocess.Popen([str(root/"runtime/python.exe"),"-B","-X","utf8",*args],stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
def request(path,data=None):
    headers={"Origin":base,"Content-Type":"application/octet-stream" if isinstance(data,bytes) else "application/json"}
    if data is not None and not isinstance(data,bytes):data=json.dumps(data).encode()
    with http.open(Request(base+path,data=data,headers=headers),timeout=18) as r:return json.load(r)
check=run("check.py")
output=check.communicate(timeout=22)[0].decode("utf8","replace")
print(output,flush=True)
assert output.count("OK")>=4
server=run("avatar-mocap/handoff/server.py","--test")
children=[server]
try:
    time.sleep(.7)
    assert server.poll() is None
    assert request("/npc/v1/health")["latest"]==0
    assert b"script" in http.open(base+"/").read()
    rec=run("receiver.py")
    children.append(rec)
    sample=json.loads(Path("sample.json").read_text("utf8"))["events"][0]
    assert request("/npc/v1/events",sample)["id"]==1
    result=request("/npc/v1/events?after=0")
    assert result["events"][0]["text"]==sample["text"]
    assert not request("/npc/v1/events?after=1")["events"]
    audio=request("/local-speech",(tmp/"speech-check.pcm").read_bytes())
    assert audio["text"]=="你好今天天气很好" and audio["speech"]["pitch"]>0
    ai=request("/local-meaning",{"text":"真的吗","cues":"瞪眼，尾音上扬"})
    assert ai["intent"]=="请求确认"
    rec.terminate()
    raw=rec.communicate(timeout=4)[0].decode("utf8","replace")
    assert sample["text"] in raw,repr(raw)
    print("HTTP events, cursor, receiver, audio, BGE passed")
finally:
    for child in children:
        if child.poll() is None:child.terminate()
