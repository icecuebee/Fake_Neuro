import { previous } from './posture-baseline.mjs';
import { verifyPosture } from './verify-posture.mjs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

// 仅做历史对照时才切换源码，走与正式页面相同的 Vite 编译链。
const baseline=process.argv.includes('--before');
const server=await createServer({configFile:false,plugins:baseline?[previous,localModels]:[localModels],
  server:{host:'127.0.0.1',port:5279,hmr:false,open:false},logLevel:'error'});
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
    const data=await page.evaluate(async id=>{
      const n=window.__npc,{rig,exchange,interactions,vrm,body}=n;
      n.setReaction(false);n.setIdle(false);n.setRecall(false);
      const v=(x=0,y=0,z=0)=>vrm.scene.position.clone().set(x,y,z);
      const pos=k=>vrm.humanoid.getRawBoneNode(k).getWorldPosition(v());
      const mm=x=>+(1000*x).toFixed(4);
      const results=[];
      const {Line3}=await import('/node_modules/three/build/three.module.js');
      const raw=k=>vrm.humanoid.getRawBoneNode(k);
      const point=(p,a,b)=>p.distanceTo(new Line3(a,b).closestPointToPoint(p,true,v()));
      const deg=(x,y)=>x.angleTo(y)*180/Math.PI;
      const round=x=>+x.toFixed(2);
      const set=(k,value)=>{document.getElementById('pair-'+k).value=value;};
      for(const hz of [30,60]) for(const [prop,level] of [['cup','standard'],['cup','knee'],['cup','floor'],['box','floor'],['ball','waist']]){
        const side=hz===30?'right':'left', spare=side==='left'?'right':'left',dt=1/hz;
        rig.reset();body.teleport(-0.75,1.15,Math.PI);rig.apply({dt});
        set('prop',prop);set('side',side);set('scale','1');set('height',level);
        if(!exchange.start('move'))throw Error('未启动');
        const len=rig.arms[side].length;
        let approachFloor=Infinity, gap=0, wrist=0,knee=Infinity,bodyGap=Infinity,free=Infinity,floor=Infinity,armSpeed=0,frames=0,grab;
        const q=raw(side+'UpperArm').quaternion.clone();
        for(let i=0;i<hz*16;i++){
          interactions.apply({dt},null);
          const s=exchange.state;
          const elbow=pos(side+'LowerArm'),hand=pos(side+'Hand'),shoulder=pos(side+'UpperArm');
          const hips=pos('hips'),neck=pos('neck');
          const speed=q.angleTo(raw(side+'UpperArm').quaternion)*hz*180/Math.PI;
          q.copy(raw(side+'UpperArm').quaternion);
          if(prop!=='box' && ['pickup','close','lift'].includes(s.phase)){
            approachFloor=Math.min(approachFloor,pos(spare+'MiddleDistal').y);
          }
          if(s.holder==='npc'){
            frames++;
            armSpeed=Math.max(speed,armSpeed);
            gap=Math.max(gap,s.gap);
            const palm=pos(side+'MiddleProximal').sub(hand);
            const angle=deg(hand.clone().sub(elbow),palm);
            wrist=Math.max(wrist,angle);
            const ck=point(pos(side+'LowerLeg'),elbow,hand);
            const spine=Math.min(...[0,0.25,0.5,0.75,1].map(t=>point(elbow.clone().lerp(hand,t),hips,neck)));
            knee=Math.min(ck,knee);bodyGap=Math.min(spine,bodyGap);
            const fe=pos(spare+'LowerArm'),fw=pos(spare+'Hand');
            const spareGap=point(pos(spare+'LowerLeg'),fe,fw);
            if(prop!=='box'){
              free=Math.min(free,spareGap);
              floor=Math.min(floor,pos(spare+'MiddleDistal').y);
            }
            if(!grab){
              const tip=pos(side+'IndexDistal'),root=pos(side+'IndexProximal');
              const index=deg(tip.clone().sub(root),palm);
              const fingers=['Index','Middle','Ring','Little'].map(k=>pos(side+k+'Distal'));
              const surface=Math.min(...fingers.map(f=>{
                const d=f.clone().sub(s.position);
                return prop==='ball'?d.length()-0.042:prop==='box'?Math.abs(d.x)-0.145:Math.hypot(d.x,d.z)-0.046;
              }));
              const hip=pos(side+'UpperLeg'),shin=pos(side+'LowerLeg'),foot=pos(side+'Foot');
              grab={bend:round(angle),knee:mm(ck),free:mm(spareGap),spine:mm(spine),
                elbow:round(deg(elbow.clone().sub(shoulder),hand.clone().sub(elbow))),index:round(index),
                finger:mm(surface),kneeFlex:round(deg(shin.clone().sub(hip),foot.clone().sub(shin))),
                head:mm(pos('head').y),tip:mm(pos(spare+'MiddleDistal').y),width:mm(shin.distanceTo(pos(spare+'LowerLeg')))};
            }
          }
          if(['done','abort'].includes(s.phase))break;
        }
        const s=exchange.state;
        results.push({id,hz,side,prop,level,phase:s.phase,frames,grab,wrist:round(wrist),armSpeed:round(armSpeed),gap:mm(gap),
          approachFloor:mm(approachFloor),knee:mm(knee),torso:mm(bodyGap),free:mm(free),floor:mm(floor),length:mm(len)});
        exchange.stop(true);
      }
      return results;
    },id);
    rows.push(...data);
    console.log(id,data.map(r=>[r.level,r.grab?.bend,r.grab?.knee,r.phase]));
    await page.close();
  }
  const dir=baseline?'reports/before-posture':process.env.MATRIX_DIR||'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-posture.json',JSON.stringify(rows,null,2)+'\n');
  if(!baseline)verifyPosture(rows);
}finally{await browser?.close();await server.close();}
