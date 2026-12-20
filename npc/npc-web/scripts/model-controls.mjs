// 控制组不改源码。H 的变量是运动系统算补步时使用的水平目标间距。
export function readBindings(buf){
  const json=JSON.parse(buf.subarray(20,20+buf.readUInt32LE(12)).toString());
  const ext=json.extensions.VRMC_vrm;
  return {version:ext.specVersion,mapped:Object.keys(ext.humanoid.humanBones).length,
    binds:Object.fromEntries(Object.entries(ext.expressions.preset).map(([name,rule])=>
      [name,rule.morphTargetBinds?.length??0]))};
}

export async function runControls({npc,standOff}){
  const n=window.__npc;
  n.setReaction(false);n.setIdle(false);n.setRecall(false);
  const {rig,exchange:x,playerAvatar:p,stage,vrm}=n;
  const rows=[],images={};
  const {controls,camera,renderer}=stage;
  const get=k=>document.querySelector('#pair-'+k);
  p.setVisible(false);
  rig.setHeadTurn(false);
  const vec=()=>vrm.scene.position.clone().setScalar(0);
  const point=key=>vrm.humanoid.getRawBoneNode(key).getWorldPosition(vec());
  function photo(key,face=false,angle=0){
    const focus=face?point('head').add(vec().set(0,0.068,0)):vec().set(0,1.1,0.17);
    camera.position.copy(focus).add(vec().set(Math.sin(angle),0.06,Math.cos(angle)).multiplyScalar(face?0.92:2.20));
    controls.target.copy(focus);controls.update();
    renderer.setSize(400,380,false);camera.aspect=400/380;camera.updateProjectionMatrix();
    stage.render(0);
    images[key]=renderer.domElement.toDataURL('image/jpeg',0.94).split(',')[1];
  }
  const baseline=standOff===null;
  if(baseline){
    rig.reset();for(let j=0;j<15;j++)rig.apply({dt:1/60});
    photo('neutral',true);
    rig.apply({dt:1/60,blink:1,mouth:{shape:'aa',open:1}});
    photo('blink-aa',true);
    rig.reset();rig.apply({dt:1/60});
    const {compilePlayerGesture}=await import('/src/compile/playerGesture.js');
    const {sampleCompiled}=await import('/src/compile/compile.js');
    const frame=compilePlayerGesture('hand_chest',310);
    const half=frame.gestures[0].dur/2;
    p.setVisible(true);
    // 传送玩家后先让头发、衣服的弹簧骨稳定，再从头播放到中点。
    for(let j=-120;j<=Math.floor(half*60);j++){
      p.frame({now:3+j/60,dt:1/60,pos:{x:0,z:0},yaw:0,
        gestureBones:j<0?{}:sampleCompiled(frame,j*1000/60).bones,gestureEpoch:j<0?null:1});
      if(j===-120)p.vrm.springBoneManager?.reset();
    }
    vrm.scene.visible=false;photo('chest',false,-0.8);
    vrm.scene.visible=true;p.setVisible(false);
  }
  for(const hz of [30,60])for(const side of ['right','left'])for(const scale of [0.85,1,1.15]){
    const dt=1/hz;
    rig.reset();rig.apply({dt});
    get('prop').value='box';get('scale').value=String(scale);get('side').value=side;
    if(!x.start('move'))throw Error('启动失败');
    let s,prev=null,peak=0,jump=0,diag=null,took=false;
    for(let i=0;i<13*hz;i++){
      n.interactions.apply({dt},null);
      s=x.state;
      if(s.phase==='abort'||s.phase==='done')break;
      if(prev)jump=Math.max(jump,s.position.distanceTo(prev.position));
      peak=Math.max(s.peak,peak);
      if(['place','pickup'].includes(s.phase)&&s.elapsed>=1.8&&!diag){
        diag=['left','right'].map(hand=>{
          const a=rig.reach.stateFor(hand);return {hand,limited:a.limited,gapCm:a.error*100};
        });
      }
      if(hz===30&&side==='right'&&scale===1&&!took&&s.phase==='place'&&s.elapsed>=0.10){
        photo('box',false,0.44);took=true;
      }
      prev=s;
    }
    const landingCm=100*s.position.distanceTo(vec().set(side==='right'?0.20:-0.20,1.035,0.585));
    const pass=landingCm<0.1&&s.phase==='done'&&s.changes.join()==='npc,stand'&&jump<0.025&&peak<0.016;
    rows.push({side,scale,hz,pass,phase:pass?'done':prev?.phase,diag,landingCm,peakCm:100*peak,jumpCm:100*jump});
    x.stop(true);
  }
  return {rows,images};
}
