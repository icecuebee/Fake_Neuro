import {buildSunset} from './sunset-decor.js';
import * as T from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {createChair,createLamp} from '../interaction/room.js';
import {createOccluder} from '../perceive/occluder.js';
import {makeProp,grips} from '../play/grasp.js';
import {supportPoint,insideHeight} from './world.js';
import {cupPose} from '../interaction/intentScene.js';

function box(parent,color,w,h,d,x,y,z,r=0){
  const mesh=new T.Mesh(r?new RoundedBoxGeometry(w,h,d,3,r):new T.BoxGeometry(w,h,d),
    new T.MeshStandardMaterial({color,roughness:.81}));
  mesh.position.set(x,y,z);mesh.receiveShadow=true;mesh.castShadow=true;
  parent.add(mesh);return mesh;
}
function cylinder(parent,color,r,b,h,x,y,z){
  const m=new T.Mesh(new T.CylinderGeometry(r,b,h,40),new T.MeshStandardMaterial({color}));
  m.position.set(x,y,z);m.castShadow=m.receiveShadow=true;parent.add(m);return m;
}
const wood=0x976548,cream=0xfff0cf;
function decor(scene){
  // A shallow, open-front room keeps the working area legible from above.
  box(scene,0x936548,7.6,.18,6.2,0,-.112,0,.045);
  for(let i=0;i<24;i++)box(scene,[0xe1b47f,0xeac492,0xe6bd90,0xefc99e][i%4],
    7.55,.035,.252,0,-.02,(i-11.5)*.256);
  box(scene,0xede0c8,7.7,3.65,.13,0,1.81,-2.92);
  box(scene,wood,7.7,.13,.08,0,.065,-2.815);
  for(const side of [-1,1]){
    box(scene,0xe3d5bc,.1,3.65,3.12,side*3.8,1.81,-1.38);
    box(scene,wood,.12,.12,3.12,side*3.77,.06,-1.38);
  }
  const rug=cylinder(scene,0x48796e,2.18,2.18,.009,0,.004,.48);
  rug.scale.z=.82;
  for(const r of [2.04,1.99,1.66]){
    const ring=new T.Mesh(new T.RingGeometry(r-.015,r,96),new T.MeshBasicMaterial({color:0xe9ca96}));
    ring.rotation.x=-Math.PI/2;ring.position.set(0,.011,.48);ring.scale.y=.82;scene.add(ring);
  }
  const win=box(scene,0xd2f4ef,3.58,2.14,.05,-.13,1.93,-2.82);
  win.material.emissive.setHex(0x93c5c1);win.material.emissiveIntensity=.46;
  for(let i=0;i<13;i++){
    const hill=new T.Mesh(new T.SphereGeometry(.26,16,12),new T.MeshBasicMaterial({color:[0x95be9e,0x72ab98,0x81afa2][i%3]}));
    hill.scale.set(1.2,1+.65*Math.sin(i*2),.08);
    hill.position.set(-1.64+i*.25,1.12,-2.77);scene.add(hill);
  }
  for(let i=0;i<=4;i++)box(scene,cream,.065,2.2,.09,-1.92+.895*i,1.94,-2.72);
  for(const y of [.86,1.5,3.02])box(scene,cream,3.71,.07,.12,-.13,y,-2.72);
  box(scene,wood,3.98,.09,.34,-.13,.81,-2.64,.018);
  for(const x of [-2.09,1.85]){
    for(let j=0;j<6;j++)cylinder(scene,0xe3ac74,.066,.09,2.58,x+(j-2.5)*.084,1.86,-2.52+.03*Math.cos(j*3));
  }
  for(let j=0;j<5;j++)box(scene,wood,1.13,.065,.4,2.91,j*.48+.1,-2.58,.01);
  for(const x of [2.38,3.44])box(scene,wood,.07,2.05,.4,x,1.02,-2.58,.012);
  for(let i=0;i<4;i++)for(let j=0;j<8;j++){
    const h=.26+.13*Math.abs(Math.sin(5*i+j));
    const color=[0xc05b3a,0x385c55,0xc59849,0xffe5ba,0x527b7b][(i*3+j)%5];
    box(scene,color,.105,h,.26,2.49+j*.117,.138+i*.48+h/2,-2.52,.008);
  }
  function plant(x,z,scale){
    const g=new T.Group();scene.add(g);g.position.set(x,0,z);g.scale.setScalar(scale);
    cylinder(g,0xbf6344,.27,.19,.42,0,.215,0);
    cylinder(g,0x824728,.28,.27,.05,0,.418,0);
    for(let i=0;i<13;i++){
      const a=i*2.4, leaf=new T.Mesh(new T.SphereGeometry(1,14,10),
        new T.MeshStandardMaterial({color:i%2?0x42745b:0x739055}));
      leaf.scale.set(.12,.29+.11*(i%4),.045);
      leaf.rotation.order='YXZ';leaf.rotation.set(.2+i%3*.29,a,0);
      leaf.position.set(.16*Math.sin(a),.63+.17*(i%3),.16*Math.cos(a));g.add(leaf);
    }
  }
  plant(-3.02,-.61,1.18);plant(3.04,-.87,.86);
  box(scene,wood,1.18,1.53,.06,-2.98,1.95,-2.78);
  box(scene,cream,1.08,1.43,.05,-2.98,1.95,-2.73);
  cylinder(scene,0xc4633e,.31,.31,.012,-2.98,2.11,-2.696).rotation.x=Math.PI/2;
  for(let j=0;j<4;j++)box(scene,0x467769,.83,.045,.02,-2.98,1.46+.095*j,-2.69);
}

function studio(scene){
  box(scene,0x484153,7.6,.18,6.2,0,-.092,0,.045);
  box(scene,0x21243e,7.7,3.65,.13,0,1.81,-2.92);
  for(let i=-18;i<=18;i++){
    const x=i*.201;
    cylinder(scene,Math.abs(i)>12?0x853651:0x364365,.145,.145,3.62,x,1.81,-2.74);
  }
  for(const side of [-1,1]){
    box(scene,0x21243e,.1,3.65,3.12,side*3.8,1.81,-1.38);
    for(let i=0;i<12;i++){
      const y=.9+i*.12;
      box(scene,0x815052,.07,.06,2.72,side*3.72,y,-1.38);
    }
  }
  for(const r of [2.19,2.11]){
    const ring=new T.Mesh(new T.RingGeometry(r-.018,r,96),new T.MeshBasicMaterial({color:0xb38d6c}));
    ring.rotation.x=-Math.PI/2;ring.position.set(0,.007,0);scene.add(ring);
  }
  for(let i=-6;i<=6;i++){
    const glow=new T.Mesh(new T.SphereGeometry(.043,16,12),new T.MeshBasicMaterial({color:0xffda95}));
    glow.position.set(i*.54,2.39+.015*i*i,-2.45);scene.add(glow);
  }
  const rim=new T.PointLight(0x9294ff,5,6);
  rim.position.set(-1,2,-2.25);scene.add(rim);
}

export async function buildStage(canvas,world){
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:false});
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.PCFSoftShadowMap;
  const camera=new T.PerspectiveCamera(35,1,.04,55);
  const scene=new T.Scene();
  const warm=world.decor==='sunset';
  const night=world.decor==='studio';
  scene.background=new T.Color(night?0x28273d:0xf1e7d5);
  scene.add(new T.HemisphereLight(night?0xcfd6ff:0xfff9ef,0xffe1ca,night?1:1.5));
  const sun=new T.DirectionalLight(0xffecd0,1.85);
  sun.position.set(-3.8,7,3);sun.castShadow=true;
  sun.shadow.mapSize.set(1536,1536);sun.shadow.normalBias=.013;
  Object.assign(sun.shadow.camera,{left:-4,right:4,top:4,bottom:-4,near:.1,far:18});
  if(warm){
    sun.position.set(5,7,3);sun.intensity=1.56;
    scene.add(new T.HemisphereLight(0xfff7ee,0xffe8e3,.55));
    Object.assign(sun.shadow.camera,{left:-6,right:6,top:6,bottom:-6});
    sun.shadow.camera.updateProjectionMatrix();
    scene.background.set(0xffe1c4);
  }
  scene.add(sun);
  const controls=new OrbitControls(camera,canvas);
  controls.enableDamping=true;controls.enablePan=false;controls.maxPolarAngle=1.51;
  controls.minDistance=2;controls.maxDistance=13;
  const tasks=world.items.get('parcel')?.container;
  const view=(overhead=false,focus='all')=>{
    // Spectator only. Neither view changes a resident's gaze or occlusion.
    if(world.items.has('relay')&&focus!=='all'){
      const plant=focus==='box';
      camera.position.set(...(plant?[-.17,2.22,1.01]:[1.68,2.48,3.08]));
      controls.target.set(...(plant?[1.12,.94,.34]:[0,.91,1.1]));
      controls.update();return;
    }
    if(tasks&&focus!=='all'){
      const water=focus==='water';
      const hasTools=world.items.get('parcel')?.requires;
      camera.position.set(...(water?(hasTools?[-.09,2.04,-1.64]:[-.12,1.84,-1.24]):[.16,2.36,2.52]));
      controls.target.set(...(water?(hasTools?[-1.8,.98,.18]:[-1.48,1,.14]):[1.22,.92,.46]));
      controls.update();return;
    }
    const d=Math.max(7.15,8.95/camera.aspect);
    if(warm){
      const dist=Math.max(8.85,12.2/camera.aspect);
      controls.maxDistance=Math.max(15,dist+5);
      camera.position.set(...(overhead?[0,Math.max(12.4,dist),.06]:[-1.65,dist*.49,dist]));
      controls.target.set(0,.78,0);controls.update();return;
    }
    camera.position.set(...(overhead?[0,Math.max(9,d),.06]:[tasks?2.55:-1.48,d*.47,d]));
    controls.target.set(0,.85,0);controls.update();
  };
  function resize(){
    const {clientWidth:w,clientHeight:h}=canvas;
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
  }
  resize();view();new ResizeObserver(resize).observe(canvas);
  const occluder=createOccluder(),nodes=new Map();
  const bindings=new Map();
  function attach(item,node){
    node.position.set(item.x,item.y??0,item.z);node.rotation.y=item.yaw??0;
    scene.add(node);nodes.set(item.id,node);
    if(item.opaque)node.traverse(o=>{if(o.isMesh)occluder.add(o);});
  }
  const portable=o=>makeProp(o.prop);
  const factories={
    chair:o=>createChair(new T.Color(o.color)),
    cup:portable,ball:portable,
    tool:o=>makeProp({...o.prop,tint:o.tint}),
    box:o=>{
      if(!o.container)return portable(o);
      const g=new T.Group(),{width:w,depth:d,height:h}=o.prop;
      box(g,0xc98553,w,.012,d,0,-h/2+.006,0);
      for(const s of [-1,1]){
        box(g,0xcb8250,.012,h-.01,d,s*(w/2-.006),-.005,0,.004);
        box(g,0xe2a268,w-.024,h-.01,.012,0,-.005,s*(d/2-.006),.004);
      }
      // Raised insert for a small object. The lid swings about its side hinge.
      box(g,0x79695a,w-.03,.038,d-.03,0,-h/2+.031,0,.006);
      const lid=new T.Group();lid.name='lid';lid.position.set(w/2,h/2,0);g.add(lid);
      box(lid,0xf8c481,w+.004,.016,d+.004,-w/2,0,0,.004);
      const knob=cylinder(lid,0x704130,.019,.016,.028,-w*.69,.022,-d*.27);
      knob.name='knob';
      if(o.requires)cylinder(lid,0x354353,.041,.041,.01,-w*.27,.013,-d*.18).name='pad';
      return g;
    },
    dispenser:o=>{
      const g=new T.Group();
      box(g,0x315963,.42,.82,.39,0,.41,0,.035);
      box(g,0x99c9d3,.41,.35,.16,0,.975,.12,.02);
      box(g,0xdfedea,.41,.105,.39,0,1.18,0,.023);
      cylinder(g,o.tint??0x539ec0,.162,.16,.32,0,1.39,0);
      cylinder(g,0xb3e6ed,.17,.17,.025,0,1.55,0);
      cylinder(g,0x265664,.022,.022,.058,0,1.105,-.102).name='spout';
      const jet=cylinder(g,0x55dbff,.007,.007,.105,0,1.026,-.102);
      if(o.trial)cylinder(g,0xe7f4ff,.03,.03,.012,0,1.18,-.201).rotateX(Math.PI/2).name='indicator';
      jet.name='stream';jet.visible=false;
      return g;
    },
    lamp:o=>{
      const {lamp,illuminate}=createLamp();bindings.set(o.id,illuminate);return lamp;
    },
    planter:o=>{
      const g=new T.Group(),h=o.height;
      cylinder(g,wood,.18,.23,h-.23,0,(h-.23)/2,0);
      cylinder(g,0xce8059,.22,.155,.225,0,h-.12,0);
      cylinder(g,0xf6b57d,.235,.235,.043,0,h-.035,0);
      cylinder(g,0xb78355,.209,.209,.012,0,h-.006,0).name='soil';
      const flower=new T.Group();g.add(flower);flower.position.set(0,h,.105);
      cylinder(flower,0x478054,.013,.016,.38,0,.185,0);
      for(const sign of [-1,1]){
        const leaf=new T.Mesh(new T.SphereGeometry(1,20,12),new T.MeshStandardMaterial({color:0x659958}));
        leaf.scale.set(.12,.028,.052);leaf.position.set(sign*.09,sign*.04+.17,0);
        leaf.rotation.z=sign*.52;flower.add(leaf);
      }
      for(let i=0;i<8;i++){
        const angle=i*Math.PI/4;
        const petal=new T.Mesh(new T.SphereGeometry(.055,18,12),new T.MeshStandardMaterial({color:0xffbc42}));
        petal.position.set(Math.sin(angle)*.085,.396+Math.cos(angle)*.085,0);flower.add(petal);
      }
      cylinder(flower,0x843624,.066,.066,.058,0,.396,0).rotateX(Math.PI/2);
      cylinder(g,0x75dcff,.008,.008,1,0,0,0).name='jet';
      return g;
    },
    table:o=>{
      const g=new T.Group(), [w,d]=o.size;
      box(g,0xb8784c,w,.083,d,0,o.height-.0415,0,.035);
      for(const x of [-1,1])for(const z of [-1,1])
        cylinder(g,wood,.036,.025,o.height-.06,x*(w/2-.105),(o.height-.06)/2,z*(d/2-.105));
      box(g,o.relay?0x67b9ce:o.receives?0x65aba3:0xfae7ba,.31,.008,.29,0,o.height+.004,0,.003);
      return g;
    },
    partition:o=>{
      const g=new T.Group(), [w,d]=o.size;
      box(g,0xefcc90,w,o.height,d,0,o.height/2,0);
      for(let i=0;i<=4;i++)box(g,wood,w+.035,o.height+.05,.032,0,o.height/2,d*(i/4-.5));
      for(let i=0;i<=4;i++)box(g,wood,w+.038,.032,d+.04,0,o.height*i/4,0);
      return g;
    },
    glb:async o=>(await new GLTFLoader().loadAsync(o.url)).scene
  };
  let cutaway;
  if(warm)cutaway=buildSunset(scene,world);
  else if(night)studio(scene);else decor(scene);
  for(const item of world.items.values()){
    if(warm&&['fixture','chair','table'].includes(item.type)){
      const anchor=new T.Group();
      anchor.userData.seat=item;
      attach(item,anchor);continue;
    }
    if(!Object.hasOwn(factories,item.type))throw Error('缺少物件类型 '+item.type);
    attach(item,await factories[item.type](item));
  }
  const contacts=new Map();
  for(const o of world.items.values())if(o.prop){
    contacts.set(o.id,{player:grips(o.prop,'player',true),npc:grips(o.prop,'npc',true),own:grips(o.prop,'npc')});
  }
  let faded=false;
  function showHands(on){
    if(faded===on)return;
    faded=on;
    // The meshes remain registered with the NPC raycaster even when faded.
    for(const item of world.items.values())if(item.type==='partition'){
      nodes.get(item.id).traverse(o=>{
        if(!o.isMesh)return;
        o.material.transparent=on;
        o.material.opacity=on?.075:1;
        o.material.depthWrite=!on;
        o.material.needsUpdate=true;
      });
    }
  }
  function sync(rig){
    for(const item of world.items.values()){
      const node=nodes.get(item.id);
      if(bindings.has(item.id))bindings.get(item.id)(item.enabled);
      else if(node.visible!==item.enabled){
        node.visible=item.enabled;
        if(item.opaque)node.traverse(o=>{if(o.isMesh)(item.enabled?occluder.add:occluder.remove)(o);});
      }
      if(item.type==='planter'){
        node.getObjectByName('soil').material.color.setHex(item.dry?0xb78355:0x473022);
        const jet=node.getObjectByName('jet'),p=item.jet;
        jet.visible=!!p;
        if(p){jet.scale.y=p.y-item.height;jet.position.set(p.x-item.x,item.height+jet.scale.y/2,p.z-item.z)}
      }
      if(item.trial)node.getObjectByName('indicator').material.color.setHex(item.failed?0xf13b20:0xe7f4ff);
      if(item.requires)node.getObjectByName('pad').material.color.setHex(item.latched?0x493939:0x59d39a);
      if(item.type==='dispenser')node.getObjectByName('stream').visible=!!item.flowing;
      if(item.container)node.getObjectByName('lid').rotation.z=-item.lid*1.54;
      if(!item.holder)continue;
      const liquid=node.getObjectByName('liquid');
      if(liquid){
        liquid.visible=item.servings>0;
        liquid.position.y=item.prop.height*(-.42+.24*Math.min(item.servings,3));
      }
      const surface=world.items.get(item.holder);
      if(surface){
        if(surface.container)continue;
        node.position.copy(supportPoint(item,surface));
        node.quaternion.identity();
      }else{
        const owner=rig(item.holder);
        const points=contacts.get(item.id)[item.gripRole??'player'];
        if(!owner)continue;
        if(points.length===1){
          const palm=owner.readPalm(points[0].side);
          if(palm)cupPose(node,palm,points[0],item.pouring?2.6:undefined);
        }else{
          const left=owner.readPalm('left'),right=owner.readPalm('right');
          if(!left||!right)continue;
          node.position.lerpVectors(left.point,right.point,.5);
          const axis=left.point.clone().sub(right.point);
          node.rotation.set(0,Math.atan2(-axis.z,axis.x),0);
        }
      }
    }
    // Resolve nested poses after all parent transforms, even in reordered layouts.
    for(const o of world.items.values())if(o.prop?.type==='ball'){
      const node=nodes.get(o.id),parent=world.items.get(o.holder);
      if(!parent?.container)continue;
      node.visible=o.enabled&&parent.enabled&&parent.lid>0;
      node.position.copy(nodes.get(parent.id).localToWorld(new T.Vector3(0,insideHeight(o,parent),0)));
      node.quaternion.identity();
    }
    scene.updateMatrixWorld();
  }
  function render(){controls.update();cutaway?.(camera);renderer.render(scene,camera);}
  return {canvas,scene,camera,view,controls,occluder,nodes,sync,showHands,render};
}
