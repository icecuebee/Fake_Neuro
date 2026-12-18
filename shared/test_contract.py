import json
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import urlopen
from mock import server, cases, send, SOURCE, ROOT


class Contract(unittest.TestCase):
    def test_http(self):
        schema = json.loads((ROOT / "shared/event-schema.json").read_text())
        http = self.enterContext(server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler))
        server.HOST = "127.0.0.1:" + str(http.server_port)
        server.BASE = "http://" + server.HOST
        threading.Thread(target=http.serve_forever, daemon=True).start()
        self.addCleanup(http.shutdown)
        def get(path):
            with urlopen(server.BASE + "/npc/v1/" + path, timeout=3) as response:
                return json.load(response)
        health = get("health")
        self.assertEqual(health["latest"], 0)
        for i, event in enumerate(cases(), 1):
            self.assertEqual(send(event), {"id": i, "session": health["session"]})
        batch = get("events?after=0")
        self.assertEqual(batch["version"], 1)
        self.assertEqual([e["kind"] for e in batch["events"]], ["text", "motion", "voice"])
        self.assertEqual(get("events?after=1")["events"], batch["events"][1:])
        self.assertEqual(get("events?after=3")["events"], [])
        for i, e in enumerate(batch["events"], 1):
            self.assertEqual(e["id"], i)
            self.assertEqual(e["session"], health["session"])
            self.assertTrue(set(schema["required"]) <= e.keys())
            self.assertEqual(e["version"], schema["properties"]["version"]["const"])
            self.assertIn(e["kind"], schema["properties"]["kind"]["enum"])
            for k, spec in schema["properties"].items():
                if "type" in spec:
                    self.assertIs(type(e[k]), dict(integer=int, string=str, array=list, object=dict)[spec["type"]])
            self.assertTrue(all(isinstance(a, str) for a in e["actions"]))
        for invalid in (dict(kind="invalid"), dict(version=2), dict(actions=[42])):
            with self.assertRaises(HTTPError) as err:
                send(dict(next(cases()), **invalid))
            self.assertEqual(err.exception.code, 400)
        self.assertEqual(get("health")["latest"], 3)


if __name__ == "__main__":
    unittest.main()
