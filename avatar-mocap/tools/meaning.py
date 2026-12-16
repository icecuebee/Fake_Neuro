"""Local Chinese sentence embeddings. Nearest examples are hypotheses, not facts."""
import json, sys
from pathlib import Path

EXAMPLES = {
    "打招呼":["你好","早上好","嗨，好久不见","你好呀，挥手，微笑"],
    "告别":["再见","拜拜","下次再见","我先走了，挥手"],
    "表示同意":["好啊","没问题","我同意","可以，点头","对，没错"],
    "拒绝或否定":["我不要","不同意","不行","不可以，摇头","不是这样的"],
    "请求确认":["真的吗","是吗","你确定吗","不会吧，瞪眼，尾音上扬","你说的是真的吗"],
    "表达惊讶":["哇","天哪","没想到","太不可思议了，瞪眼，张大嘴"],
    "表示感谢":["谢谢","多谢你","非常感谢"],
    "表达赞赏":["做得好","太棒了","你好厉害","真不错，竖起大拇指"],
    "请求帮助":["帮帮我","怎么做","能不能教我一下","请帮我一下"],
    "没听清或需要解释":["再说一遍","什么意思","我听不懂","你说什么，皱眉，歪头"],
    "请求等待":["稍等一下","等一下，等一下","先别动","停一下"],
    "希望对方陪伴":["你能陪陪我吗","别走，留下来陪我","一起聊聊天吧"],
    "尝试缓和气氛":["我开玩笑的","别生气了","逗你玩的"],
    "道歉":["对不起","抱歉，我弄错了","是我不好"],
    "表达不满":["我不喜欢这样","我生气了","我很不满意"],
    "邀请对方一起行动":["我们一起去吧","要不要一起玩","跟我来吧"],
    "提出不同的看法":["我觉得不是这样","我有别的想法","我不这么认为"],
    "普通陈述":["今天的天气很好","我喜欢吃饭","现在是下午","我在这里","这是一个苹果"]
}


def infer(payload):
    import numpy as np
    import onnxruntime as ort
    root=Path(__file__).resolve().parents[1]/"local-models"/"bge-small-zh"
    vocab={s:i for i,s in enumerate((root/"vocab.txt").read_text("utf8").splitlines())}
    opt=ort.SessionOptions()
    opt.intra_op_num_threads=2
    session=ort.InferenceSession(str(root/"model_quantized.onnx"),sess_options=opt,providers=["CPUExecutionProvider"])
    plain=payload["text"].strip()[:96]
    cues=payload.get("cues","")[:60]
    labels=[label for label,examples in EXAMPLES.items() for _ in examples]
    examples=[s for examples in EXAMPLES.values() for s in examples]
    def embed(strings):
        rows=[[vocab["[CLS]"]]+[vocab.get(c,vocab["[UNK]"]) for c in s.lower() if not c.isspace()]+[vocab["[SEP]"]] for s in strings]
        ids=np.zeros((len(rows),max(map(len,rows))),dtype=np.int64)
        for i,row in enumerate(rows):
            ids[i,:len(row)]=row
        vectors=session.run(None,dict(input_ids=ids,attention_mask=(ids!=0).astype(np.int64),token_type_ids=np.zeros_like(ids)))[0][:,0]
        return vectors/np.maximum(np.linalg.norm(vectors,axis=1,keepdims=True),1e-9)
    queries=embed([plain,plain+"，"+cues if cues else plain])
    sims=queries@embed(examples).T
    values=sims[0]*.68+sims[1]*.32
    ranked=sorted(((max(float(x) for x,k in zip(values,labels) if k==label),label) for label in EXAMPLES),reverse=True)
    (score,label),(runner,_)=ranked[:2]
    if score<.7 or score-runner<.045 or label=="普通陈述" or len(plain)>48:
        label=None
    return {"model":"BGE-small-zh","intent":label,"similarity":round(score,3)}


if __name__=="__main__":
    print(json.dumps(infer(json.loads(sys.stdin.buffer.read().decode("utf8")))))
