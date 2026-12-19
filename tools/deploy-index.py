"""Resume the local IndexTTS install, then smoke-test the actual NPC worker."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import Request, urlopen
import wave

tools = Path(__file__).resolve().parent
root = tools.parent / '.tmp/voice-v2'
model = root / 'IndexTTS-2.5'
source = root / 'index-tts-main'
cache = model / 'hf_cache'
python = source / '.venv/Scripts/python.exe'
ready = model / '.synth-ok'


def metadata(url):
    with urlopen(url, timeout=60) as response:
        return json.load(response)


def manifest():
    for repo, target, names in [
        ('IndexTeam/IndexTTS-2.5', model, ['config.yaml', 'codec.pth', 'gpt.pth', 's2mel.pth',
          'feat1.pt', 'feat2.pt', 'multilingual_zh_ja_yue_char_del.tiktoken', 'wav2vec2bert_stats.pt', 'LICENSE']),
        ('AI-ModelScope/w2v-bert-2.0', cache / 'w2v-bert-2.0',
         ['config.json', 'preprocessor_config.json', 'model.safetensors']),
        ('iic/speech_campplus_sv_zh-cn_16k-common', cache, ['campplus_cn_common.bin']),
    ]:
        files = metadata(f'https://modelscope.cn/api/v1/models/{repo}/repo/files?Recursive=true')
        table = {f['Path']: f for f in files['Data']['Files']}
        for name in names:
            item = table[name]
            yield (target / name, f'https://modelscope.cn/models/{repo}/resolve/master/{name}',
                   item['Size'], item['Sha256'])
    repo = 'nvidia/bigvgan_v2_22khz_80band_256x'
    info = metadata(f'https://huggingface.co/api/models/{repo}?blobs=true')
    for name in ['config.json', 'bigvgan_generator.pt']:
        item = next(f for f in info['siblings'] if f['rfilename'] == name)
        yield (cache / 'bigvgan' / name, f'https://huggingface.co/{repo}/resolve/{info["sha"]}/{name}',
               item['size'], item.get('lfs', {}).get('sha256'))


def verify(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    with path.open('rb') as src:
        return not digest or hashlib.file_digest(src, 'sha256').hexdigest() == digest.lower()


def download(job):
    path, url, size, digest = job
    if verify(path, size, digest):
        return
    path.parent.mkdir(exist_ok=True, parents=True)
    tmp = path.with_name(path.name + '.incomplete')
    failures = 0
    while True:
        offset = tmp.stat().st_size if tmp.exists() else 0
        if offset >= size:
            if verify(tmp, size, digest):
                tmp.replace(path)
                print('verified', path.name, flush=True)
                return
            tmp.rename(tmp.with_suffix('.bad-' + str(time.time_ns())))
            raise ValueError('checksum mismatch: ' + path.name)
        try:
            req = Request(url, headers={'Range': f'bytes={offset}-', 'Accept-Encoding':'identity'})
            with urlopen(req, timeout=100) as res:
                if res.status == 206:
                    if not res.headers.get('Content-Range','').startswith(f'bytes {offset}-'):
                        raise OSError('wrong range')
                elif offset or res.status != 200:
                    raise OSError('range unavailable')
                with tmp.open('ab') as dest:
                    while data := res.read(262144):
                        dest.write(data)
                        if dest.tell() > size:
                            raise ValueError('oversized download')
            if tmp.stat().st_size <= offset:
                raise OSError('no progress')
            failures = 0
        except OSError as exc:
            failures += 1
            print('retry', path.name, type(exc).__name__, flush=True)
            if failures >= 10:
                raise
            time.sleep(min(90, 3 * failures))


def dependencies():
    env = dict(os.environ, UV_HTTP_TIMEOUT='600', UV_HTTP_RETRIES='8', UV_CONCURRENT_DOWNLOADS='4')
    subprocess.run(['uv','sync','--frozen','--no-dev'], cwd=source, env=env, check=True)


def smoke():
    if not (root/'npc-reference.wav').exists() and not (root/'3.wav').exists():
        raise FileNotFoundError('Missing local reference WAV')
    prompt = json.dumps('你好呀，刚才你是在跟我挥手吗？') + '\n'
    for device in ['auto','cpu']:
        env = dict(os.environ, HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', NPC_INDEX_DEVICE=device)
        try:
            p = subprocess.run([python,'-B','-X','utf8',tools/'favorite-voice.py','G'],
                cwd=source, env=env, input=prompt.encode(), stdout=subprocess.PIPE, timeout=400, check=True)
            data = base64.b64decode(next(x[4:] for x in p.stdout.splitlines() if x.startswith(b'WAV ')))
            with wave.open(io.BytesIO(data)) as w:
                if w.getnframes() < w.getframerate() or not any(w.readframes(w.getnframes())):
                    raise ValueError('invalid audio')
            (root/'index-preview.wav').write_bytes(data)
            ready.write_text(device, encoding='ascii')
            print('IndexTTS smoke passed', device, flush=True)
            return
        except (ValueError, StopIteration, subprocess.SubprocessError, wave.Error) as exc:
            print('smoke failed', device, type(exc).__name__, flush=True)
    raise RuntimeError('IndexTTS failed both devices')


if __name__ == '__main__':
    for attempt in range(6):
        try:
            with ThreadPoolExecutor(max_workers=6) as pool:
                tasks = [pool.submit(download, job) for job in manifest()]
                for task in tasks:
                    task.result()
            dependencies()
            smoke()
            break
        except Exception as exc:
            print('Deployment attempt failed', type(exc).__name__, flush=True)
            if attempt == 5:
                raise
            time.sleep(90)
