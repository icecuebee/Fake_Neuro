from pathlib import Path
import zipfile,hashlib,tempfile,shutil
base=Path(__file__).resolve().parents[1]
out=base.parent/"NPC-Link-v1"
zip_path=out.with_suffix(".zip")
license=base/"node_modules/@dimforge/rapier3d-compat/LICENSE"
if "Apache License" in license.read_text("utf8")[:250]:
    shutil.copy2(license,out/"licenses/Apache-2.0.txt")
with zipfile.ZipFile(zip_path,"w",zipfile.ZIP_DEFLATED,compresslevel=4) as z:
    for p in sorted(out.rglob("*")):
        if not p.is_file():continue
        if p.parent==out/"avatar-mocap/dist-link/assets" and not (base/"dist-link/assets"/p.name).exists():continue
        assert p.suffix.lower() not in {".env",".pyc",".log",".jsonl",".pcm",".wav",".vrm",".jpg",".mp4",".fbx",".glb"} and p.name not in {".env","vmc-calibration.json","depth.bin","depth.json"}
        z.write(p,p.relative_to(out.parent))
print(zip_path,zip_path.stat().st_size,hashlib.sha256(zip_path.read_bytes()).hexdigest())
test=base.parent/".tmp"/("npc-extracted-"+__import__("uuid").uuid4().hex[:8])
with zipfile.ZipFile(zip_path) as z:
    z.extractall(test)
    print("Files verified",len(z.namelist()))
(base.parent/".tmp/npc-test-location.txt").write_text(str(test/out.name),"utf8")
