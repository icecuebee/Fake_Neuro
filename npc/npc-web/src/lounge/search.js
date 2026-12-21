import {Vector3} from 'three';
import {findPath} from './player-route.js';

// Patrol fixed open spaces. Hidden player position is only used for collision.
export function searchForPlayer(a,blocked,body,signal){
  const stance=a.rig.stance,pos=a.vrm.scene.position;
  const side=pos.x>0?1:-1;
  const points=[[0,-1.28],[side*1.96,1.7],[0,1.58],[-side*1.96,1.7],[-side*1.8,-.85]];
  let visible=0,base=stance.state.yaw,angle=0,path=[],time=0;
  return new Promise(resolve=>{
    function finish(found){a.search=null;a.status='';resolve(found)}
    function next(){
      while(points.length){
        const [x,z]=points.shift();
        path=findPath(pos,new Vector3(x,0,z),(p,q)=>!blocked(p,q))??[];
        if(path.length)return;
      }
      finish(false);
    }
    a.search=dt=>{
      if(signal.aborted||(time+=dt)>38)return finish(false);
      if(a.canTarget()){
        stance.walkTo(pos.clone(),Math.atan2(body.pos.x-pos.x,body.pos.z-pos.z),dt);
        if((visible+=dt)>.36)return finish(true);
        return;
      }
      visible=0;
      if(!path.length){
        a.status='转身找你';
        angle+=dt*1.48;
        stance.walkTo(pos.clone(),base+Math.min(angle,2*Math.PI),dt);
        if(angle>2*Math.PI+.5)next();
        return;
      }
      a.status='四处找你';
      const [way,after]=path;
      if(blocked(pos,way))return next();
      const yaw=Math.atan2(way.x-pos.x,way.z-pos.z);
      const arrived=stance.walkTo(way,pos.distanceTo(way)<.15?stance.state.yaw:yaw,dt,
        (q,p)=>blocked(p,q)||q.distanceTo(body.pos)<Math.min(.46,p.distanceTo(body.pos)));
      if(arrived||pos.distanceTo(way)<.07&&(!after||!blocked(pos,after))){
        path.shift();base=stance.state.yaw;angle=0;
      }
    };
  });
}
