import {Vector3,Line3} from 'three';

// Search only when a straight approach is obstructed. Keep the player's capsule
// outside every segment, including shortcuts around the last corner.
export function playerRoute(start,goal,origin,step,blocked){
  const near=new Vector3(),line=new Line3();
  const radius=Math.min(.39,start.distanceTo(origin)-.012,goal.distanceTo(origin)-.012);
  const clear=(a,b)=>!blocked(a,b)&&(a.equals(b)?a:line.set(a,b).closestPointToPoint(origin,true,near)).distanceTo(origin)>=radius;
  if(step.move){
    for(let i=0;i<6&&blocked(goal,goal)&&goal.distanceTo(origin)>.45;i++)goal.lerp(origin,.10);
  }
  return findPath(start,goal,clear);
}

export function findPath(start,goal,clear){
  if(!clear(goal,goal))return null;
  if(clear(start,goal))return [goal];
  const pending=[{p:start,cost:0,score:0,prev:null}],best=new Map();
  best.set('0,0',0);
  const grid=.15;
  for(let n=0;n<1800&&pending.length;n++){
    pending.sort((a,b)=>b.score-a.score);
    const curr=pending.pop();
    if(clear(curr.p,goal)){
      const path=[goal];
      for(let k=curr;k.prev;k=k.prev)if(!clear(k.prev.p,path[0]))path.unshift(k.p);
      return path;
    }
    for(let x=-1;x<=1;x++)for(let z=-1;z<=1;z++){
      if(!x&&!z)continue;
      const p=curr.p.clone();p.x+=x*grid;p.z+=z*grid;
      const key=Math.round((p.x-start.x)/grid)+','+Math.round((p.z-start.z)/grid);
      const cost=curr.cost+grid*Math.hypot(x,z);
      if((best.get(key)??Infinity)<=cost+1e-6||!clear(curr.p,p))continue;
      best.set(key,cost);
      pending.push({p,cost,score:cost+p.distanceTo(goal),prev:curr});
    }
  }
  return null;
}
