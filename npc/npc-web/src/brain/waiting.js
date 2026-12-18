// 同一条回应供主动提议、普通伸手和交接等待使用。点头只说明仍在参与。
export function waitSignal(text='',signs=[]){
  const words=text.replace(/先别过来|先别递|先别动|不要收回去|别收回去/g,'').replace(/不用客气|不要紧|不要着急|别急|别收回(?:去)?|不要收回(?:去)?|先别收手|别放下/g,'');
  if(signs.some(s=>s==='shake'||s==='lean_back') ||
    /拒绝|先放着|不必|不太想|别找|别打扰|算了|收回|收手|放下|走开|退后|离我远|停下|停手|别(?:等|拿|动|碰|递|过来|再|靠近|问)|(?:不要|不用|不需要|不愿(?:意)?|不想|不能|不行|不方便|不可以)(?:了|啦|这|再|你|接|拿|递|等|碰|喝|借|给|靠近|过来|[。！! ，,]|$)|不借|不给|不了|不接|^停[。！! ]*$|^不(?:[，, ]*谢谢)?[。！! ]*$/.test(words.replace(/要不要|能不能|可不可以/g,'')))return 'stop';
  if(/稍等|等一下|等一等|等会|等等|等我|等下|还没准备好|先别过来|先别递|先别动|慢一点|先别收|别收回|不要收回|别放下|保持住/.test(text))return 'pause';
  if(/^(?:好了|准备好了|我准备好了|可以了|继续|接着来)[。！! ]*$/.test(text))return 'ready';
  if(signs.some(s=>s==='nod'||s==='reach_out') || /^(好啊?|好的|可以|嗯+|行|谢谢)[。！! ]*$/.test(text))return 'engaged';
  return 'neutral';
}
export function waitPrompt(wait){
  if(!wait)return '';
  return '你正在'+wait.label+'，已经等了'+wait.seconds+'秒。玩家反应为'+
    ({pause:'请求稍等',engaged:'仍在参与',ready:'准备好了',neutral:'尚未明确',stop:'要求停止'})[wait.signal]+
    '。在 utterance 中另填 waitAction，选 wait 继续保持或 withdraw 主动收回。考虑等待时间、对方反应和自身意愿，台词须与决定一致。等待与点头都不代表完成交接，不要声称已经换手。';
}
export function decideWaiting(choice,wait,source,key,line){
  if(!wait || source==='fallback')return;
  const withdrawal=/我(?:还是|就|先|这就|把手|把杯子|先把手|先把杯子)*(?:收回|收手|不等|放下)|不等了|算了，我/.test(String(line??''));
  const decision=choice.exchange?.chosen;
  const stop=wait.signal==='stop' || decision==='refuse' || withdrawal ||
    (source==='llm' && key==='withdraw');
  choice.waiting={id:wait.id,action:stop?'withdraw':'wait',signal:wait.signal,
    source:source==='llm' && ['wait','withdraw'].includes(key)?'llm':'local'};
  if(stop && decision && decision!=='refuse'){
    choice.exchange.stage='dialogue';
    choice.exchange.chosen='refuse';
    choice.exchange.line='我先把手收回来。';
    choice.exchange.reason='决定结束等待';
  }
  if(!choice.exchange && !choice.boundaryLine){
    if(stop && !withdrawal)choice.boundaryLine='我先把手收回来。';
    else if(source==='mock' && wait.signal==='pause')choice.boundaryLine='好，我再等你一会儿。';
  }
}
