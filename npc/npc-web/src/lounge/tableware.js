import * as T from 'three';
const V=T.Vector3;
const ease=x=>T.MathUtils.smoothstep(x,0,1);
// Use the same eye-relative lip target for a spoon and a cup.
export function mouthFrame(a,head=a.rig.getHeadWorld(new V())){
  const hum=a.vrm.humanoid;
  const rotation=hum.getNormalizedBoneNode('head').getWorldQuaternion(new T.Quaternion());
  const forward=new V(0,0,-1).applyQuaternion(rotation);
  const up=new V(0,1,0).applyQuaternion(rotation);
  const right=new V(1,0,0).applyQuaternion(rotation);
  // The head pivot is near the neck. Derive lip height from the actual eye line.
  const eye=hum.getNormalizedBoneNode('rightEye')??hum.getNormalizedBoneNode('leftEye');
  const height=eye?T.MathUtils.clamp(eye.getWorldPosition(new V()).sub(head).dot(up)-.058,-.012,.046):.014;
  const mouth=head.clone().addScaledVector(up,height).addScaledVector(forward,.145);
  return {forward,right,up,mouth};
}

// A serving is made of actual meshes. Reserve a spoonful until it reaches the mouth.
export function portions(food,spoon){
  const pieces=food.children.map(mesh=>({mesh,home:mesh.position.clone(),size:mesh.scale.clone()}))
    .sort((a,b)=>b.home.z-a.home.z);
  let held=[],bites=0;
  const remaining=()=>pieces.filter(p=>p.mesh.parent===food&&p.mesh.visible);
  function release(consumed){
    if(consumed&&held.length)bites++;
    for(const {mesh,home,size} of held){
      food.add(mesh);mesh.position.copy(home);mesh.scale.copy(size);mesh.visible=!consumed;
    }
    held=[];
  }
  return {
    reset(){release(false);bites=0;for(const {mesh} of pieces)mesh.visible=true},
    scoop(){
      if(held.length)return;
      held=remaining().slice(0,5);
      held.forEach(({mesh,size},i)=>{
        spoon.add(mesh);mesh.scale.copy(size).multiplyScalar(.52);
        mesh.position.set(.015*((i%3)-1),.014+.014*Math.floor(i/3),.192+.012*(i%2));
      });
    },
    swallow(){release(true)},cancel(){release(false)},
    get bites(){return bites},get left(){return remaining().length},get held(){return held.length}
  };
}
export function tableware(scene,food,onBite=()=>{},hold=()=>false){
  const plate=new T.Group(),drawer=new T.Group(),spoon=new T.Group();
  scene.add(plate,drawer,spoon);
  plate.visible=spoon.visible=false;
  function part(root,geometry,color,x,y,z){
    const obj=new T.Mesh(geometry,new T.MeshStandardMaterial({color}));
    obj.position.set(x,y,z);root.add(obj);return obj;
  }
  const box=(root,color,w,h,d,x,y,z)=>part(root,new T.BoxGeometry(w,h,d),color,x,y,z);
  drawer.position.set(-2.86,.72,-2.972);
  box(drawer,0xffad54,.553,.225,.036,0,0,0);
  box(drawer,0x664142,.18,.026,.06,0,0,.04);
  box(drawer,0xac693e,.52,.023,.36,0,-.086,-.18);
  for(const sign of [-1,1])box(drawer,0xe08b49,.02,.12,.36,sign*.25,-.03,-.18);
  part(plate,new T.CylinderGeometry(.174,.127,.027,32),0xfff8df,0,.014,0);
  part(plate,new T.TorusGeometry(.167,.008,6,32),0x45aaaf,0,.029,0).rotation.x=Math.PI/2;
  box(spoon,0x6c4335,.017,.018,.21,0,0,.063);
  part(spoon,new T.SphereGeometry(.039,12,8),0xe5e8ef,0,0,.192).scale.set(.84,.29,1.28);
  const serving=portions(food,spoon);
  let guest,elapsed=0,clearance,raise=0,open=0,finishing=0;
  function end(){
    serving.cancel();spoon.visible=false;guest=null;open=0;raise=0;clearance=undefined;
  }
  let standing=false,until=Infinity;
  function eat(a,{atCounter=false,limit=Infinity}={}){
    if(guest||food.parent!==plate||!serving.left)return false;
    standing=atCounter;until=serving.bites+limit;
    guest=a;elapsed=finishing=0;return true;
  }
  function animate(a,dt){
    if(a!==guest)return;
    if((!standing&&!a.move.seated)||a.move.phase){end();return}
    if(food.parent!==plate){end();return}
    elapsed+=dt;
    const hum=a.vrm.humanoid,pos=a.vrm.scene.position;
    const head=a.rig.getHeadWorld(new V());
    const side=standing?-1:1;
    const pocket=pos.clone().add(new V(.19*side,standing?.82:.66,-.04*side));
    const source=plate.position.clone().add(new V(0,.067,.105*side));
    const {forward,right,up,mouth}=mouthFrame(a,head);
    const t=Math.max(0,elapsed-1.35)%3.8;
    if(!serving.held&&(!serving.left||serving.bites>=until)){
      // Return the spoon to the pocket without reaching for another bite.
      finishing+=dt;
      if(finishing>=1.36){
        open=raise=0;spoon.visible=false;
        if(!hold())end();
        return;
      }
    }else if(t>=.38&&t<1.72&&!serving.held)serving.scoop();
    else if(t>=1.72&&serving.held){serving.swallow();onBite(a)}
    open=.38*ease((t-1.11)/.44)*(1-ease((t-1.74)/.37));
    const scoop=ease((elapsed-.66)/.69);
    raise=ease((t-.46)/1.12)*(1-ease((t-2.22)/1.29));
    if(finishing)raise=1-ease(finishing/.93);
    const tip=source.clone().lerp(mouth,raise);
    tip.y+=.055*Math.sin(raise*Math.PI);
    const approach=right.clone().multiplyScalar(.58).addScaledVector(forward,.8).addScaledVector(up,-.18).normalize();
    const goal=tip.clone().add(new V(.116*side,.045,.16*side).lerp(approach.multiplyScalar(.202),raise));
    goal.lerp(pocket,Math.max(1-scoop,ease(finishing/1.05)));
    const dir=tip.clone().sub(goal).normalize();
    a.directorIK.solve({target:'front',offset:[0,0,0],fingers:'00000',worldGoal:goal,
      worldDir:dir,worldPalm:new V(-1,0,0),worldPole:new V(.9,-1,.15)},'right',ease(elapsed/.63)*(1-ease((finishing-.98)/.38)));
    hum.update();
    spoon.visible=elapsed>.56&&finishing<1;
    spoon.position.copy(hum.getNormalizedBoneNode('rightHand').getWorldPosition(new V()));
    // Keep the bowl outside the face even if the arm cannot reach its requested pose.
    const axis=tip.clone().sub(spoon.position);
    const distance=axis.length();
    axis.normalize();
    if(distance<.192)spoon.position.addScaledVector(axis,distance-.192);
    spoon.lookAt(tip);
    clearance=spoon.position.clone().addScaledVector(axis,.192).sub(head).dot(forward);
  }
  return {drawer,plate,eat,end,reset(){end();serving.reset()},animate,get mouth(){return {shape:"aa",open}},get clearance(){return clearance},get raise(){return raise},get guest(){return guest},get serving(){return serving},get bites(){return serving.bites},get utensil(){return spoon.visible}};
}
