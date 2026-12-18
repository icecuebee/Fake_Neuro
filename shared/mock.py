"""Loopback simulator and fixtures for the real v1 HTTP handler."""
import copy
import json
import sys
import threading
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "avatar-mocap/handoff"
sys.path.insert(0, str(SOURCE))
import server


def cases():
    event = json.loads((SOURCE / "sample.json").read_text(encoding="utf8"))["events"][0]
    for k in ("session", "id"):
        del event[k]
    yield copy.deepcopy(event)
    event.update(kind="motion", provider="动作", utterance="", actions=["双手比心"],
                 text="玩家双手比心。")
    event["analysis"].update(interpretation="", evidence=[])
    yield copy.deepcopy(event)
    event.update(kind="voice", provider="语音", utterance="再见", actions=["右手挥手"],
                 text="玩家右手挥手，说「再见」。")
    yield event


def send(event):
    req = Request(server.BASE + "/npc/v1/events", json.dumps(event).encode(),
                  {"Content-Type": "application/json", "Origin": server.BASE})
    with urlopen(req, timeout=3) as res:
        return json.load(res)


if __name__ == "__main__":
    # Only expose the event API, never the inference or static endpoints.
    class EventsOnly(server.Handler):
        def do_GET(self):
            if self.path.split("?")[0] in ("/npc/v1/events", "/npc/v1/health"):
                return super().do_GET()
            self.reply({}, 404)

        def do_POST(self):
            if self.path == "/npc/v1/events":
                return super().do_POST()
            self.reply({}, 404)

    with server.ThreadingHTTPServer(("127.0.0.1", 4180), EventsOnly) as http:
        threading.Thread(target=http.serve_forever, daemon=True).start()
        while True:
            for item in cases():
                if input("Enter = " + item["kind"] + ", q = quit > ").strip() == "q":
                    sys.exit()
                item["at"] = int(server.time.time() * 1000)
                print(send(item))
