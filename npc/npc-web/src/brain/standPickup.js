// 只操作感知到的场景杯。试演临时物体与玩家手里的杯子走各自的路径。
function standCup(objects){
  const cups=objects?.filter(o=>o.type==='cup' && o.holder==='stand' &&
    o.id?.startsWith('cup-') && o.possible?.includes('pick_up'));
  return cups?.length===1 ? cups[0].id : null;
}
const table=/(?:桌|台)(?:子|面|座)?上?/;
export const passRequest=text=>/^(?:请|麻烦|能不能|可以|你|帮我|一下|把|将|那个|这个|那只|这只|水)*(?:杯子?(?:拿|递|还|交|传)?给我|(?:递|拿|还|交|传)?给我(?:一下|那个|这个|水)*杯子?|杯子?递过来)(?:吧|啊|呀|吗|好吗|一下)*$/.test(text.replace(/[\s，。！？、,.!?]/g,''));
const topic=text=>passRequest(text) || /杯/.test(text) && (table.test(text) || /拿|取|捡/.test(text));
export function pickupTarget(text,world){
  if(!topic(text) || /停|勿|先不|不准|(?<!能)不能|别动|等一下|等会|(?<!帮|替|给)我(?:自己)?(?:来|去)?(?:拿|取)|稍后|待会|不在|没(?:有|放)|不是/.test(text))return null;
  return standCup(world?.objects);
}
export function localPickup(text){
  if(passRequest(text))return true;
  if(/如果|要是|等到|稍后|待会|放回|放到|放在.*去|别拿|别取|不用|不要/.test(text))return false;
  if(/吗|[?？]/.test(text)){
    return /(?:你能不能|能不能|你能|可以|麻烦你|帮我|替我|请你).{0,6}(?:拿|取).{0,6}杯|(?:请你|帮我|替我).{0,5}杯.{0,4}(?:拿|取)/.test(text);
  }
  return /杯.{0,5}在.{0,4}[桌台]|[桌台].{0,5}有.{0,4}杯|(?:拿|取).{0,6}杯|杯.{0,4}(?:拿|取)/.test(text);
}

// 主路径是结构化行为。只为杯子话题中明确、当下的第一人称承诺补全旧格式。
export function resolvePickup(choice,source,text,line,liveObjects){
  const explicit=choice.requested==='pickupCup';
  if(source==='fallback' || choice.boundaryLine || choice.exchange)return;
  const words=typeof line==='string'?line.trim():'';
  const answer=words.replace(/^(?:不用(?:你(?:帮忙|拿|递))?|别麻烦了|没事|没关系|没问题)[，,。！!\s]+/,'');
  const hesitant=/[?？]|吗|要不要|如果|要是|等会|待会|稍后|等下|一会儿|再说|不|别|没|已经|拿到了|拿过了|你去|你自己|你来|等等|算了|可能|也许|假如|本来|刚才|等我/.test(answer);
  const promise=topic(text) && /(?:^|[，,。!！\s…]|那|好|行)我(?:这就|现在|马上|自己|来|就|先|可以|直接)*(?:去)?(?:拿|取)(?:一下|来|过来|起|走|回来|那个杯子|水杯|杯子)?(?:吧|啦|了|啊|哦|哈)?(?:[，。！～,.!~…\s]|$)/.test(answer);
  if(!explicit && (!promise || hesitant))return;
  const id=choice.context.pickupId;
  if(hesitant || !choice.context.allow.includes('pickupCup') || !id ||
      (liveObjects && standCup(liveObjects())!==id)){
    choice.chosen='none';
    choice.reason=hesitant?'对白没有确认现在取杯':'台座取杯条件不满足';
    if(!hesitant)choice.boundaryLine='我先不拿，等确认好了再说。';
    return;
  }
  choice.chosen='pickupCup';
  choice.source=source;
  choice.reason=explicit?null:'根据明确的取杯承诺补全动作';
  if(source==='mock')choice.boundaryLine='好，我自己去拿。';
  choice.pickup={source,chosen:'pickup',target:id,from:'stand',to:'npc',stage:'queued'};
}
