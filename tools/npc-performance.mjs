// Speech is the clock. Only precompiled VRM gestures can write arm channels.
export function performanceLayer(compile, sample) {
  let line='', index=0, age=0, weight=0, serial=0, current=null, queued=null;
  let mood='relaxed', tilt=1, roll=0, pulse=0, lastBeat=0, active=false;
  const face={happy:0,relaxed:0,surprised:0,sad:0,angry:0};
  function cue(phrase) {
    const ask=/[？?]|怎么|为什么|吗|要不要/.test(phrase);
    const shy=/抱歉|对不起|难过|担心|害怕|遗憾/.test(phrase);
    const no=/不行|别急|不是|没有|不可以|不要/.test(phrase);
    const greet=/你好|嗨|拜拜|再见|早上好/.test(phrase);
    const praise=/厉害|太棒|真棒|真好|太好了|做得好/.test(phrase);
    const warm=/谢谢|放心|我来|喜欢|开心|哈哈|好呀|当然/.test(phrase);
    mood=shy?'sad':/生气|可恶/.test(phrase)?'angry':praise||warm||greet?'happy':
      ask||/居然|天哪|哇/.test(phrase)?'surprised':'relaxed';
    const token=greet?'wave':praise?'thumbs_up':shy||warm?'hand_chest':
      ask?'palm_up':no?'shake':['palm_up','hand_chest','shrug'][serial%3];
    tilt=(++serial%2?1:-1)*(ask?6:shy?4:2.8);
    queued={token,amp:shy?.76:no?.68:.94};
    pulse=1;lastBeat=age;
  }
  function start(text){
    line=text;index=0;age=0;active=true;
    cue(line.split(/(?<=[，。！？；,!?;])/u)[0]);
  }
  function word(i){
    if(!active || i<=index)return;
    const prev=line.slice(index,i);
    index=i;
    if(/[，。！？；,!?;]/.test(prev) && line.slice(i).trim()){
      cue(line.slice(i).split(/(?<=[，。！？；,!?;])/u)[0]);
    }else if(age-lastBeat>.58 && /[\p{L}\p{N}]/u.test(line[i]||'')){
      pulse=.72;lastBeat=age;
    }
  }
  function end(){active=false;queued=null}
  function bind(tts){
    const speak=tts.speak.bind(tts), cancel=tts.cancel.bind(tts);
    let owner;
    tts.cancel=(...args)=>{owner=null;end();return cancel(...args)};
    tts.speak=(text,prosody,opts={})=>{
      const id={};
      return speak(text,prosody,{...opts,
        onStart(...args){owner=id;start(text);opts.onStart?.(...args)},
        onBoundary(ev){if(owner===id)word(ev.charIndex);opts.onBoundary?.(ev)},
        onEnd(...args){if(owner===id)end();opts.onEnd?.(...args)}
      });
    };
  }
  function frame(dt,base,idle,expressions,locked){
    age+=dt;
    if(active && age>Math.max(5,line.length*.55+3))end();
    weight+=((active?1:0)-weight)*(1-Math.exp(-dt*(active?10:6)));
    roll+=(tilt-roll)*(1-Math.exp(-dt*6));
    pulse*=Math.exp(-dt*4);
    const bones={...base}, drift={...idle}, exp={...expressions};
    const authored=Math.max(0,...Object.keys(face).map(k=>exp[k]||0));
    for(const k in face){
      const goal=k===mood && active?(k==='happy'?.52:k==='surprised'?.32:.36):0;
      face[k]+=(goal-face[k])*(1-Math.exp(-dt*7));
      if(face[k]>.001)exp[k]=Math.max(exp[k]||0,face[k]*Math.max(0,1-authored*2));
    }
    if(weight>.002){
      drift.head=[...(idle.head||[]),{axis:'forward',deg:roll*weight},
        {axis:'right',deg:weight*(1.6*Math.sin(age*4)-5*pulse)}];
      if(!locked)drift.spine=[...(idle.spine||[]),{axis:'right',deg:-weight*(1.8+1.2*pulse)}];
    }
    if(locked)current=null;
    if(!locked && active && !current){
      if(!queued && age>1.6)queued={token:['nod','palm_up','shrug'][serial++%3],amp:.65};
      if(queued){
        const clip=compile(queued.token,101+serial,{rate:1.08,strength:1});
        current={clip,t:0,amp:queued.amp};queued=null;
      }
    }
    if(current){
      const t=current.t+=dt, dur=current.clip.gestures[0].dur;
      if(t>=dur || (!active && weight<.002))current=null;
      else{
        const f=Math.min(1,t/.17,(dur-t)/.24)*current.amp*weight;
        for(const [bone,track] of Object.entries(sample(current.clip,t*1000).bones)){
          const plan=base[bone]||[];
          const influence=Math.max(0,...plan.map(c=>Math.abs(c.w*(c.amp??1))));
          const blend=f*Math.max(0,1-influence*1.35);
          if(blend>0)bones[bone]=[...plan,...track.map(c=>({...c,w:c.w*blend}))];
        }
      }
    }
    return {bones,drift,exp};
  }
  return {bind,frame};
}

export function wirePerformance(source){
  source=source.replaceAll('\r\n','\n');
  const patch=(from,to)=>{
    if(!source.includes(from))throw Error('NPC performance hook missing: '+from);
    source=source.replace(from,to);
  };
  patch('const beats=createConversationMotion();','const beats=createConversationMotion(); const acting=performanceLayer(compileAct,sampleAct);');
  patch('linked && !demo && parent !== window);','linked && !demo && parent !== window); acting.bind(tts);');
  patch('if (tts.neural) beats.speak(text);','');
  patch('if (!tts.neural || !tts.enabled) beats.speak(text);','if (!tts.enabled) beats.speak(text);');
  const lock=source.match(/occupied:!linked \|\| (interactions\.active \|\| rig\.reach\.active [^}]+)\n      }\);/);
  if(!lock)throw Error("NPC interaction guards missing");
  patch('const conversation=beats.mix(playback.gestureBones??{},dt,{',`const locked=${lock[1]};\n      const conversation=beats.mix(playback.gestureBones??{},dt,{`);
  patch("idle:idleOn, talking:tts.speaking || player.playing && player.state.source==='dialogue',","idle:idleOn && !tts.speaking, talking:false,");
  patch('occupied:!linked || interactions.active','occupied:tts.speaking || !linked || interactions.active');
  patch('interactions.apply({\n        dt,\n        gestureBones: npcWait.mix(conversation,dt),\n        idleBones: idleSample.bones,', 'const act=acting.frame(dt,conversation,idleSample.bones,playback.expressions,locked);\n      interactions.apply({\n        dt,\n        gestureBones: npcWait.mix(act.bones,dt),\n        idleBones: act.drift,');
  patch('expressions: playback.expressions,','expressions: act.exp,');
  return "import {compilePlayerGesture as compileAct} from '/src/compile/playerGesture.js';\nimport {sampleCompiled as sampleAct} from '/src/compile/compile.js';\n"+performanceLayer.toString()+"\n"+source;
}
