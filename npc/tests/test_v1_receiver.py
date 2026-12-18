"""Exercise the published receiver against shared/mock.py. Requires free loopback port 4180."""
import json
import queue
import subprocess
import sys
import threading
import time
import unittest
from contextlib import ExitStack, contextmanager
from pathlib import Path
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[2]
HTTP = build_opener(ProxyHandler({}))


def events(after):
    url = f"http://127.0.0.1:4180/npc/v1/events?after={after}"
    with HTTP.open(url, timeout=3) as response:
        return json.load(response)


@contextmanager
def process(script):
    # The embeddable Windows Python does not put the script directory on sys.path.
    bootstrap = (
        "import runpy,sys; sys.path.insert(0,'shared'); "
        "runpy.run_path(sys.argv[1],run_name='__main__')"
    )
    child = subprocess.Popen(
        [sys.executable, "-B", "-X", "utf8", "-u", "-c", bootstrap, script],
        cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        text=True, encoding="utf-8",
    )
    output = queue.Queue()

    def read_lines():
        for line in child.stdout:
            output.put(line.strip())
        output.put(None)

    reader = threading.Thread(target=read_lines, daemon=True)
    reader.start()
    try:
        yield child, output
    finally:
        if child.poll() is None:
            child.terminate()
        child.wait(timeout=5)
        reader.join(timeout=2)
        child.stdout.close()
        child.stdin.close()


@contextmanager
def simulate(count):
    with process("shared/mock.py") as (child, output):
        child.stdin.write("\n" * count)
        child.stdin.flush()
        # Only read HTTP after our simulator has bound the port and confirmed its sends.
        for _ in range(count):
            if output.get(timeout=6) is None:
                raise RuntimeError("Simulator exited. Check whether port 4180 is free.")
        yield events(0)
        if child.poll() is not None:
            raise RuntimeError("Simulator exited before the connection test finished.")


class ReceiverTest(unittest.TestCase):
    def assert_received_once(self, output, batch):
        for event in batch["events"]:
            guess = event["analysis"].get("interpretation") or ""
            expected = f"{event['id']} {event['kind']} {event['text']} {guess}".strip()
            self.assertEqual(output.get(timeout=6), expected)
        # Observe several extra 150 ms polls, including the empty response.
        with self.assertRaises(queue.Empty):
            output.get(timeout=0.65)

    def test_input_and_restart(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        with simulate(3) as first:
            text, motion, voice = first["events"]
            self.assertEqual([e["kind"] for e in first["events"]], ["text", "motion", "voice"])
            self.assertEqual(text["utterance"], "你好，NPC")
            self.assertEqual(text["actions"], ["右手挥手", "微笑"])
            self.assertEqual(text["analysis"]["interpretation"], "可能在打招呼")
            self.assertEqual(motion["utterance"], "")
            self.assertEqual(motion["actions"], ["双手比心"])
            self.assertFalse(motion["analysis"]["interpretation"])
            self.assertEqual(voice["utterance"], "再见")
            self.assertEqual(voice["actions"], ["右手挥手"])
            self.assertEqual(events(0), first)
            self.assertEqual(events(1)["events"], [motion, voice])
            self.assertEqual(events(3)["events"], [])
            receiver, output = stack.enter_context(process("NPC-Link-v1/receiver.py"))
            self.assert_received_once(output, first)

        # Keep the consumer running while the producer goes offline and resets its IDs.
        time.sleep(1.2)
        self.assertIsNone(receiver.poll())
        with simulate(1) as second:
            self.assertNotEqual(second["session"], first["session"])
            self.assertEqual([e["id"] for e in second["events"]], [1])
            self.assert_received_once(output, second)


if __name__ == "__main__":
    unittest.main()
