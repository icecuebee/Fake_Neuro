"""Acoustic features on the same 16 kHz PCM clock as Vosk."""
import numpy as np


def pitch(x):
    y = x - x.mean()
    if y @ y < 1e-7:
        return None
    corr = np.correlate(y, y, mode="full")[len(y)-1:]
    power = np.r_[0, np.cumsum(y*y)]
    lags = np.arange(36, 214)
    scores = corr[lags] / np.sqrt(np.maximum(1e-18, power[-1-lags]*(power[-1]-power[lags])))
    peaks = np.where((scores[1:-1] >= scores[:-2]) & (scores[1:-1] > scores[2:]))[0]+1
    good = peaks[scores[peaks] >= max(.61, scores.max()*.91)]
    return round(16000/int(lags[good[0]])) if len(good) else None


def analyze(pcm, words):
    audio = np.frombuffer(pcm, dtype="<i2").astype(float)/32768
    duration = round(len(audio)/16)
    frames = np.lib.stride_tricks.sliding_window_view(audio, 800)[::320]
    db = 10*np.log10(np.mean(frames**2, axis=1)+1e-10)
    gate = max(-62, float(np.percentile(db, 92))-23)
    curve = [{"ms":i*20+25, "db":round(float(level),1),
              "hz":pitch(frame) if level>=gate else None}
             for i,(frame,level) in enumerate(zip(frames,db))]
    def median(items):
        return round(float(np.median(items)),1) if items else None
    hz = [p["hz"] for p in curve if p["hz"]]
    mid = median(hz)
    voiced = [p["db"] for p in curve if p["db"]>=gate]
    level = median(voiced)
    tokens, pauses = [], []
    for item in words:
        start, end = [min(duration,max(0,round(item[k]*1000))) for k in ("start","end")]
        if end<=start:
            continue
        if tokens and start-tokens[-1]["end"]>=300:
            a=tokens[-1]["end"]
            quiet=[p["db"]<gate for p in curve if a<=p["ms"]<start]
            if quiet and sum(quiet)/len(quiet)>.5:
                pauses.append({"start":a,"end":start})
        part=[p for p in curve if start<=p["ms"]<end and p["db"]>=gate]
        f=median([p["hz"] for p in part if p["hz"]])
        v=median([p["db"] for p in part])
        strong=bool(v is not None and level is not None and end-start>=90 and
                    (v-level>=6 or (f and mid and 1.19*mid<f<1.85*mid and v-level>2)))
        tokens.append(dict(word=item["word"],start=start,end=end,hz=f,db=v,stress=strong))
    span=tokens[-1]["end"]-tokens[0]["start"] if tokens else 0
    rate=round(1000*sum(len(t["word"]) for t in tokens)/span,1) if span else None
    tail="未知"
    if tokens:
        end=tokens[-1]["end"]
        before=[p["hz"] for p in curve if end-450<=p["ms"]<end-160 and p["hz"]]
        after=[p["hz"] for p in curve if end-160<=p["ms"]<=end and p["hz"]]
        if len(before)>=4 and len(after)>=3:
            ratio=median(after)/median(before)
            if .56<ratio<1.8:
                tail="上扬" if ratio>1.16 else "下降" if ratio<.86 else "平稳"
    return dict(duration=duration,pitch=mid,level=level,rate=rate,tail=tail,words=tokens,
                pauses=pauses,curve=curve[::2])
