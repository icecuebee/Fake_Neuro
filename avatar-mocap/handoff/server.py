"""Local player input bridge and prebuilt UI. No camera data is written to disk."""
from collections import deque
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
import json, mimetypes, os, secrets, subprocess, sys, threading, time, webbrowser, http.client

ROOT=Path(__file__).resolve().parents[1]
WEB=ROOT/"dist-link"
HOST="127.0.0.1:4180"
BASE="http://"+HOST
events=deque(maxlen=128)
session=secrets.token_hex(8)
lock=threading.Lock()
seq=0
jobs=threading.BoundedSemaphore(2)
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
        jobs_by_path={"/local-speech":"transcribe.py","/local-meaning":"meaning.py"}
        if self.path not in jobs_by_path and self.path!="/npc/v1/events":return self.reply({},404)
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
        if rs:
            child=subprocess.Popen([sys.executable,str(ROOT.parent/"depth-tool"/"rs_service.py"),"8091",str(ROOT.parent/".tmp")],env={**os.environ,"RS_NO_EXPORT":"1"})
        print("NPC Link:",BASE,"  Ctrl+C to stop",flush=True)
        if "--test" not in sys.argv:webbrowser.open(BASE+("/?cam=realsense" if rs else "/?cam=default"))
        server.serve_forever()
    except KeyboardInterrupt:pass
    finally:
        server.server_close()
        if child and child.poll() is None:child.terminate()
