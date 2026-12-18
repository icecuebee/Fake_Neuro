import { reducedModel } from './reduced-model.mjs';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { readBindings, runControls } from './model-controls.mjs';
import { runProbes } from './model-probes.mjs';

import { models, localModels } from './model-files.mjs';
const ids=Object.keys(models);
const control=process.argv.includes('--controls');
const reduced=process.argv.includes('--reduced');
const requested=process.argv.slice(2).filter(f=>!f.startsWith('--'));
const pairs=reduced?(requested.length?requested:['AA-physical','GG-physical','GG-middle','RR-little','AA-digits','RR-shoulder','AA-chest']):control?['GG','RR','AA','HH','EE','HH395','HH380','HH365']:requested.length ? requested : [...ids.map(k=>k+k), ...ids.flatMap(k=>ids.filter(l=>l!==k).map(l=>k+l))];
const report={files:Object.fromEntries(ids.map(k=>[k,{path:models[k],...readBindings(readFileSync(models[k])),
  sha256:createHash('sha256').update(readFileSync(models[k])).digest('hex')}])), pairs:{}};
const dir=process.env.MATRIX_DIR || (requested.length?'shots':'reports');
mkdirSync(dir,{recursive:true});
const server=await createServer({configFile:false,plugins:[localModels],server:{port:5254,host:'127.0.0.1',open:false,
  fs:{deny:['*.local.json','**/*.local.json','**/.git/**','.env*']},
  hmr:false,watch:{ignored:['**/reports/**','**/shots/**']}},logLevel:'error'});
await server.listen();
const base=server.resolvedUrls.local[0];
let b;
try {
  b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  // 每个配对有独立的浏览器上下文。机器资源足够时可并行跑若干页。
  const jobs=Math.max(1,Math.min(3,parseInt(process.env.MODEL_JOBS,10)||1));
  const remaining=pairs.slice();
  async function runPair(pair){
    const standOff=pair.length===2?null:Number(pair.slice(2))/1000;let patchCount=0;
    const [npc,player]=pair;
    if(!models[npc]||!models[player])throw Error('无效配对 '+pair);
    const sample=reduced?reducedModel(readFileSync(models[npc]),pair.split('-')[1]):null;
    const page=await b.newPage({viewport:{width:640,height:540}});
    const errors=[];
    page.on('pageerror', e=>errors.push(e.message));
    try {
      await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
      await page.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.origin!==new URL(base).origin)return route.abort();
        if(sample && url.pathname==='/__sample/'+npc+'.vrm')
          return route.fulfill({body:sample.bytes,contentType:'model/gltf-binary'});
        if(control && standOff!==null && url.pathname==='/src/play/reachStance.js'){
          const res=await route.fetch();const body=await res.text();
          if(!body.includes('distance - standOff'))return route.abort();
          patchCount++;
          return route.fulfill({response:res,body:body.replace('distance - standOff','distance - '+standOff)});
        }
        if(url.pathname.startsWith('/api/'))return route.fulfill({json:{configured:false}});
        return route.continue();
      });
      await page.goto(base+'?pair='+pair.slice(0,2));
      await page.waitForFunction(()=>window.__npc?.perception||document.body.innerText.includes('启动失败'),null,{timeout:60000});
      if(control){
        const {rows,images}=await page.evaluate(runControls,{npc,standOff});
        if(standOff!==null&&!patchCount)throw Error('试验变量未生效');
        mkdirSync(dir+'/model-views',{recursive:true});
        for(const [key,data] of Object.entries(images))
          writeFileSync(dir+'/model-views/'+pair+'-'+key+'.jpg',Buffer.from(data,'base64'));
        report.pairs[pair]={standOff,rows,errors};
        console.log(pair,'box',rows.filter(r=>r.pass).length,'/',rows.length,errors);
      } else {
      const data=await page.evaluate(runProbes,{npc,player});
      if (Object.keys(data.images).length) {
        mkdirSync(dir+'/model-views',{recursive:true});
        for (const [key,dataUrl] of Object.entries(data.images))
          writeFileSync(dir+'/model-views/'+pair+'-'+key+'.jpg',Buffer.from(dataUrl,'base64'));
      }
      delete data.images;
      report.pairs[pair]={...data,variant:sample?.meta,errors};
      if(sample){
        const lowDetail=['digits','physical'].includes(sample.meta.variant);
        const bad=data.gestures.filter(g=>lowDetail && g.action==='thumbs_up'?g.reason!=='partial':!g.correct);
        console.log(pair,sample.meta,data.calibration.right.palmSource,'识别异常',bad.map(g=>g.action),'追踪异常',data.tracking.filter(q=>!q.pass).length);
        if(bad.length || [...data.interactions,...data.safety,...data.tracking].some(r=>!r.pass))process.exitCode=1;
      }
      console.log(pair,data.interactions.length,'interactions, failed:',data.interactions.filter(r=>!r.pass).map(r=>r.test+'@'+r.phase).join(','),errors);
      }
      if(errors.length)process.exitCode=1;
    }catch(e){report.pairs[pair]={error:e.message,errors};console.error(pair,e.message);process.exitCode=1;}
    finally{await page.close();}
    writeFileSync(dir+(reduced?'/model-reduced.json':control?'/model-controls.json':'/model-matrix.json'),JSON.stringify(report,null,2)+'\n');
  }
  await Promise.all(Array.from({length:jobs},async()=>{
    while(remaining.length)await runPair(remaining.shift());
  }));
}finally{await b?.close();await server.close();}
