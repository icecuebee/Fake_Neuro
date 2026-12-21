import {createFeed} from './phone-feed.js';
import {phoneGrip} from './phone-grip.js';
import * as T from 'three';

export function createPhone(a){
  const feed=createFeed();
  const root=a.vrm.scene,phone=new T.Group();
  root.add(phone);phone.visible=false;
  function box(color,w,h,d,x,y,z){
    const part=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color}));
    part.position.set(x,y,z);phone.add(part);return part;
  }
  box(0x45405c,.079,.154,.012,0,0,0);
  box(0xa6e7ff,.071,.143,.002,0,0,-.007);
  box(0x191831,.026,.036,.003,.021,.052,.007);
  const cards=[0,1,2].map(i=>box([0x8073bf,0x2195a7,0xff9775][i],.058,.026,.001,0,0,-.009));
  const canvas=globalThis.document?.createElement?.('canvas');
  if(canvas){
    canvas.width=384;canvas.height=156;
    const ctx=canvas.getContext('2d'),map=new T.CanvasTexture(canvas);
    const label=new T.Mesh(new T.PlaneGeometry(.068,.028),new T.MeshBasicMaterial({map}));
    label.rotation.y=Math.PI;
    label.position.set(0,.052,-.011);
    phone.add(label);
    let last;
    label.onBeforeRender=()=>{
      const post=feed.current;
      if(!post||post===last)return;
      last=post;
      ctx.fillStyle='#fff';ctx.fillRect(0,0,384,156);
      ctx.fillStyle='#182947';ctx.font='bold 46px sans-serif';
      ctx.fillText(post.title.slice(0,8),10,60,364);
      ctx.fillText(post.title.slice(8),10,122,364);
      map.needsUpdate=true;
    };
  }
  const bone=name=>a.vrm.humanoid.getNormalizedBoneNode(name);
  const hand=bone('rightHand'),finger=bone('rightMiddleProximal');
  const grip=phoneGrip(bone,hand);
  const left=bone('leftEye')??bone('head'),right=bone('rightEye')??left;
  const center=new T.Vector3(),eyes=new T.Vector3(),tmp=new T.Vector3();
  const screen=new T.Matrix4(),up=new T.Vector3(0,1,0),rotation=new T.Quaternion();
  const focus=new T.Vector3();
  phone.name='yuPhone';
  let idle=0,lift=0,time=0,listen=0,mode='pocket',out=0;
  function update(dt,free,called,working){
    grip.restore();
    if(called)listen=3;
    else listen=Math.max(0,listen-dt);
    idle=free&&!listen?idle+dt:0;
    const keep=!working&&(idle>6||(out>.9&&listen>0));
    out=T.MathUtils.clamp(out+(keep?1:-1)*dt*2.3,0,1);
    lift=T.MathUtils.clamp(lift+(keep&&!listen&&out>.65?1:-1)*dt*2.7,0,1);
    mode=!out?'pocket':!keep?'stowing':listen?'listening':lift<1?'drawing':'scrolling';
    feed.tick(dt,mode==='scrolling');
    phone.visible=out>.35;
    phone.scale.setScalar(T.MathUtils.smoothstep(out,.35,.78));
    if(!out&&!lift)return {};
    time+=dt*lift;
    const swipe=Math.pow(Math.max(0,Math.sin(time*3)),5);
    cards.forEach((c,i)=>c.position.y=((i+time*.55)%3-1.5)*.038);
    const axis=(axis,deg,w)=>[{axis,deg,w}];
    const raised=T.MathUtils.smoothstep(lift,0,1);
    const pose={
      rightUpperArm:[{aim:{elev:-55+11*raised,azim:33+21*raised,twist:17-19*raised},w:out}],
      rightLowerArm:axis('bend',57+30*raised+swipe*raised*1.4,out),
      head:axis('right',-19,lift),neck:axis('right',-7,lift)
    };
    return pose;
  }
  function attach(){
    if(!phone.visible)return;
    left.getWorldPosition(eyes).lerp(right.getWorldPosition(tmp),.5);
    const wrist=hand.getWorldPosition(tmp);
    const width=finger?wrist.distanceTo(finger.getWorldPosition(center)):.067;
    center.copy(wrist);center.y+=.055;
    // Solve the palm offset in screen coordinates as the screen turns toward the eyes.
    for(let i=0;i<5;i++){
      screen.lookAt(center,eyes,up);
      rotation.setFromRotationMatrix(screen);
      center.set(width*1.18,.054,-.008).applyQuaternion(rotation).add(wrist);
    }
    phone.quaternion.copy(root.getWorldQuaternion(new T.Quaternion()).invert()).multiply(rotation);
    phone.position.copy(root.worldToLocal(center));
    grip.apply(phone,phone.scale.x,lift*Math.pow(Math.max(0,Math.sin(time*3)),5));
    a.vrm.humanoid.update();
    // Scan down a few lines, then return toward the top on each thumb stroke.
    const phase=(time*3+Math.PI*1.5)%(2*Math.PI)/(2*Math.PI);
    const row=phase<.8?1-2*phase/.8:-1+2*T.MathUtils.smoothstep(phase,.8,1);
    phone.localToWorld(focus.set(.006*Math.sin(time*5),row*.046,-.009));
  }
  return {feed,update,attach,get target(){return phone.visible&&lift>.18?focus:null},get mode(){return mode},get lift(){return lift}};
}
