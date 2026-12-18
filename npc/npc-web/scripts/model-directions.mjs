// 浏览器内直接读取蒙皮骨，检查定点、跨步、转身和归位。
export function probeDirections(id){
  const n=window.__npc,{rig,vrm,body}=n;
  n.setReaction(false);n.setIdle(false);n.setRecall(false);
  const {stance,reach}=rig;
  const v=(x=0,y=0,z=0)=>vrm.scene.position.clone().set(x,y,z);
  const pos=k=>vrm.humanoid.getRawBoneNode(k).getWorldPosition(v());
  const mm=x=>+(1000*x).toFixed(4);
  const results=[];
  const cases=['down','side','high','far','behind'];
  for(const tag of cases) {
    const dt=1/60;
    rig.reset();body.teleport(-0.75,1.15,Math.PI);rig.apply({dt});
    const a=rig.arms.right, rest=pos('hips');
    const r=rig.reach;
    const goal=tag==='down'?r.preset('right',24,0,-40) :
      tag==='side'?v(-0.68,a.shoulder.y-a.length*0.68,0.26) :
      tag==='behind'?v(-0.65,a.shoulder.y-a.length*0.55,-0.18) :
      tag==='high'?v(-0.12,a.shoulder.y+a.length*0.24,0.46) :
      v(-0.33,a.shoulder.y-a.length*0.33,0.85);
    const fixed=tag==='down';
    if(fixed)r.start('right',goal);
    let peak=0,travel=0,yaw=0,hip=0,lean=0,contact=0;
    for(let i=0;i<6*60;i++){
      if(!fixed){
        stance.update(i<180?goal:null,dt,'right');
        if(i<180)r.track('right',goal);else r.cancel();
      }
      rig.apply({dt});
      if(fixed?r.state.phase==='hold':i>=156 && i<180){
        contact++;peak=Math.max(peak,pos('rightHand').distanceTo(goal));
        travel=Math.max(travel,stance.state.travel);
        yaw=Math.max(yaw,Math.abs(stance.state.yaw));
        hip=Math.max(hip,rest.y-pos('hips').y);
        lean=Math.max(lean,stance.state.pitch);
      }
    }
    results.push({id,tag,peak:mm(peak),travel:mm(travel),yaw:+(yaw*180/Math.PI).toFixed(1),
      hip:mm(hip),lean:+(lean*180/Math.PI).toFixed(1),contact,end:mm(pos('hips').distanceTo(rest)),settled:stance.settled});
  }
  return results;
}
