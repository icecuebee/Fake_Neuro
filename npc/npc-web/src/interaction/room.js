import {Group, Mesh, MeshStandardMaterial, CylinderGeometry, SphereGeometry,
  PointLight, Raycaster, Vector2, Vector3, MathUtils} from 'three';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

function mesh(group,geo,mat,x,y,z){
  const part=new Mesh(geo,mat);
  part.position.set(x,y,z);
  part.castShadow=part.receiveShadow=true;
  group.add(part);
  return part;
}

export function createChair(color=0x379789) {
  const chair=new Group();
  const wood=new MeshStandardMaterial({color:0x955832,roughness:0.6});
  const linen=new MeshStandardMaterial({color,roughness:0.94});
  const box=(w,h,d,r)=>new RoundedBoxGeometry(w,h,d,3,r);
  for(const side of [-1,1]){
    for(const end of [-1,1]){
      const leg=mesh(chair,new CylinderGeometry(.027,.019,.41,12),wood,side*.213,.205,end*.19);
      leg.rotation.z=side*.10;
      leg.rotation.x=-end*.10;
    }
    mesh(chair,box(.045,.54,.05,.014),wood,side*.213,.64,.208).rotation.x=.09;
  }
  mesh(chair,box(.53,.055,.49,.022),wood,0,.388,0);
  mesh(chair,box(.54,.095,.50,.044),linen,0,.447,0);
  mesh(chair,box(.54,.32,.086,.04),linen,0,.805,.21).rotation.x=.10;
  return chair;
}

export function createLamp() {
  const lamp=new Group();
  const brass=new MeshStandardMaterial({color:0xb07e43,metalness:0.48,roughness:0.35});
  const shade=new MeshStandardMaterial({color:0xffe0a6,emissive:0xffa347,emissiveIntensity:0,side:2});
  mesh(lamp,new CylinderGeometry(.15,.18,.053,40),brass,0,.027,0);
  mesh(lamp,new CylinderGeometry(.016,.019,1.34,16),brass,0,.69,0);
  mesh(lamp,new CylinderGeometry(.14,.235,.32,40,1,true),shade,0,1.42,0);
  mesh(lamp,new SphereGeometry(.061,20,16),shade,0,1.35,0);
  const light=new PointLight(0xffbb78,0,3.8,2);
  light.position.set(0,1.28,0);
  lamp.add(light);
  function illuminate(on){
    light.intensity=on?2.6:0;
    shade.emissiveIntensity=on?.95:0;
  }
  return {lamp,light,illuminate};
}

export function createRoom({stage,body,avatar,cups,busy,blocked,send,notice}) {
  const chair=createChair(), {lamp,light,illuminate}=createLamp();
  chair.position.set(1.04,0,1.10);
  lamp.position.set(-1.24,0,0.23);
  stage.scene.add(chair,lamp);
  const at={x:chair.position.x,z:chair.position.z-.36};
  const legs=avatar.rig.legs;
  let mode='idle', elapsed=0, route=[], pending=null;
  legs.seat=0;
  function rise(){
    mode=legs.seat>0?'rise':'idle';
    route=[];
  }
  function action(kind){
    if(kind==='chair' && api.reserved){notice('NPC 正在使用椅子');return}
    if(kind==='lamp'){
      illuminate(!light.intensity);
      notice(light.intensity?'落地灯已打开':'落地灯已关闭');
      return;
    }
    if(kind==='chair' && mode!=='idle'){pending=null;rise();return;}
    if(busy()){notice('请先等当前交互结束');return;}
    if(kind==='chair'){
      route=[];
      if(body.pos.x<.52 && body.pos.z>.32)route.push({x:.60,z:1.18});
      route.push(at);
      mode='walk';elapsed=0;
      notice('正在走向椅子 · 再点一次取消');
    }else if(kind==='cup'){
      if(mode!=='idle'){pending='cup';rise();if(mode!=='idle')return;pending=null;}
      const stand=cups.stand;
      if(stand && ['stand','player'].includes(cups.holder) &&
         (body.pos.z<.42 || Math.hypot(body.pos.x-stand.x,body.pos.z-stand.z)>1.65)){
        const side=body.pos.x<0?-1:1;
        route=body.pos.z<.42?[{x:side*.74,z:body.pos.z},{x:side*.74,z:1.18}]:[];
        route.push({x:stand.x-.33,z:stand.z+.57});
        pending='cup';mode='walk';elapsed=0;
        notice('正在走向台座');return;
      }
      if(cups.holder==='stand')send('（拿起杯子）');
      else if(cups.holder==='player')send('（放下杯子）');
      else if(cups.holder==='npc')notice('杯子在 NPC 手中，可以说「请把杯子给我」');
    }
  }
  function update(dt){
    if(body.movingByKey && mode!=='idle'){pending=null;rise();}
    if(mode==='walk'){
      elapsed+=dt;
      const goal=route[0];
      if(busy() || elapsed>20 || blocked(goal)){
        pending=null;rise();notice('已停止自动靠近');return;
      }
      const d=Math.hypot(goal.x-body.pos.x,goal.z-body.pos.z);
      if(route.length>1 && d<.065)route.shift();
      else if(d<.012 && body.speed<.06 && body.forward.z<-.999){
        if(pending==='cup'){
          pending=null;mode='idle';route=[];action('cup');return;
        }
        mode='sit';route=[];notice('已就座 · 点椅子或按移动键起身');
      }
    }
    if(mode==='sit' || mode==='rise'){
      legs.seat=MathUtils.clamp(legs.seat+(mode==='sit'?1:-1)*dt/.65,0,1);
      if(mode==='rise' && legs.seat===0){
        mode='idle';notice('已起身');
        const next=pending;pending=null;
        if(next)action(next);
      }
    }
  }
  const canvas=stage.renderer.domElement, ray=new Raycaster(), pointer=new Vector2();
  function pick(e){
    const rect=canvas.getBoundingClientRect();
    pointer.set(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height);
    ray.setFromCamera(pointer,stage.camera);
    const targets=new Map([[chair,'chair'],[lamp,'lamp']]);
    if(cups.cup.parent.visible){
      targets.set(cups.cup,'cup');
      if(cups.standMesh.visible)targets.set(cups.standMesh,'cup');
    }
    let obj=ray.intersectObjects([...targets.keys()],true)[0]?.object;
    while(obj && !targets.has(obj))obj=obj.parent;
    return targets.get(obj);
  }
  let down;
  canvas.addEventListener('pointerdown',e=>{
    down=e.button===0?[e.clientX,e.clientY,pick(e)]:null;
  });
  canvas.addEventListener('pointercancel',()=>{down=null;});
  canvas.addEventListener('pointermove',e=>{
    if(!e.buttons)canvas.style.cursor=pick(e)?'pointer':'';
  });
  canvas.addEventListener('pointerup',e=>{
    const start=down;down=null;
    if(!start?.[2] || Math.hypot(e.clientX-start[0],e.clientY-start[1])>5)return;
    if(pick(e)===start[2])action(start[2]);
  });
  function reset(){mode='idle';route=[];pending=null;legs.seat=0;}
  const api={chair,reserved:false,objects(){
    return chair.visible?[{id:'room-chair',type:'chair',holder:'free',occupied:mode!=='idle'||api.reserved,
      point:chair.localToWorld(new Vector3(0,.805,.21))}]:[];
  },update,action,reset,get mode(){return mode;},get approach(){return route[0];},
    get seated(){return legs.seat>0;},get lit(){return light.intensity>0;}};return api;
}
