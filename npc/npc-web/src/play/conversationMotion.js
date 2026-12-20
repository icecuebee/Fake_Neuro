import {compilePlayerGesture} from '../compile/playerGesture.js';
import {sampleCompiled} from '../compile/compile.js';

// Supplement vacant channels only. The authored plan and object interactions win.
export function createConversationMotion(){
  let clip=null, elapsed=0, strength=0, quiet=0, interval=4.5, speech=0, sequence=0;
  const start=(token,amp,rate)=>{
    clip=compilePlayerGesture(token,101,{rate,strength:1});
    elapsed=0;strength=amp;
  };
  function speak(text){
    if(!text)return;
    quiet=0;
    speech=Math.max(1.5,Math.min(16,[...text].length*.22));
    const token=/你好|嗨|拜拜|再见/.test(text)?'wave':
      /谢谢|放心|抱歉|我来/.test(text)?'hand_chest':
      /不行|别急|不是|没有/.test(text)?'shake':
      /厉害|太棒|真好/.test(text)?'thumbs_up':
      /[？?]|怎么|为什么/.test(text)?'palm_up':'nod';
    start(token,.8,1);
  }
  function mix(base,dt,{idle,talking,occupied}){
    if(occupied){clip=null;quiet=speech=0;return base}
    if(talking || speech>0){
      quiet=0;speech=Math.max(0,speech-dt);
      if(!clip && speech>.8)start(['palm_up','nod','hand_chest'][sequence++%3],.58,.96);
    }else if(idle){
      quiet+=dt;
      if(!clip && quiet>interval){
        quiet=0;interval=5+Math.random()*4;
        start(['lean_forward','shrug','nod','lean_back'][sequence++%4],.35,.78);
      }
    }
    if(!clip)return base;
    elapsed+=dt;
    const duration=clip.gestures[0].dur;
    if(elapsed>=duration){clip=null;return base}
    const extra=sampleCompiled(clip,elapsed*1000).bones;
    const out={...base};
    const fade=Math.min(1,elapsed/.16,(duration-elapsed)/.24);
    for(const [bone,curves] of Object.entries(extra)){
      if(base[bone]?.length)continue;
      out[bone]=curves.map(c=>({...c,w:c.w*strength*fade}));
    }
    return out;
  }
  return {speak,mix};
}
