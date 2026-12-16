import os,sys,subprocess,time,json,ctypes
from pathlib import Path
from urllib.request import build_opener, ProxyHandler
ctypes.windll.kernel32.SetErrorMode(3)
tmp=Path(__file__).resolve().parents[2]/".tmp"
root=Path((tmp/"npc-test-location.txt").read_text("utf8"))
assert tmp in root.parents and root.name=="NPC-Link-v1"
html=root/"avatar-mocap/dist-link/index.html"
saved=html.read_bytes()
children=[]
http=build_opener(ProxyHandler({}))
try:
    html.write_bytes(saved+"""<script>
    const timer=setInterval(()=>{
    const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='发送测试事件');
    if(button){clearInterval(timer);button.click();}
    },100);
    </script>""".encode())
    os.chdir(root)
    server=subprocess.Popen([str(root/"runtime/python.exe"),"-B","-X","utf8","avatar-mocap/handoff/server.py","--test"],stdout=subprocess.DEVNULL)
    children.append(server)
    time.sleep(.8)
    assert server.poll() is None
    chrome=subprocess.Popen([r"C:\Program Files\Google\Chrome\Application\chrome.exe","--headless","--disable-background-networking","--no-first-run","--user-data-dir="+str(root.parent/"chrome-test"),"http://127.0.0.1:4180/?cam=default"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    children.append(chrome)
    for _ in range(30):
        time.sleep(.35)
        events=json.load(http.open("http://127.0.0.1:4180/npc/v1/events?after=0",timeout=2))["events"]
        if events:break
    assert len(events)==1 and events[0]["utterance"]=="你好，NPC"
    example=json.loads((root/"sample.json").read_text("utf8"))["events"][0]
    for key in ["version","kind","actions","utterance","text","provider","analysis"]:
        assert example[key]==events[0][key],key
    print("Browser button -> event -> HTTP sample verified")
finally:
    for child in children:
        if child.poll() is None:child.terminate()
    html.write_bytes(saved)
