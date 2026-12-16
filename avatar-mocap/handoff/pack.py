from pathlib import Path
import shutil,zipfile,sysconfig,json
base=Path(__file__).resolve().parents[1]
root=base.parent
out=root/"NPC-Link-v1"
app=out/"avatar-mocap"
runtime=out/"runtime"
site=Path(sysconfig.get_path("purelib"))
def copy(a,b):
    if a.is_dir():
        shutil.copytree(a,b,dirs_exist_ok=True,ignore=shutil.ignore_patterns("__pycache__","*.pyc","*.log","tests","test","*.env","*.map","*.local"))
    else:
        b.parent.mkdir(parents=True,exist_ok=True)
        shutil.copy2(a,b)
with zipfile.ZipFile(root/".tmp/npc-python312.zip") as z:z.extractall(runtime)
(runtime/"python312._pth").write_text("python312.zip\n.\nlibs\n../avatar-mocap/tools\n../.pylibs\nimport site\n")
for name in ("numpy","numpy.libs","onnxruntime","flatbuffers","packaging"):
    copy(site/name,runtime/"libs"/name)
    for folder in site.glob(name+"-*.dist-info"):
        for a in folder.rglob("*"):
            if a.is_file() and ("license" in a.name.lower() or a.name=="METADATA"):
                copy(a,runtime/"libs"/a.relative_to(site))
for lib in ["PIL","pyrealsense2"]:
    copy(root/".pylibs"/lib,out/".pylibs"/lib)
for a in (root/".pylibs").glob("*.dist-info"):
    copy(a,out/".pylibs"/a.name)
for a in (root/".tmp/speech-libs/vosk").glob("*.dll"):
    copy(a,out/".tmp/speech-libs/vosk"/a.name)
for a in (root/".tmp/speech-libs").glob("*.dist-info"):
    copy(a,out/".tmp/speech-libs"/a.name)
copy(root/".tmp/vosk-model-small-cn-0.22",out/".tmp/vosk-model-small-cn-0.22")
copy(root/"depth-tool/rs_service.py",out/"depth-tool/rs_service.py")
for name in ["handoff/build.mjs","handoff/server.py","handoff/main.tsx","handoff/style.css","handoff/index.html","src/assets/icons","src/lib","src/hooks","src/index.css","tools/prepare-camera.mjs","tools/meaning.py","tools/transcribe.py","tools/prosody.py","tools/test-signs.mjs","tools/test-personal.mjs","tools/test-prosody.py","tools/test-fusion.mjs","package-lock.json","LICENSE","tsconfig.app.json","public/face_landmarker.task","local-models/bge-small-zh","dist-link/assets","dist-link/face-wasm","dist-link/holistic","dist-link/face_landmarker.task","dist-link/index.html"]:
    copy(base/name,app/name)
for name in ("camera-widget","personal-panel","player-input","semantic-panel","speech-report"):
    file=Path("src/components")/(name+".tsx")
    copy(base/file,app/file)
for lib in ["react","react-dom","scheduler","zustand","tailwindcss","@mediapipe/holistic","@mediapipe/tasks-vision","@mediapipe/drawing_utils"]:
    for a in (base/"node_modules"/lib).glob("LICENSE*"):copy(a,out/"licenses"/lib/a.name)
package=json.loads((base/"package.json").read_text("utf8"))
package["scripts"]={"build":"node tools/prepare-camera.mjs && node handoff/build.mjs"}
(app/"package.json").write_text(json.dumps(package,indent=2))
for name in ["README.md","AGENTS.md","API.md","sample.json","THIRD-PARTY.md","check.py"]:
    copy(base/"handoff"/name,out/name)
voice=app/"tools/transcribe.py"
voice.write_text(voice.read_text("utf8").replace('str(assets / "vosk-model-small-cn-0.22").encode()', 'b".tmp/vosk-model-small-cn-0.22"'),"utf8")
for ext in ("py","mjs"):copy(base/"handoff"/("receiver."+ext),out/("receiver."+ext))
for name,command in [("01-Start","avatar-mocap\\handoff\\server.py"),("02-Receive","receiver.py"),("04-Check","check.py"),("03-RealSense","avatar-mocap\\handoff\\server.py --rs")]:
    (out/(name+".bat")).write_text('@echo off\ncd /d "%~dp0"\nchcp 65001 >nul\nset PYTHONUTF8=1\n"runtime\\python.exe" -B -X utf8 '+command+'\npause\n',encoding="ascii")
print(out)
