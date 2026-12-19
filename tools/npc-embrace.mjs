import {playerClosing,runSequence} from './turn-order.mjs';
import {taskSpace} from './interaction-plan.mjs';
// Walking belongs to the existing stance controller. Arm goals follow the other VRM.
export function makeEmbrace(T,{rig,body,playerAvatar,director,blocked,occupied,note}){
  const V=T.Vector3,root=rig.vrm.scene,stance=rig.stance;
  const ground=p=>new V(p.x,0,p.z);
  const smooth=x=>T.MathUtils.smoothstep(x,0,1);
  let phase='',elapsed=0,origin,forward,goal,yaw,amount=0,wrap=0,release,back,route=[];
  const change=p=>{phase=p;elapsed=0};
  let completion=null,aborted=false,lastReply='',waiting=false;
  function cancel(){
    aborted=true;
    queue=[];
    if(!phase || phase==='back'||phase==='release')return;
    if(!amount){change("");note("");return}
    release={amount,wrap,at:elapsed};change('release');
  }
  const space=taskSpace(T,{rig,playerAvatar,director});
  let queue=[],step,invited,decided=false,pending='',walked=false,reverse=false;
  function begin(text){
    waiting=false;pending=text||'';decided=false;queue=[];if(!phase){origin=null;invited=null}
    if(phase)cancel();
  }
  function relevant(data,execution){
    return Boolean(execution || space.parse(data).some(x=>!x.self) || space.fallback(pending).some(x=>!x.self));
  }
  function execute(data,reply){
    aborted=false;
    accept(data,reply);
    if(!phase)return Promise.resolve(false);
    return new Promise(resolve=>{completion=resolve});
  }
  function tick(dt){
    update(dt);
    if(!phase&&completion){const done=completion;completion=null;done(!aborted)}
  }
  function accept(data,reply=''){
    if(decided||phase)return !!phase;
    decided=true;
    if(/不要|别碰|别摸|别踢|别抱|不许|停止|放开|松开|取消|杯子/.test(pending)||/不能|不想|拒绝|没办法|不可以/.test(reply)){director.reset();return true}
    const proposed=space.parse(data);
    const local=space.fallback(pending);
    const move=local.length===1&&local[0].move;
    const plan=move?local:proposed.some(x=>!x.self)||(!local.some(x=>!x.self)&&proposed.length)?proposed:local;
    if(!plan.length)return false;
    queue=plan;walked=false;director.reset();next();return true;
  }
  function context(){
    const p=playerAvatar.vrm.humanoid.getNormalizedBoneNode('head');
    return '双人动作现场：'+JSON.stringify({lastReply,previousReach:space.last,distanceCm:Math.round(ground(root.position).distanceTo(ground(body.pos))*100),
      playerHeadHeightCm:p?Math.round(p.getWorldPosition(new V()).y*100):null,standingAndFree:!occupied()&&playerAvatar.visible,
      canWalk:!!stance.supported,clearDirectPath:!blocked(root.position,body.pos)});
  }
  function request(text){begin(text);accept();return !!phase}
  function next(){
    step=queue.shift();
    if(step.self){change('hold');return true}
    if(occupied()||!playerAvatar.visible||!stance.supported){note('请先站好、放下手上的物品再互动。',true);return false}
    origin=ground(body.pos);invited=ground(body.forward).normalize();
    forward=invited.clone().applyAxisAngle(new V(0,1,0),{front:0,left:Math.PI/2,right:-Math.PI/2,back:Math.PI}[step.approach]);
    goal=origin.clone().addScaledVector(forward,step.gap);
    yaw=Math.atan2(-forward.x,-forward.z);
    const delta=ground(root.position).sub(origin);
    if(delta.length()>3.5 || delta.length()<.21){note('请和 NPC 保持一小段距离再试。',true);return false}
    // Visit a short arc outside the player's shoulders before the final straight approach.
    route=[];
    const start=Math.atan2(delta.x,delta.z),end=Math.atan2(forward.x,forward.z);
    const turn=Math.atan2(Math.sin(end-start),Math.cos(end-start));
    if(Math.abs(turn)>.48){
      const count=Math.ceil(Math.abs(turn)/.88);
      for(let i=0;i<=count;i++){
        const a=start+turn*i/count;
        route.push(origin.clone().add(new V(Math.sin(a)*.57,0,Math.cos(a)*.57)));
      }
    }
    reverse=route.length===0&&delta.length()<step.gap-.02;
    route.push(goal);
    if(route.some((p,i)=>blocked(i?route[i-1]:root.position,p))||blocked(goal,origin)){note('中间有障碍，请换个位置。',true);return false}
    walked=true;change('approach');note('正在走近你');return true;
  }
  function update(dt){
    if(!phase)return;
    elapsed+=dt;
    const drift=origin?ground(body.pos).distanceTo(origin):0;
    if(occupied()||!playerAvatar.visible||drift>.12||invited&&ground(body.forward).dot(invited)<.88)cancel();
    if(phase==='approach'){
      if(elapsed>18 || blocked(root.position,route[0])){cancel();note('无法靠近，已停止。',true);return}
      const gap=ground(root.position).distanceTo(origin);
      if(route.length>1){
        const way=route[0],next=route[1];
        if(stance.walkTo(way,Math.atan2(next.x-way.x,next.z-way.z),dt,(p,q)=>blocked(q,p)))route.shift();
        return;
      }
      if(step.wrap)amount=Math.min(smooth((.95-gap)/.61),amount+dt*2.4);
      const stop=(next,prev)=>blocked(prev,next);
      const arrived=reverse?stance.update(null,dt,'both',stop,null,0,{point:goal,yaw,speed:.82}):stance.walkTo(goal,yaw,dt,stop);
      if(arrived){
        amount=step.wrap?1:0;change('hold');note(step.wrap?'拥抱中 · 后退或按 Esc 松开':'互动中 · 后退或按 Esc 中断');
      }
    }else if(phase==='hold'){
      if(step.wrap)wrap=smooth(elapsed/Math.min(.61,step.hold*.55));
      else{
        const ramp=Math.min(.4,step.hold*.39);
        amount=smooth(Math.min(elapsed,step.hold-elapsed)/ramp);
      }
      if(elapsed>=step.hold){
        release={amount,wrap,at:elapsed};change('release');
      }
    }else if(phase==='release'){
      wrap=release.wrap*(1-smooth(elapsed/.35));
      amount=release.amount*(1-smooth((elapsed-.22)/.48));
      if(elapsed>(step.wrap?.7:.16)){
        amount=wrap=0;
        if(queue.length){change('');if(!next())aborted=true;return}
        if(!walked||step.move){change('');note('');return}
        change('back');note('');
        back=origin.clone().addScaledVector(forward,.82);
      }
    }else if(phase==='back'){
      if(occupied()||elapsed>5||blocked(root.position,back)||ground(root.position).distanceTo(origin)>.86){change('');return}
      const stop=(next,prev)=>blocked(prev,next)||ground(next).distanceTo(ground(body.pos))<ground(prev).distanceTo(ground(body.pos))-.0001;
      if(stance.update(null,dt,'both',stop,null,0,{point:back,yaw,speed:.82}))change('');
    }
  }
  function pose(){
    if(!step.wrap){
      const t=(phase==='release'?release.at:elapsed)/step.hold;
      const progress=step.foot?t:(t-.25)*2;
      if(space.perform(step,Math.max(0,Math.min(1,progress)),amount,forward?.clone().negate()??rig.frame.forward)===false){
        aborted=true;amount=0;queue=[];note('当前位置够不到目标。',true);change('');
      }
      return;
    }
    const player=playerAvatar.vrm.humanoid;
    const at=k=>player.getNormalizedBoneNode(k).getWorldPosition(new V());
    const l=at('leftUpperArm'),r=at('rightUpperArm');
    const center=l.clone().lerp(r,.5);
    const width=T.MathUtils.clamp(l.distanceTo(r)/2,.095,.185);
    const front=forward.clone().negate(),right=new V(-front.z,0,front.x);
    const up=new V(0,1,0);
    for(const side of ['left','right']){
      const sign=side==='right'?1:-1;
      const shoulder=rig.vrm.humanoid.getNormalizedBoneNode(side+'UpperArm').getWorldPosition(new V());
      const target=shoulder.clone().addScaledVector(front,.27).addScaledVector(right,sign*.22).addScaledVector(up,-.07);
      const behind=center.clone().addScaledVector(front,.088).addScaledVector(right,sign*(width+.016));
      behind.y=T.MathUtils.clamp(center.y-.09+sign*.035,shoulder.y-.14,shoulder.y+.035);
      target.lerp(behind,wrap);
      const direction=front.clone().multiplyScalar(1-.70*wrap).addScaledVector(right,sign*(.23-1.08*wrap)).normalize();
      const palm=right.clone().multiplyScalar(-sign).addScaledVector(front,-wrap*1.6).normalize();
      director.solve({target:'front',offset:[0,0,0],fingers:'11111',worldGoal:target,worldDir:direction,
        worldPalm:palm,worldPole:right.clone().multiplyScalar(sign).addScaledVector(up,-.48)},side,amount);
    }
  }
  return {measure:space.measure,context,begin,accept,request,relevant,execute,record(text){lastReply=text;waiting=!!text.waiting},get waiting(){return waiting},update:tick,pose,cancel,get phase(){return phase},get posing(){return amount>0}};
}

export function wireEmbrace(code,id){
  const edit=(a,b)=>{if(!code.includes(a))throw Error('Embrace hook missing: '+a);code=code.replace(a,()=>b)};
  if(id.endsWith('/src/play/proximity.js')){
    edit('armed = true })','armed = true, allowClose = true })');
    edit('prevDist = d;', 'prevDist = d; if(!allowClose)crossedSince.too_close=null;');
    code=code.replaceAll('!inClose && d <= c.closeDist','allowClose && !inClose && d <= c.closeDist');
  }else if(id.endsWith('/src/interaction/npcApproach.js')){
    edit('return {issue,begin,movementIssue','return {blocked,issue,begin,movementIssue');
  }else if(id.endsWith('/src/main.js')){
    edit('cupControl=createCupControl({', 'const embrace=vrm.embrace=makeEmbrace(BodyMath,{rig,body,playerAvatar,director:directorIK,blocked:navigation.blocked,note:showNote,occupied:()=>room.seated || playerCup.active || interactions.active || cupControl.active || navigation.returning || ["npc","player"].includes(intentScene.holder)});\n  window.addEventListener("keydown",e=>{if(e.key==="Escape")embrace.cancel()});\n  cupControl=createCupControl({');
    edit("interrupt.run('player');","interrupt.run('player'); if(linked)embrace.begin(playerText);");
    edit('const prox = proximity.update({','const prox = proximity.update({allowClose:!embrace.phase && playerClosing(body,vrm.scene),');
    edit('const speakLine = (text, prosody, early, mind, behavior) => {','let deferred=null; const speakLine = (text, prosody, early, mind, behavior, atSound) => {');
    edit('tts.speak(text, prosody, {','return tts.speak(text, prosody, {');
    edit('directorIK.start(); lipsync.begin(text, at);','atSound?.(); directorIK.start(); lipsync.begin(text, at);');
    edit('directorIK.accept(p.body);','if(linked && embrace.relevant(p.body,p.execution)){deferred=p;filler.markSpeechReady();return} directorIK.accept(p.body);');
    edit('directorIK.accept(result.body);',`const sequence=linked && (!!deferred || (!result.utteranceLocked && embrace.relevant(result.body,result.execution)));
      if(sequence){
        directorIK.reset();
        plan.timeline=[];plan.body=[];
      }else directorIK.accept(result.body);`);
    edit('if (result.utteranceLocked) {',`if(sequence){
        const current=()=>turns.isCurrent(myTurn);
        const say=async (words,onSound)=>{
          if(!current())return;
          if(!words){onSound?.();return}
          ui.showSpeech(words,plan.expression?.[0]?.emotion??'',words.length*260+2100);
          if(!tts.enabled||!tts.supported)onSound?.();
          await speakLine(words,prosody,false,null,null,onSound);
        };
        const outcome=await runSequence({execution:result.execution??deferred?.execution,
          text:result.source==='mock'?'好。':plan.utterance?.text??'',source:result.source,valid:result.validation.ok&&!result.failure,
          body:result.body??deferred?.body,controller:embrace,say,current});
        if(!current())return;
        embrace.record({acted:outcome.acted,second:outcome.second,waiting:outcome.wait});
        if(outcome.wait)showNote('等待你的回答');
      }else if (result.utteranceLocked) {`);
    edit("const emoLabel = plan.expression?.[0]?.emotion ?? '';","const emoLabel = plan.expression?.[0]?.emotion ?? ''; if(!sequence)");
    edit('localCommands:true, requestBudgetMs:12000,','localCommands:true, requestBudgetMs:12000, bodyContext:linked?embrace.context():null,');
    edit('if(initiativeToggle.checked){initiative.update();','if(initiativeToggle.checked&&!embrace.waiting){initiative.update();');
    edit('cupControl.update(dt);','cupControl.update(dt); embrace.update(dt);');
    edit('vrm.bodyLocked=locked;', 'vrm.bodyLocked=locked || !!embrace.phase;');
    edit('locked || directorIK.active','locked || !!embrace.phase || directorIK.active');
    edit('ready: () => !document.hidden','ready: () => !embrace.phase && !document.hidden');
    edit('responding: () => busy ||','responding: () => !!embrace.phase || busy ||');
    edit('if (busy) interrupt.run','embrace.cancel(); if (busy) interrupt.run');
    edit('return interrupt.run(reason);','embrace.cancel();return interrupt.run(reason);');
    code=playerClosing.toString()+'\n'+runSequence.toString()+'\n'+taskSpace.toString()+'\n'+makeEmbrace.toString()+'\n'+code;
  }
  return code;
}
