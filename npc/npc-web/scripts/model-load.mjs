import { previous } from './load-baseline.mjs';
import { verifyLoad } from './verify-load.mjs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

// 仅做历史对照时才切换源码，走与正式页面相同的 Vite 编译链。
const baseline=process.argv.includes('--before');
const server=await createServer({configFile:false,plugins:baseline?[previous,localModels]:[localModels],
  server:{host:'127.0.0.1',port:5293,hmr:false,open:false},logLevel:'error'});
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
      const set=(key,value)=>{document.getElementById('pair-'+key).value=value;};
      for(const hz of [30,60])for(const prop of ['ball','cup','box']){
        const dt=1/hz,side=hz===30?'right':'left';
        rig.reset();body.teleport(-0.75,1.15,Math.PI);rig.apply({dt});
        set('prop',prop);set('side',side);set('scale','1');set('height','standard');
        if(!exchange.start('move'))throw Error('搬运无法启动');
        let prev=exchange.state,atGrip,atLift,atRest,atRelease,near=0,peak=0,drift=0,gap=0,under=0;
        const index=vrm.humanoid.getRawBoneNode(side+'IndexProximal');
        let atOpen,fingerDelay=null;
        let touchTime=null,releaseTime=null,peakLoad=0,imbalance=0,shareError=0,low=Infinity;
        const capture=()=>({
          hip:pos('hips').y,neck:pos('neck').y,
          left:pos('leftUpperArm').y,right:pos('rightUpperArm').y,
          knee:pos('leftLowerLeg').distanceTo(pos('rightLowerLeg'))
        });
        for(let i=0;i<hz*16;i++){
          interactions.apply({dt},null);
          const s=exchange.state;
          if(s.holder==='npc')gap=Math.max(gap,s.gap);
          if(s.phase==='close' && !atGrip)atGrip=capture();
          if(s.phase==='close')drift=Math.max(drift,prev.position.distanceTo(s.position));
          if(s.phase==='lift' && !atLift)atLift=capture();
          if(prev.phase==='place'){
            const v=(prev.position.y-s.position.y)*hz;
            peak=Math.max(peak,v);
            if(prev.position.y>1.043 && s.position.y<=1.043)near=v;
            if(touchTime===null && s.position.y<=1.0355){touchTime=i;atRest=capture();}
            under=Math.max(under,1.035-s.position.y);
          }
          if(s.phase==='open' && releaseTime===null){
            releaseTime=i;atOpen=index?.quaternion.clone();
          }
          if(s.phase==='open' && atOpen && fingerDelay===null && atOpen.angleTo(index.quaternion)>Math.PI/360)
            fingerDelay=Math.round(1000*(i-releaseTime)/hz);
          if(s.phase==='clear' && !atRelease)atRelease=capture();
          const f=s.effort;
          if(f && s.holder==='npc'){
            peakLoad=Math.max(peakLoad,f.total);
            if(prop==='box' && s.phase==='carry'){
              shareError=Math.max(shareError,Math.abs(f.left+f.right-f.total));
              imbalance=Math.max(imbalance,Math.abs(f.left-f.right));
              low=Math.min(low,f.left,f.right);
            }
          }
          prev=s;
          if(['done','abort'].includes(s.phase))break;
        }
        const diff=(a,b,k)=>a&&b ? mm(a[k]-b[k]) : null;
        results.push({id,hz,side,prop,shoulderHeight:mm(rig.arms[side].shoulder.y),fingerDelay,phase:prev.phase,reason:prev.reason,owners:prev.changes,
          sink:diff(atGrip,atLift,'hip'),shoulder:diff(atGrip,atLift,side),
          other:diff(atGrip,atLift,side==='left'?'right':'left'),rise:diff(atRelease,atRest,'hip'),
          neck:diff(atRelease,atRest,'neck'),landingSpeed:mm(near),peakSpeed:mm(peak),
          pause:touchTime===null||releaseTime===null?null:Math.round(1000*(releaseTime-touchTime)/hz),
          drift:mm(drift),under:mm(under),gap:mm(gap),landing:mm(prev.position.distanceTo(v(side==='right'?0.20:-0.20,1.035,0.585))),
          peakLoad,imbalance,shareError,low:prop==='box'?low:null,finalLoad:prev.effort?.total??0});
        exchange.stop(true);
      }
      return results;
    },id);
    rows.push(...data);
    console.log(id,data.map(r=>[r.prop,r.sink,r.rise,r.landingSpeed,r.phase]));
    await page.close();
  }
  const dir=baseline?'reports/before-load':process.env.MATRIX_DIR||'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-load.json',JSON.stringify(rows,null,2)+'\n');
  if(!baseline)verifyLoad(rows);
}finally{await browser?.close();await server.close();}
