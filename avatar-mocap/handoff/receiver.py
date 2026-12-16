"""Python 3 stdlib. Replace handle() with your NPC dispatcher."""
import json, time
from urllib.request import build_opener,ProxyHandler
http=build_opener(ProxyHandler({}))
def handle(event):
    analysis=event.get("analysis") or {}
    print(event["id"],event["kind"],event["text"],analysis.get("interpretation",""),flush=True)

def run():
    session=None
    cursor=0
    while True:
        try:
            with http.open("http://127.0.0.1:4180/npc/v1/events?after="+str(cursor),timeout=2) as res:
                batch=json.load(res)
        except (OSError,ValueError):
            time.sleep(1)
            continue
        if session!=batch["session"]:
            session=batch["session"]
            cursor=0
            continue
        if cursor<batch["oldest"]-1:
            print("Some events expired",flush=True)
            cursor=batch["oldest"]-1
        for event in batch["events"]:
            if event["id"]>cursor:
                handle(event)
                cursor=event["id"]
        time.sleep(.15)

if __name__=="__main__":
    try:run()
    except KeyboardInterrupt:pass
