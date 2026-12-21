export const orderGuide=[
  '先决定是否执行，再写台词。双人动作或移动请求必须给 utterance.execution，格式 {"decision":"act","order":"during","after":"","wait":false}。decision 可为 act、ask、decline。拒绝、犹豫、有条件或要玩家说明理由一律不执行，body 给 []，ask 只问并等待下一轮，绝不能边问边做。不要在 timeline 重复双人动作。',
  '决定执行才给 body。根据情境选 order：before 先说 text 再做；during 出声同时开始做；after 做完再说 text；split 先说 text，再做，完成后说 after。after 只能是第二句。不要把后半句提前写进 text。需要等待玩家接话时 wait=true。走到玩家身后仅需 {"who":"player","move":true,"approach":"back"}，不用伸手。'
].join('\n');

export function playerClosing(body,root){
  const x=root.position.x-body.pos.x,z=root.position.z-body.pos.z;
  return !!body.movingByKey && x*body.vel.x+z*body.vel.z>.06*Math.hypot(x,z);
}

// Both player-directed and peer-directed actions pass through this boundary.
// The actor adapter owns its rig. The target is never driven implicitly.
export async function runInteraction({actor,target,signal,canStart=()=>true,...turn}){
  if(!actor||!target||actor===target)throw new Error('互动需要两个不同的在场角色');
  const current=()=>!signal?.aborted&&turn.current();
  if(!current())return {acted:false};
  return runSequence({...turn,current,controller:{
    execute:(body,text)=>current()&&canStart(actor,target)
      ?turn.controller.execute(body,text,{actor,target,signal}):false
  }});
}

// Degree complements express hunger, not refusal. Keep any subsequent refusal intact.
export const decisionText=text=>text.replace(/饿(?:得|的|到)不行/g,'很饿');

// Never launch a physical action from a speech fragment. Timing belongs to the validated turn.
export async function runSequence({execution,text,source,valid,body,controller,say,current}){
  const meta=execution&&typeof execution==='object'?execution:{};
  const order=['before','during','after','split'].includes(meta.order)?meta.order:'during';
  const second=order==='split'&&typeof meta.after==='string'?meta.after.trim().slice(0,120):'';
  const question=/你认真的|给.{0,4}理由|再考虑|考虑考虑|先说个|先告诉|确定吗|确定[？?]|等你|除非|如果你/.test(text)||
    (order!=='after'&&/[？?]\s*$/.test(text));
  const refused=/不太想|不想|不敢|不能|不愿|不行|算了|拒绝|没办法|不可以|我才不|不会踢|不会动手/.test(decisionText(text));
  const ask=meta.decision==='ask'||(question&&!refused&&meta.decision!=='decline');
  const denied=!valid||source==='fallback'||ask||refused||(meta.decision!=null&&meta.decision!=='act');
  if(denied){
    if(current())await say(text);
    return {acted:false,wait:ask||meta.wait===true};
  }
  let action=null;
  const start=()=>{
    if(!action&&current())action=controller.execute(body,text);
    return action;
  };
  if(order==='before'||order==='split')await say(text);
  if(!current())return {acted:false};
  if(order==='during'){
    await say(text,start);
    if(!current())return {acted:false};
  }
  const acted=await start();
  if(!current()||!acted)return {acted:false};
  if(order==='after')await say(text);
  else if(second)await say(second);
  return {acted:true,wait:meta.wait===true||/[？?]$/.test(order==='after'?text:second),second};
}
