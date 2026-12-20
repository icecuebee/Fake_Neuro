import { previous } from './sequence-baseline.mjs';
import { verifySequence } from './verify-sequence.mjs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

// 仅做历史对照时才切换源码，走与正式页面相同的 Vite 编译链。
const baseline=process.argv.includes('--before');
const server=await createServer({configFile:false,plugins:baseline?[previous,localModels]:[localModels],
  server:{host:'127.0.0.1',port:5277,hmr:false,open:false},logLevel:'error'});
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
        const raw=k=>vrm.humanoid.getRawBoneNode(k);
        const keys=['neck','hips','rightShoulder','rightUpperArm','rightLowerArm','rightHand','rightIndexProximal'];
        const start=keys.map(k=>raw(k)?.quaternion.clone());
        const onset={}, peaks={}, peakAt={}, rest=pos('rightHand');
        const set=(k,value)=>{document.getElementById('pair-'+k).value=value;};
        set('prop','cup');set('side','right');set('height','standard');set('scale','1');
        if(!exchange.start('move'))throw Error('无法启动');
        const samples=[], release={}, prev=keys.map(k=>raw(k)?.quaternion.clone());
        let last='',gap=0,phase='',free=0,open=0,held=0,maxCurl=0;
        let lead=0, eye=0, arc=0,clear=0,close=0;
        const src=exchange.state.position.clone();
        const gaze=vrm.lookAt?.target?.position;
        for(let i=1;i<=hz*11;i++){
          interactions.apply({dt},null);
          const s=exchange.state, ms=+(i*1000/hz).toFixed(2);
          phase=s.phase;
          if(phase==='abort')throw Error(id+' '+s.reason);
          if(!eye && gaze && gaze.distanceTo(src)<0.25)eye=ms;
          if(phase==='lift' && gaze && gaze.x>0)lead++;
          if(phase==='carry')samples.push(s.position);
          if(phase==='close' && !close)close=ms;
          if(phase==='done' && !clear)clear=ms;
          if(s.holder==='npc')gap=Math.max(gap,s.gap);
          keys.forEach((key,j)=>{
            const q=raw(key)?.quaternion;
            if(!q)return;
            const angle=q.angleTo(start[j])*180/Math.PI;
            const speed=q.angleTo(prev[j])*hz;
            prev[j].copy(q);
            if(phase==='pickup'){
              if(angle>0.45 && !onset[key])onset[key]=ms;
              if(speed>(peaks[key]??0)){peaks[key]=speed;peakAt[key]=ms;}
            }
            if(phase==='done' && speed>0.12)release[key]=+(ms-clear).toFixed(2);
            if(key==='rightIndexProximal') {
              if(phase==='pickup')maxCurl=Math.max(maxCurl,angle);
              if(phase==='close' && last==='pickup')open=angle;
              if(phase==='carry')held=Math.max(held,angle);
            }
          });
          if(phase==='done' && !reach.active && stance.settled){free=+(ms-clear).toFixed(2);break;}
          last=phase;
        }
        const origin=samples[0], axis=samples.at(-1).clone().sub(origin).normalize();
        for(const p of samples){
          const d=p.clone().sub(origin);
          arc=Math.max(arc,d.addScaledVector(axis,-d.dot(axis)).length());
        }
        const deg=x=>+x.toFixed(2);
        results.push({id,hz,phase,eye,onset,peakAt,lead,close,clear,release,free,arc:mm(arc),
          maxCurl:deg(maxCurl),open:deg(open),held:deg(held),gap:mm(gap),end:mm(pos('rightHand').distanceTo(rest))});
        exchange.stop(true);
      }
      return results;
    },id);
    rows.push(...data);
    console.log(id,data[1].onset,data[1].arc,data[1].end);
    await page.close();
  }
  const dir=baseline?'reports/before-sequence':process.env.MATRIX_DIR||'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-sequence.json',JSON.stringify(rows,null,2)+'\n');
  if(!baseline)verifySequence(rows);
}finally{await browser?.close();await server.close();}
