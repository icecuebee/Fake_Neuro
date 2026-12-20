import { probeDirections } from './model-directions.mjs';
import { verifyCoordination, verifyDirections } from './verify-coordination.mjs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

const server=await createServer({configFile:false,plugins:[localModels],
  server:{host:'127.0.0.1',port:5273,hmr:false,open:false},logLevel:'error'});
let browser;
try {
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const rows=[], directions=[];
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
    const data=await page.evaluate(({id,samples})=>{
      const n=window.__npc,{rig,exchange,interactions,vrm,body}=n;
      n.setReaction(false);n.setIdle(false);n.setRecall(false);
      const {stance,reach}=rig;
      const v=(x=0,y=0,z=0)=>vrm.scene.position.clone().set(x,y,z);
      const pos=k=>vrm.humanoid.getRawBoneNode(k).getWorldPosition(v());
      const mm=x=>+(1000*x).toFixed(4);
      const results=[];
      for(const [hz,prop,side] of samples) {
        const dt=1/hz;
        function reset() {
          rig.reset();body.teleport(-0.75,1.15,Math.PI);rig.apply({dt});
        }
        const set=(key,value)=>{document.getElementById('pair-'+key).value=value;};
        for(const level of ['standard','chest','waist','thigh','knee','floor']) {
          reset();
          set('prop',prop);set('side',side);set('scale','1');set('height',level);
          const hip=pos('hips'), rest=pos('neck').sub(hip).normalize();
          const feet=['leftFoot','rightFoot'].map(k=>({k,y:pos(k).y}));
          if(!exchange.start('move'))throw Error('搬运无法启动');
          const start=exchange.state.position;
          let phase='',slip=0,floor=0,gap=0,speed=0;
          let last=start, pose;
          for(let i=0;i<hz*16;i++) {
            interactions.apply({dt},null);
            const s=exchange.state;
            let min=Infinity;
            for(const f of feet){
              const p=pos(f.k), dy=p.y-f.y;
              min=Math.min(min,dy);
              if(dy>0.0001)f.anchor=null;
              else {f.anchor??=p;slip=Math.max(slip,p.distanceTo(f.anchor));}
            }
            floor=Math.max(floor,Math.abs(min));
            if(s.holder==='npc')gap=Math.max(gap,s.gap);
            speed=Math.max(speed,s.position.distanceTo(last)*hz);
            last=s.position;
            if(!pose || phase==='pickup') {
              const hips=pos('hips'), shoulder=pos(side+'UpperArm'), hand=pos(side+'Hand');
              const spine=pos('neck').sub(hips).normalize();
              const inclination=d=>Math.atan2(d.dot(rig.frame.forward),d.y);
              pose={tilt:+((inclination(spine)-Math.atan2(rest.z,rest.y))*180/Math.PI).toFixed(2),
                hip:mm(hip.y-hips.y),arm:mm(shoulder.y-hand.y),height:mm(start.y),travel:mm(stance.state.travel),
                error:mm(reach.stateFor(side)?.error ?? 0),limited:reach.stateFor(side)?.limited,
                protected:reach.stateFor(side)?.protected};
            }
            phase=s.phase;
            if(['done','abort'].includes(phase))break;
          }
          const s=exchange.state;
          const goal=v(side==='right'?0.20:-0.20,1.035,0.585);
          results.push({id,hz,prop,side,level,...pose,phase,reason:s.reason,slip:mm(slip),floor:mm(floor),
            gap:mm(gap),speed:mm(speed),landing:mm(last.distanceTo(goal)),phases:s.history});
          exchange.stop(true);
        }
      }
      return results;
    },{id,samples:[[30,'cup','right'],[60,'cup','left'],[30,'box','left'],[60,'box','right'],[30,'ball','right']]});
    rows.push(...data);
    directions.push(...await page.evaluate(probeDirections,id));
    console.log(id,data.filter(r=>r.phase!=='done').map(r=>[r.level,r.prop,r.hz,r.reason,r.error]));
    await page.close();
  }
  const dir=process.env.MATRIX_DIR||'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-coordination.json',JSON.stringify(rows,null,2)+'\n');
  writeFileSync(dir+'/model-directions.json',JSON.stringify(directions,null,2)+'\n');
  verifyCoordination(rows);
  verifyDirections(directions);
}finally{await browser?.close();await server.close();}
