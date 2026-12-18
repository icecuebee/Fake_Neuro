import { verifyInertia } from './verify-inertia.mjs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

const server=await createServer({configFile:false,plugins:[localModels],
  server:{host:'127.0.0.1',port:5268,hmr:false,open:false},logLevel:'error'});
let browser;
try {
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const rows=[];
  for(const id of Object.keys(models)) {
    const page=await browser.newPage({viewport:{width:480,height:480}});
    await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.origin!==new URL(base).origin)return route.abort();
      if(u.pathname.startsWith('/api/'))return route.fulfill({json:{configured:false}});
      return route.continue();
    });
    await page.goto(base+'?pair='+id+id);
    await page.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
    const data=await page.evaluate(id=>{
      const n=window.__npc,{rig,exchange,interactions,vrm,body}=n;
      n.setReaction(false);n.setIdle(false);n.setRecall(false);
      const {stance,reach}=rig;
      const v=(x=0,y=0,z=0)=>vrm.scene.position.clone().set(x,y,z);
      const pos=k=>vrm.humanoid.getRawBoneNode(k).getWorldPosition(v());
      const mm=x=>+(1000*x).toFixed(4);
      const results=[];
      for(const hz of [30,60]) {
        const dt=1/hz;
        function reset() {
          rig.reset();body.teleport(-0.75,1.15,Math.PI);rig.apply({dt});
        }
        reset();
        let last=v(), velocity=v(), dv=0, initial=0, reversal=0, maxSpeed=0, braking=0;
        const h=rig.arms.right.shoulder.y;
        const cut=Math.round(0.4*hz);
        for(let i=0;i<hz*5;i++){
          const goal=i<cut ? v(0.68,h-0.4,0.54) : i<hz*2 ? v(-0.48,h,0.60) : null;
          stance.update(goal,dt,'both');rig.apply({dt});
          const p=vrm.scene.position.clone();
          const speed=p.clone().sub(last).multiplyScalar(hz);
          const change=speed.distanceTo(velocity);
          if(!i) initial=speed.length();
          if(i===cut) reversal=velocity.dot(speed)/(velocity.length()*speed.length()||1);
          if(i>=2*hz) braking=Math.max(braking,change);
          dv=Math.max(dv,change);maxSpeed=Math.max(maxSpeed,speed.length());
          velocity=speed;last=p;
        }
        results.push({id,hz,mode:'reverse',first:mm(initial),maxChange:mm(dv),maxSpeed:mm(maxSpeed),
          braking:mm(braking),direction:+reversal.toFixed(4),settled:stance.settled});
        reset();
        const hand=()=>pos('rightHand'),rest=hand();
        reach.start('right',reach.preset('right',rig.arms.right.length*82,-2,-5));
        const chest=vrm.humanoid.getRawBoneNode('chest') ?? vrm.humanoid.getRawBoneNode('spine');
        const shoulder=()=>chest.worldToLocal(pos('rightUpperArm'));
        // 肩部相对胸廓测量，再放回初始世界变换，兼容厘米单位的骨架。
        const reference=chest.matrixWorld.clone();
        const base=shoulder().applyMatrix4(reference), front=rig.frame.forward.clone();
        let direction=v(),rebound=0;
        let prep=0,peak=0,tail=0,hold=0,prev=rest,returnTime=0,tailSpeed=0;
        for(let i=0;i<4*hz && reach.active;i++) {
          const back=reach.state.phase==='return';
          rig.apply({dt});
          const s=reach.state, wrist=hand();
          if(i/hz<0.2) prep=Math.max(prep,-shoulder().applyMatrix4(reference).sub(base).dot(front));
          if(s.phase==='hold'){
            hold=Math.max(hold,s.error);
            direction.copy(wrist).sub(rest).normalize();
          }
          if(back){
            returnTime+=dt;
            if(returnTime>=0.68) {
              tail=Math.max(tail,rest.distanceTo(wrist));
              rebound=Math.max(rebound,rest.clone().sub(wrist).dot(direction));
              tailSpeed=Math.max(tailSpeed,wrist.distanceTo(prev)*hz);
            }
          }
          peak=Math.max(peak,rest.distanceTo(wrist));prev=wrist;
        }
        results.push({id,hz,mode:'reach',prep:mm(prep),rebound:mm(rebound),peak:mm(peak),tail:mm(tail),tailSpeed:mm(tailSpeed),hold:mm(hold),
          end:mm(hand().distanceTo(rest)),outcome:reach.state.outcome});
        for(const mode of ['cup','box']){
          reset();
          const set=(key,value)=>{document.getElementById('pair-'+key).value=value;};
          set('prop',mode);set('side','right');set('scale','1');
          if(!exchange.start('move'))throw Error('搬运无法启动');
          let phase='',dist=0,elapsed=0,first=0,peak=0,maxChange=0,stop=0,objectChange=0;
          let before=exchange.state.target,object=exchange.state.position,old=v(),oldObj=v();
          for(let i=0;i<hz*12;i++){
            interactions.apply({dt},null);
            const s=exchange.state;
            const speed=s.target.clone().sub(before).multiplyScalar(hz);
            const actual=s.position.clone().sub(object).multiplyScalar(hz);
            if(phase==='carry'){
              const change=speed.distanceTo(old);
              if(!elapsed)first=speed.length();
              elapsed+=dt;dist+=speed.length()*dt;
              peak=Math.max(peak,speed.length());
              maxChange=Math.max(maxChange,change);
              objectChange=Math.max(objectChange,actual.distanceTo(oldObj));
              if(speed.length()<1e-6)stop=Math.max(stop,change);
            }
            phase=s.phase;
            old=speed;oldObj=actual;before=s.target;object=s.position;
            if(['done','abort'].includes(phase)) break;
          }
          results.push({id,hz,mode,first:mm(first),maxSpeed:mm(peak),maxChange:mm(maxChange),
            objectChange:mm(objectChange),stop:mm(stop),dist:mm(dist),duration:+elapsed.toFixed(4),phase});
          exchange.stop(true);
        }
      }
      return results;
    },id);
    rows.push(...data);
    console.log(id,data.filter(r=>r.hz===60).map(r=>[r.mode,r.maxChange,r.objectChange,r.tail,r.phase??r.outcome??r.direction]));
    await page.close();
  }
  const dir=process.env.MATRIX_DIR||'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-inertia.json',JSON.stringify(rows,null,2)+'\n');
  verifyInertia(rows);
}finally{await browser?.close();await server.close();}
