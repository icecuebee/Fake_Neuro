// 实际页面输入和按钮，离线模式。使用默认视线与反应，关闭语音。
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {localModels} from './model-files.mjs';
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';
const server=await createServer({configFile:false,plugins:[localModels],server:{host:'127.0.0.1',port:5395,hmr:false,open:false},logLevel:'error'});
let browser;
try{
 await server.listen();
 const base=server.resolvedUrls.local[0];
 browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const p=await browser.newPage({viewport:{width:640,height:680}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==new URL(base).origin || url.pathname.startsWith('/__npc_llm/'))return route.abort();
   return route.continue();
 });
 await p.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false,debug:true})));
 await p.goto(base+'?pair=AA');
 await p.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
 if(!await p.isVisible('#intent-face'))await p.keyboard.press('F2');
 await p.click('#intent-face');
 await p.selectOption('#intent-object','player');
 await p.waitForFunction(()=>__npc.environment.objects.length>0);
 const snapshot=()=>p.evaluate(()=>({holder:__npc.intentScene.holder,position:__npc.body.pos.z,
   choice:__npc.behavior?.exchange,info:document.getElementById('cup-status').textContent}));
 const rows=[];
 const send=async()=>{
   await p.fill('#input','（伸手）给你。');
   await p.press('#input','Enter');
   await p.waitForFunction(()=>__npc.behavior?.exchange?.stage==='waiting',null,{timeout:26000});
   rows.push(await snapshot());
 };
 await send();
 assert.equal(rows[0].position,1.6);
 await p.click('#cup-stop');
 rows.push(await snapshot());
 assert.equal(rows.at(-1).choice.stage,'cancelled');
 assert.equal(rows.at(-1).holder,'player');
 await send();
 await p.click('#cup-join');
 await p.waitForFunction(()=>__npc.behavior?.exchange?.stage==='approach',null,{timeout:20000});
 rows.push(await snapshot());
 await p.selectOption('#intent-object','none');
 rows.push(await snapshot());
 assert.equal(rows.at(-1).choice.stage,'cancelled');
 assert.equal(rows.at(-1).holder,'none');
 assert.deepEqual(errors,[]);
 mkdirSync('reports/ai-01-5',{recursive:true});
 writeFileSync('reports/ai-01-5/buttons.json',JSON.stringify(rows,null,2)+'\n');
 console.log('通过',rows.map(r=>r.choice.stage));
}finally{await browser?.close();await server.close();}
