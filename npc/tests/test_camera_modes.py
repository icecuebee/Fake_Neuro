"""Offline checks for the player launcher. No ports, camera or browser required."""
import os
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch, MagicMock

PREVIEW = Path(__file__).resolve().parents[2] / 'tools/live-preview.py'


class Modes(unittest.TestCase):
    def check_mode(self, flags, suffix, depth):
        with patch.object(sys, 'argv', [str(PREVIEW), '--joint', '--test', *flags]), \
             patch.dict(os.environ), patch('os.chdir'), patch('socket.socket') as sock, \
             patch('subprocess.run'), patch('subprocess.Popen') as spawn, \
             patch('urllib.request.urlopen') as http, patch('webbrowser.open_new') as show:
            app = runpy.run_path(str(PREVIEW))
            http.side_effect = OSError('no previous service')
            ports = sock.return_value.__enter__.return_value.connect_ex
            ports.return_value = 1
            with patch('runpy.run_path') as run:
                app['main']()
                self.assertEqual([c.args[0][1] for c in ports.call_args_list],
                                 [4180, 8091] if depth else [4180])
                self.assertIn('--external-rs', spawn.call_args.args[0])
                if depth:
                    run.assert_called_once()
                    self.assertEqual(Path(run.call_args.args[0]).name, 'rs_service.py')
                else:
                    run.assert_not_called()
            http.side_effect = None
            http.return_value.__enter__.return_value.status = 200
            with patch.object(Path, 'is_file', return_value=False):
                app['open_preview'](None, True)
            show.assert_called_once_with('http://127.0.0.1:4180/?'+suffix)

    def test_reopen_webcam(self):
        launcher = runpy.run_path(str(PREVIEW.parents[1] / 'npc/start-joint.py'))
        root = PREVIEW.parents[1]
        def reply(body):
            response = MagicMock()
            response.__enter__.return_value.read.return_value = body
            return response

        with patch.object(Path, 'read_bytes', return_value=b'current'), \
             patch.dict(launcher['webcam_ready'].__globals__) as scope:
            scope['urlopen'] = MagicMock(side_effect=[reply(b'native-v1'), reply(b'legacy lounge')])
            with self.assertRaisesRegex(SystemExit, '5178'):
                launcher['webcam_ready'](root)
            unified = b'<meta name="npc-runtime" content="unified-v1">'
            for native, health, page, expected in [
                (b'native-v1', b'{"version":1}', b'current', True),
                (b'old', b'{"version":1}', b'current', False),
                (b'native-v1', b'not JSON', b'current', False),
                (b'native-v1', b'{"version":1}', b'other', False),
            ]:
                scope['urlopen'] = MagicMock(side_effect=[reply(native),reply(unified),reply(health),reply(page)])
                self.assertEqual(launcher['webcam_ready'](root), expected)
            scope['urlopen'] = MagicMock(side_effect=OSError('offline'))
            self.assertFalse(launcher['webcam_ready'](root))

    def test_webcam(self):
        self.check_mode(['--webcam'], 'cam=default&safe=1&joint=1', False)

    def test_realsense(self):
        self.check_mode([], 'cam=realsense&joint=1', True)

    def test_voice_only(self):
        self.check_mode(['--voice-only'], 'cam=realsense&joint=1&voiceOnly=1', False)


if __name__ == '__main__':
    unittest.main()
