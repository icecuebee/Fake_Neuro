import { sampleModels } from './sample-models.mjs';
import { verifyLife } from './verify-pre-ai.mjs';

const rows=await sampleModels('life',async ({id})=>{
  const n=window.__npc,{rig,vrm,body,interactions,exchange}=n;
  const {createIdle}=await import('/src/play/idle.js');
  n.setReaction(false);n.setIdle(false);n.setRecall(false);
  const results=[];
  const bone=k=>vrm.humanoid.getRawBoneNode(k);
  const q=k=>bone(k).quaternion.clone();
  const angle=(a,b)=>a.angleTo(b)*180/Math.PI;
  const finger='rightMiddleProximal';
  for(const hz of [30,60]){
    const dt=1/hz,idle=createIdle();
    rig.reset();body.teleport(-0.75,1.15,Math.PI);rig.apply({dt});
    const start=q(finger),gaze=vrm.scene.position.clone().set(0,rig.getHeadWorld().y,1);
    function frame(){
      const s=idle.update(dt,rig.reach.active||rig.stance.state.stepping);
      interactions.apply({dt,idleBones:s.bones,restHands:s.restHands,gazeTarget:gaze,saccade:s.saccade},null);
      return s;
    }
    let max=0,min=Infinity,peak=0,gap=0,focus=0,asymmetry=0;
    for(let i=0;i<4*hz;i++){
      const s=frame(),delta=angle(q(finger),start);
      if(i>hz){max=Math.max(max,delta);min=Math.min(min,delta);}
      asymmetry=Math.max(asymmetry,Math.abs(s.bones.leftShoulder[0].deg+s.bones.rightShoulder[0].deg));
    }
    let eye,head;
    gaze.x=1;
    const base=rig.headYaw;
    for(let i=0;i<hz;i++){
      frame();
      if(vrm.lookAt?.target.position.x>0.42)eye??=i;
      if(Math.abs(rig.headYaw-base)>8)head??=i;
    }
    document.getElementById('pair-height').value='standard';
    document.getElementById('pair-prop').value='cup';
    if(!exchange.start('move'))throw Error(id+' pickup');
    for(let i=0;i<12*hz;i++){
      const s=frame(),st=exchange.state;
      peak=Math.max(peak,s.focus);
      if(st.holder==='npc')gap=Math.max(gap,st.gap*1000);
      if(['done','abort'].includes(st.phase))break;
    }
    const phase=exchange.state.phase;
    for(let i=0;i<3*hz;i++)focus=frame().focus;
    const restored=angle(q(finger),start);
    exchange.stop(true);rig.reset();rig.apply({dt});
    results.push({id,hz,min,max,eye,head,peak,focus,asymmetry,phase,gap,restored,reset:angle(q(finger),start)});
  }
  return results;
});
verifyLife(rows);
