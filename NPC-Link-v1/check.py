import ctypes,sys,subprocess,json
from pathlib import Path
ctypes.windll.kernel32.SetErrorMode(3)
root=Path(__file__).resolve().parent
for name,cmd,data in [
 ("RealSense/Pillow",["-c","import pyrealsense2,PIL.Image"],b""),
 ("BGE",["avatar-mocap/tools/meaning.py"],json.dumps({"text":"你好"}).encode()),
 ("Vosk",["avatar-mocap/tools/transcribe.py"],bytes(32000))]:
    r=subprocess.run([sys.executable,"-B","-X","utf8",*cmd],input=data,cwd=root,capture_output=True)
    ok=r.returncode==0 and (name!="Vosk" or json.loads(r.stdout).get("speech") is not None)
    print(name, "OK" if ok else ("FAILED "+str(r.returncode)+" "+r.stderr.decode("utf8","replace")[-300:]))
print("Web UI", "OK" if (root/"avatar-mocap/dist-link/index.html").exists() else "MISSING")
