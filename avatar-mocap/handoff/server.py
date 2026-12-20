"""Local player input bridge and prebuilt UI. No camera data is written to disk."""
from collections import deque
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
import json, mimetypes, os, secrets, subprocess, sys, threading, time, webbrowser, http.client

ROOT=Path(__file__).resolve().parents[1]
WEB=ROOT/"dist-link"
# Local full preview is built separately and never shipped with the portable kit.
project = ROOT.parents[1]
preview = project/"avatar-mocap"/"dist-preview"
local_rs = "--rs" in sys.argv and ROOT.parent.name == "NPC-Link-v1" and (project/"depth-tool"/"rs_service.py").is_file()
if local_rs and (preview/"index.html").is_file():
    WEB = preview
HOST="127.0.0.1:4180"
BASE="http://"+HOST
events=deque(maxlen=128)
session=secrets.token_hex(8)
lock=threading.Lock()
seq=0
jobs=threading.BoundedSemaphore(2)
profile_path=Path(os.environ.get("LOCALAPPDATA",Path.home()))/"Fake_Neuro"/"calibration-v2.json"
profile_lock=threading.Lock()
import base64, queue
voice_lock=threading.Lock()
voice_worker=None
voice_path=project/"avatar-mocap"/"tools"/"local_voice.py"
voice_installed=local_rs and voice_path.exists() and (project/".tmp/voice-v2/lib/sherpa_onnx").is_dir()

def local_voice(kind,body):
    global voice_worker
    if not voice_installed:raise OSError("voice unavailable")
    with voice_lock:
        if voice_worker is None or voice_worker.poll() is not None:
            voice_worker=subprocess.Popen([sys.executable,"-B","-X","utf8",str(voice_path)],
                stdin=subprocess.PIPE,stdout=subprocess.PIPE,cwd=project)
        proc=voice_worker
        answers=queue.Queue()
        def exchange():
            try:
                proc.stdin.write(kind+b" "+base64.b64encode(body)+b"\n")
                proc.stdin.flush()
                answers.put(proc.stdout.readline())
            except OSError:
                answers.put(b"")
        threading.Thread(target=exchange,daemon=True).start()
        try:line=answers.get(timeout=18)
        except queue.Empty:
            proc.kill()
            proc.wait()
            raise OSError("voice timed out")
        if not line or line==b"!\n":raise OSError("voice failed")
        return base64.b64decode(line.strip(),validate=True)


def valid_profile(data):
    if not isinstance(data,dict) or not isinstance(data.get("enabled"),bool):return False
    rows=data.get("profile")
    if not isinstance(rows,dict):return False
    for key,row in rows.items():
        if key not in {str(i) for i in range(11)} or not isinstance(row,list):return False
        i=int(key)
        sizes=(24,) if i==10 else (10,) if i>=5 else (16,) if i==2 else (12,16)
        if len(row) not in sizes or not all(type(v) in (int,float) and abs(v)<1e9 for v in row):return False
    return True

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def reply(self,data,status=200,mime="application/json",headers=None):
        if not isinstance(data,bytes):
            data=json.dumps(data,ensure_ascii=False,allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Content-Length",str(len(data)))
        for key,value in (headers or {}).items(): self.send_header(key,value)
        self.end_headers()
        try:self.wfile.write(data)
        except OSError:pass
    def allowed(self):
        return (self.headers.get("Host")==HOST and self.headers.get("Origin",BASE)==BASE
                and self.headers.get("Sec-Fetch-Site","none") in ("same-origin","none"))
    def do_GET(self):
        if not self.allowed():return self.reply({},403)
        url=urlsplit(self.path)
        query=parse_qs(url.query)
        if url.path=="/local-profile" and local_rs:
            if self.headers.get("X-Calibration")!="v2":return self.reply({},403)
            try:
                with profile_lock:
                    data=json.loads(profile_path.read_text(encoding="utf8"))
                return self.reply(data if valid_profile(data) else {},200 if valid_profile(data) else 422)
            except FileNotFoundError:return self.reply({})
            except (OSError,ValueError):return self.reply({},500)
        if url.path in ("/npc/v1/health","/npc/v1/events"):
            try:after=max(0,int(query.get("after",["0"])[0]))
            except ValueError:return self.reply({},400)
            with lock:
                now=time.monotonic()
                while events and now-events[0][0]>60: events.popleft()
                data=dict(version=1,session=session,latest=seq,oldest=events[0][1]["id"] if events else seq+1)
                if url.path.endswith("events"):
                    data["events"]=[event for _,event in events if event["id"]>after]
            return self.reply(data)
        if url.path=="/api/rs/rgbd":
            conn=http.client.HTTPConnection("127.0.0.1",8091,timeout=2)
            try:
                after=int(query.get("after",["0"])[0])
                conn.request("GET","/rgbd?after="+str(after))
                r=conn.getresponse()
                return self.reply(r.read(),r.status,"application/octet-stream",{"X-Capture-Ms":r.getheader("X-Capture-Ms","0")})
            except (OSError,ValueError,http.client.HTTPException):return self.reply({},503)
            finally:conn.close()
        file=(WEB/(url.path.lstrip("/") or "index.html")).resolve()
        if not file.is_relative_to(WEB) or not file.is_file():return self.reply({},404)
        mime={".js":"text/javascript",".css":"text/css",".wasm":"application/wasm",".html":"text/html; charset=utf-8"}.get(file.suffix) or mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        self.reply(file.read_bytes(),mime=mime)
    def do_POST(self):
        global seq
        if not self.allowed() or self.headers.get("Origin")!=BASE:return self.reply({},403)
        if self.path=="/local-profile" and local_rs:
            if self.headers.get("X-Calibration")!="v2":return self.reply({},403)
            try:
                size=int(self.headers.get("Content-Length","0"))
                if not 0<size<=24576:return self.reply({},413)
                data=json.loads(self.rfile.read(size))
                if not valid_profile(data):return self.reply({},400)
                with profile_lock:
                    profile_path.parent.mkdir(exist_ok=True,parents=True)
                    tmp=profile_path.with_suffix(".tmp")
                    tmp.write_text(json.dumps(dict(profile=data["profile"],enabled=data["enabled"]),allow_nan=False),encoding="utf8")
                    os.replace(tmp,profile_path)
                return self.reply({"ok":True})
            except (ValueError,TypeError):return self.reply({},400)
            except OSError:return self.reply({},500)
        jobs_by_path={"/local-speech":"transcribe.py","/local-meaning":"meaning.py"}
        if self.path not in jobs_by_path and self.path not in ("/npc/v1/events","/local-tts"):return self.reply({},404)
        audio=self.path=="/local-speech"
        if self.headers.get_content_type()!=("application/octet-stream" if audio else "application/json"):return self.reply({},415)
        try:
            size=int(self.headers["Content-Length"])
            if not 0<size<=(480000 if audio else 131072):return self.reply({},413)
            body=self.rfile.read(size)
            if self.path=="/npc/v1/events":
                e=json.loads(body)
                if not isinstance(e,dict) or e.get("version")!=1 or e.get("kind") not in ("text","motion","voice") or not isinstance(e.get("text"),str) or not isinstance(e.get("actions"),list) or not all(isinstance(a,str) for a in e["actions"]):return self.reply({},400)
                json.dumps(e,allow_nan=False,ensure_ascii=False).encode()
                with lock:
                    seq+=1
                    e.update(id=seq,session=session)
                    events.append((time.monotonic(),e))
                return self.reply(dict(id=e["id"],session=session))
            if not jobs.acquire(False):return self.reply({},429)
            try:
                if self.path=="/local-tts":
                    req=json.loads(body)
                    if not isinstance(req,dict) or not isinstance(req.get("text"),str) or not 0<len(req["text"].strip())<=320 or req.get("sid") not in (3,5,19,36) or type(req.get("speed")) not in (float,int) or not .8<=req["speed"]<=1.3:
                        return self.reply({},400)
                    return self.reply(local_voice(b"tts",body),mime="audio/wav")
                if audio and voice_installed and size>=3200 and size%2==0:
                    try:
                        return self.reply(local_voice(b"asr",body))
                    except (OSError,ValueError):
                        print("SenseVoice unavailable, using Vosk",flush=True)
                result=subprocess.run([sys.executable,"-B","-X","utf8",str(ROOT/"tools"/jobs_by_path[self.path])],cwd=ROOT.parent,input=body,stdout=subprocess.PIPE,timeout=25,check=True)
                return self.reply(result.stdout)
            finally:jobs.release()
        except (ValueError,TypeError):return self.reply({},400)
        except (OSError,subprocess.SubprocessError):return self.reply({},503)

if __name__=="__main__":
    if os.name=="nt":
        try:
            import ctypes
            ctypes.windll.kernel32.SetErrorMode(3)
        except ImportError:
            print("Native DLLs unavailable. Run 04-Check.bat.")
    server=ThreadingHTTPServer(("127.0.0.1",4180),Handler)
    rs="--rs" in sys.argv
    child=None
    try:
        if rs and "--external-rs" not in sys.argv:
            child=subprocess.Popen([sys.executable,str(ROOT.parent/"depth-tool"/"rs_service.py"),"8091",str(ROOT.parent/".tmp")],env={**os.environ,"RS_NO_EXPORT":"1"})
        print("NPC Link:",BASE,"  Ctrl+C to stop",flush=True)
        if "--test" not in sys.argv:webbrowser.open(BASE+("/?cam=realsense" if rs else "/?cam=default"))
        server.serve_forever()
    except KeyboardInterrupt:pass
    finally:
        server.server_close()
        if voice_worker and voice_worker.poll() is None:voice_worker.terminate()
        if child and child.poll() is None:child.terminate()
