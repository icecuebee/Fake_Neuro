# One resident model at a time. stdout is reserved for the parent process.
import base64
import ctypes
import io
import json
import os
from pathlib import Path
import sys
import tempfile

if os.name == 'nt':
    ctypes.windll.kernel32.SetErrorMode(3)
out = sys.stdout
sys.stdout = sys.stderr
root = Path(__file__).resolve().parents[1] / '.tmp' / 'voice-v2'
reference = root / 'npc-reference.wav'
if not reference.exists():
    reference = root / '3.wav'


def load(voice):
    import torch
    torch.set_num_threads(5)
    if voice == 'G':
        sys.path.insert(0, str(Path.cwd()))
        from indextts.infer_v2_5 import IndexTTS2
        path = root / 'IndexTTS-2.5'
        flag = path / '.synth-ok'
        device = os.environ.get('NPC_INDEX_DEVICE') or (flag.read_text(encoding='ascii') if flag.exists() else 'auto')
        model = IndexTTS2(device='cpu' if device == 'cpu' else None, use_cuda_kernel=False,
                          cfg_path=str(path / 'config.yaml'), model_dir=str(path),
                          use_bf16=torch.cuda.is_available() and torch.cuda.is_bf16_supported())

        def render(text):
            with tempfile.TemporaryDirectory(dir=root) as folder:
                wav = Path(folder) / 'npc.wav'
                model.infer(spk_audio_prompt=str(reference), text=text, lang='ZH',
                            output_path=str(wav), emo_vector=[0.75,0,0,0,0,0,0,0],
                            use_random=False, verbose=False)
                return wav.read_bytes()
    elif voice == 'Q':
        import soundfile as sf
        from voxcpm import VoxCPM
        model = VoxCPM.from_pretrained(str(root / 'VoxCPM2'), load_denoiser=False)

        def render(text):
            samples = model.generate(text=text, reference_wav_path=str(reference),
                                     cfg_value=2.0, inference_timesteps=10)
            buf = io.BytesIO()
            sf.write(buf, samples, model.tts_model.sample_rate, format='WAV', subtype='PCM_16')
            return buf.getvalue()
    else:
        raise ValueError('unknown voice')
    return render


if __name__ == '__main__':
    synth = load(sys.argv[1])
    for line in sys.stdin:
        try:
            audio = synth(json.loads(line))
            print('WAV ' + base64.b64encode(audio).decode('ascii'), file=out, flush=True)
        except Exception:
            print('FAILED', file=out, flush=True)
