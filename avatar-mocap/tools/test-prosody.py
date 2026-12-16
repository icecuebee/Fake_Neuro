import numpy as np
from prosody import analyze


def tone(freq,volume):
    return volume*np.sin(2*np.pi*freq*np.arange(8000)/16000)


wave=np.concatenate((tone(160,.1),np.zeros(8000),tone(160,.1),tone(240,.5)))
samples=(wave*32767).astype("<i2").tobytes()
tokens=[dict(start=0,end=.5,word="你"),dict(start=1,end=1.5,word="真"),dict(start=1.5,end=2,word="好")]
s=analyze(samples,tokens)
assert s["pitch"]==160 and s["duration"]==2000 and s["rate"]==1.5
assert s["pauses"]==[{"start":500,"end":1000}]
assert s["words"][2]["stress"] and abs(s["words"][2]["hz"]-240)<3
assert -24<s["level"]<-22
assert analyze(bytes(32000),[])["pitch"] is None
print("Pitch, level, speech rate, internal silence and emphasis passed")