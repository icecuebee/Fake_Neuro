import * as T from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

// Bake fixed props into vertex-coloured batches. Collision and seat anchors
// stay in the world registry; no individual draw call per tile or leaf.
export function buildSunset(scene,world){
  const cream=0xffedce,wood=0xd48244,honey=0xffb434,oak=0xf6bb76,rose=0xf07859,
    blue=0x677fc9,sea=0x58877a,dark=0x713e32,white=0xfff8eb;
  const group=new T.Group(),fixed=new T.Group();
  scene.add(fixed);
  let count=0;
  function bake(name,shadow=true){
    group.updateMatrixWorld(true);
    const geometries=[];
    group.traverse(o=>{
      if(!o.isMesh)return;
      const g=o.geometry.index?o.geometry.toNonIndexed():o.geometry;
      g.deleteAttribute('uv');
      g.applyMatrix4(o.matrixWorld);
      const c=new Float32Array(g.attributes.position.count*3);
      for(let i=0;i<c.length;i+=3)o.userData.tint.toArray(c,i);
      g.setAttribute('color',new T.BufferAttribute(c,3));
      geometries.push(g);
    });
    const geo=mergeGeometries(geometries);
    const mesh=new T.Mesh(geo,new T.MeshLambertMaterial({vertexColors:true}));
    mesh.name=name;mesh.castShadow=shadow;mesh.receiveShadow=true;
    fixed.add(mesh);count+=geo.attributes.position.count/3;
    group.clear();geometries.forEach(g=>g.dispose());
    return mesh;
  }
  let parent=group;
  function shape(g,c,x,y,z){
    const m=new T.Mesh(g);m.userData.tint=new T.Color(c);
    m.position.set(x,y,z);parent.add(m);return m;
  }
  function box(c,w,h,d,x,y,z,r=0){
    return shape(r?new RoundedBoxGeometry(w,h,d,1,r):new T.BoxGeometry(w,h,d),c,x,y,z);
  }
  function cyl(c,r,h,x,y,z,b=r,n=12){
    return shape(new T.CylinderGeometry(r,b,h,n),c,x,y,z);
  }
  function ball(c,x,y,z,w,h=w,d=w){
    const m=shape(new T.SphereGeometry(1,10,6),c,x,y,z);
    m.scale.set(w,h,d);return m;
  }
  function local(x,y,z,yaw,fn){
    const prev=parent;
    parent=new T.Group();prev.add(parent);parent.position.set(x,y,z);parent.rotation.y=yaw;
    fn();parent=prev;
  }
  function pot(x,y,z,s){
    local(x,y,z,0,()=>{
      parent.scale.setScalar(s);
      cyl(cream,.19,.32,0,.16,0,.135);
      cyl(rose,.19,.035,0,.26,0);
      for(let i=0;i<7;i++){
        const a=i*2.4;
        const leaf=shape(new T.OctahedronGeometry(1),[0x549969,0x96ba55,0x78a951][i%3],.14*Math.sin(a),.51+i*.045,.14*Math.cos(a));
        leaf.scale.set(.11,.31,.073);leaf.rotation.set(.36,a,.55,'YXZ');
      }
    });
  }
  function bouquet(x,y,z){
    ball(cream,x,y+.085,z,.08,.1,.08);
    cyl(white,.045,.06,x,y+.18,z);
    for(let i=0;i<5;i++){
      const a=i*2.4;
      cyl(0x628558,.005,.15,x+.032*Math.sin(a),y+.25,z+.032*Math.cos(a),.005,5);
      ball(i%2?rose:0xffb2ae,x+.058*Math.sin(a),y+.31+(i%2)*.034,z+.058*Math.cos(a),.046);
    }
  }
  // Light planked floor and a flat floral rug.
  box(wood,8.64,.14,7.34,0,-.082,0);
  for(let j=0;j<25;j++){
    let x=-4.3;
    for(let k=0;x<4.29;k++){
      const w=Math.min(!k?1+(j%3)*.54:2.53,4.3-x);
      box([0xe7aa73,0xf1b880,0xebb078,0xeeb47d][(j*3+k)%4],w-.006,.016,.288,x+w/2,-.008,-3.504+j*.292);x+=w;
    }
  }
  box(0xe88166,2.46,.013,2.91,1.76,.009,.78);
  box(cream,2.34,.009,2.79,1.76,.018,.78);
  for(const x of [.97,2.53])for(const z of [-.23,1.76]){
    for(let i=0;i<5;i++){
      const a=i*Math.PI*.4;
      const p=cyl(0xff9377,.092,.004,x+.123*Math.sin(a),.025,z+.123*Math.cos(a),.092,10);
      p.scale.z=1.35;p.rotation.y=a;
    }
    cyl(honey,.081,.006,x,.027,z);
  }
  bake('maple-floor',false);
  // The two outside walls disappear separately when orbiting behind them.
  box(0xffdec3,8.7,3.42,.11,0,1.71,-3.71);
  box(wood,8.6,.13,.05,0,.065,-3.62);
  box(wood,8.64,.09,.16,0,3.36,-3.6);
  for(const x of [2.53,3.36]){
    box(wood,.68,.9,.045,x,1.88,-3.62);
    box(cream,.6,.82,.05,x,1.88,-3.61);
    box(x<3?0xe88c72:0x94b4c7,.52,.72,.05,x,1.88,-3.6);
    ball(0xffdc83,x+.06,2,-3.56,.12,.12,.014);
    for(let i=0;i<3;i++)ball(cream,x-.12+.1*i,1.8+i%2*.04,-3.55,.105,.065,.015);
  }
  box(0xffd7b3,.12,3.42,2.64,-4.36,1.71,-2.36);
  box(wood,.15,.105,2.67,-4.34,3.36,-2.36);
  box(wood,.15,.105,2.67,-4.34,.055,-2.36);
  const back=bake('apricot-wall',false);
  local(4.31,0,0,-Math.PI/2,()=>{
    box(0xffdec3,7.3,3.4,.08,0,1.7,-.042);
    box(wood,7.3,.13,.05,0,.065,.02);
    box(wood,7.3,.1,.12,0,3.35,0);
    box(0xffbe88,4.1,1.98,.05,.16,2,.04);
    for(let i=0;i<5;i++)box([0xffdc98,0xffc398,0xffbfa0,0xffb0a1,0xf79898][i],4.02,.4,.03,.16,1.2+i*.396,.07);
    ball(0xfff2b8,1.18,2.2,.1,.32,.32,.02);
    for(let i=0;i<14;i++){
      const x=-1.65+.28*i;
      ball(i%3?0xd68c7c:0xbb827e,x,1.26,.145,.26,.28+.13*Math.sin(i*1.45),.032);
      if(i%3===0)ball(cream,x,2.53+.1*Math.sin(i),.13,.25,.049,.024);
    }
    for(let i=0;i<7;i++){
      const x=-1.52+i*.56;
      box(i%2?0xffcf98:0xffe4bc,.51,.29,.05,x,1.18,.175);
      box(0xbb6150,.56,.088,.08,x,1.35,.18);
      box(0xa07464,.13,.16,.08,x,1.19,.18);
    }
    for(const x of [-1.86,-.54,.82,2.18])box(wood,.055,2,.10,x,2,.235);
    for(const y of [1,3])box(oak,4.23,.085,.31,.16,y,.19);
    for(const x of [-1.93,2.24])for(let i=-2;i<=2;i++){
      const f=box(i%2?0xf28465:0xff9e77,.14,2.34,.13,x+i*.108,1.97,.32,.05);f.rotation.z=.03*i;
    }
    box(dark,4.99,.045,.06,.16,3.15,.32);
  });
  const windowWall=bake('peach-window',false);
  windowWall.material.emissive.set(0x663829);
  // Kitchen runs along the back. Tile colour changes cost no extra draws.
  box(wood,5.14,.86,.63,-1.72,.43,-3.33);
  for(let i=0;i<9;i++){
    const x=-4+.57*i;
    for(const y of [.46,2.38]){
      box(i%3?honey:0xf69a37,.555,.75,.63,x,y,-3.29,.023);
      box(dark,.18,.026,.06,x,y<1?.71:2.12,-2.956);
    }
  }
  box(cream,5.17,.072,.735,-1.72,.884,-3.275,.024);
  for(let i=0;i<24;i++)for(let j=0;j<5;j++)
    box((i+j)%2?0xffad93:0xffd7b6,.208,.21,.03,-4.19+.214*i,1.03+.216*j,-3.624);
  box(0x755451,.82,.034,.51,-2.72,.94,-3.27);
  for(const x of [-2.94,-2.5])cyl(0x40383c,.14,.03,x,.962,-3.26);
  box(cream,1.12,.14,.68,-2.72,1.98,-3.29,.038);
  box(0x899899,.79,.018,.45,-.47,.926,-3.3,.008);
  box(0x56686e,.7,.02,.38,-.47,.93,-3.3);
  cyl(wood,.025,.32,-.47,1.08,-3.56);
  box(wood,.052,.05,.26,-.47,1.24,-3.46,.02);
  cyl(wood,.028,.09,-.47,1.21,-3.34);
  for(let i=0;i<3;i++){
    cyl(i===1?sea:cream,.081,.21,-1.61+i*.21,1.025,-3.35);
    cyl(wood,.084,.035,-1.61+i*.21,1.146,-3.35);
  }
  pot(.48,.92,-3.29,.54);
  box(white,.84,1.27,.79,1.31,.65,-3.25,.065);
  box(white,.84,.72,.79,1.31,1.66,-3.25,.065);
  for(const y of [1.15,1.43])box(wood,.26,.038,.08,1.15,y,-2.837,.015);
  for(let i=0;i<3;i++)ball([rose,honey,sea][i],1.36+.1*i,1.73+.08*Math.sin(i*4),-2.84,.052,.054,.025);
  pot(3.65,0,-2.36,1.48);
  // Peninsula, open leg room and exactly three stools, foot rails face the counter.
  box(oak,2.44,.086,.7,-3.08,.857,-1.46,.026);
  box(0xffd39b,2.33,.824,.34,-3.12,.412,-1.62);
  for(const x of [-4.23,-1.95])box(wood,.09,.85,.66,x,.425,-1.46);
  for(const x of [-3.7,-2.46]){
    cyl(dark,.012,1.03,x,2.85,-1.46,.012,8);
    cyl(0xf48139,.087,.22,x,2.27,-1.46,.245,16);
    cyl(0xffedab,.231,.031,x,2.15,-1.46);
  }
  bouquet(-4.16,.9,-1.54);
  cyl(cream,.19,.08,-2.075,.94,-1.55,.125);
  for(let i=0;i<3;i++)ball(0xff9820,-2.155+.08*i,1.035+i%2*.052,-1.55,.069);
  for(const o of world.items.values()){
    if(o.style==='stool')local(o.x,0,o.z,0,()=>{
      for(const x of [-.15,.15])for(const z of [-.14,.14]){
        const leg=box(wood,.046,.61,.046,x,.303,z);leg.rotation.z=x*.49;
      }
      box(wood,.37,.039,.045,0,.207,-.193);
      box(rose,.44,.092,.42,0,.584,0,.043);
      for(const x of [-.144,.144])box(wood,.033,.29,.04,x,.715,.18);
      box(rose,.419,.183,.074,0,.867,.177,.035);
    });
    if(o.type==='table')local(o.x,0,o.z,0,()=>{
      const [w,d]=o.size;
      const top=cyl(oak,w/2,.067,0,o.height-.034,0,w/2,24);top.scale.z=d/w;
      for(const i of [-1,1])for(const j of [-1,1])
        cyl(wood,.038,o.height-.055,i*w*.26,(o.height-.055)/2,j*d*.26,.026,8);
    });
  }
  bouquet(1.75,.4,1.1);
  for(let i=0;i<2;i++)box(i?sea:rose,.26,.034,.19,1.72,.417+.034*i,.48).rotation.y=.13*i;
  function sofa(x,z,yaw,n,c,acc){
    local(x,0,z,yaw,()=>{
      const w=n===3?2.24:.9,span=(w-.26)/n;
      for(const dx of [-1,1])for(const dz of [-1,1])cyl(wood,.048,.17,dx*(w/2-.12),.085,dz*.29,.034,8);
      box(c,w,.16,.81,0,.21,0,.066);
      for(let i=0;i<n;i++){
        const cx=(i-(n-1)/2)*span;
        box(c,span-.008,.17,.66,cx,.355,.071,.077);
        box(c,span-.006,.62,.205,cx,.604,-.277,.078).rotation.x=-.1;
      }
      for(const sign of [-1,1]){
        box(c,.145,.39,.8,sign*(w/2-.072),.441,0,.064);
        if(n===1&&sign===1)continue;
        const px=sign*(w/2-.30);
        box(sign===1?cream:acc,.32,.32,.112,px,.627,-.084,.05).rotation.z=sign*.17;
        if(sign===1){
          for(let j=0;j<5;j++)ball(rose,px+.063*Math.sin(j*1.257),.63+.063*Math.cos(j*1.257),-.022,.044,.045,.012);
          ball(honey,px,.63,-.011,.036,.036,.01);
        }else{
          for(const v of [-.09,0,.09]){
            box(0xffb294,.017,.276,.008,px+v,.63,-.025);
            box(0xffb294,.276,.017,.008,px,.63+v,-.024);
          }
        }
      }
    });
  }
  sofa(3.59,.48,-Math.PI/2,3,blue,rose);
  const single=world.get('solo');
  sofa(single.x,single.z,single.yaw-Math.PI,1,honey,cream);
  bake('sunset-furniture');
  scene.userData.roomTriangles=count;
  return camera=>{
    back.visible=camera.position.z>-3.58;
    windowWall.visible=camera.position.x<4.02;
  };
}
