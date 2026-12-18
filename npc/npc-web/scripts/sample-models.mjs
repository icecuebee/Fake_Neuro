import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

export async function sampleModels(name,probe,params={},setup) {
  const server=await createServer({configFile:false,plugins:[localModels],
    server:{host:'127.0.0.1',port:5297,hmr:false,open:false},logLevel:'error'});
  let browser;
  try {
    await server.listen();
    mkdirSync(process.env.MATRIX_DIR||"reports",{recursive:true});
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
      await setup?.(page);
      await page.goto(base+'?pair='+id+id,{timeout:120000});
      await page.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
      const data=await page.evaluate(probe,{id,...params});
      assert(data.length>0 && data.every(r=>r.id===id));
      rows.push(...data);
      console.log(id,data.length);
      await page.close();
    }
    const dir=process.env.MATRIX_DIR||'reports';
    mkdirSync(dir,{recursive:true});
    writeFileSync(dir+'/model-'+name+'.json',JSON.stringify(rows,null,2)+'\n');
    return rows;
  }finally{await browser?.close();await server.close();}
}
