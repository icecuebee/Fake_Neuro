// 实际页面输入和按钮，离线模式。使用默认视线与反应，关闭语音。
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {localModels} from './model-files.mjs';
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';
const server=await createServer({configFile:false,plugins:[localModels],server:{host:'127.0.0.1',port:5397,hmr:false,open:false},logLevel:'error'});
let browser;
try{
 await server.listen();
 const base=server.resolvedUrls.local[0];
 browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const p=await browser.newPage({viewport:{width:960,height:760}});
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
 await p.keyboard.press('F2');
 await p.evaluate(()=>__npc.stage.renderer.setSize(240,240,false));
 const waitFor=f=>p.waitForFunction(f,null,{timeout:68000});
 const send=async text=>{await p.fill('#input',text);await p.press('#input','Enter');};
 const rows=[];
 const log=async phase=>{
   const row=await p.evaluate(phase=>({phase,holder:__npc.intentScene.holder,id:__npc.intentScene.id,
     xyz:__npc.intentScene.pose.position,held:!!__npc.playerGesture.held,seen:__npc.lastGestureContext?.sequence,
     continuing:__npc.lastGestureContext?.continuing,choice:__npc.behavior?.exchange?.chosen,
     stage:__npc.behavior?.exchange?.stage,label:document.getElementById('held-status').textContent}),phase);
   console.log(row);rows.push(row);return row;
 };
 await send('（伸手）给你。');
 await waitFor(()=>__npc.behavior?.exchange?.stage==='waiting');
 const a=await log('waiting');
 await p.waitForTimeout(3200);
 const b=await log('stillWaiting');
 assert.ok(b.held && Math.abs(a.xyz[1]-b.xyz[1])<0.02);
 await p.click('#held-cancel');
 await waitFor(()=>!__npc.playerGesture.held);
 await p.waitForTimeout(650);
 const c=await log('withdraw');
 assert.ok(c.holder==='player' && c.xyz[1]<b.xyz[1]-0.06);
 await p.click('#held-place');
 await waitFor(()=>!__npc.playerCup.active && __npc.intentScene.holder==='stand');
 await log('table');
 await p.click('#held-take');
 await waitFor(()=>!__npc.playerCup.active && __npc.intentScene.holder==='player');
 await log('take');
 await p.waitForTimeout(1350);
 await p.click('#held-hold');
 await waitFor(()=>!!__npc.playerGesture.held);
 await p.waitForTimeout(3500);
 await log('holdWithoutSpeech');
 await send('给你。');
 await p.waitForTimeout(2500);
 await log('reply');
 await waitFor(()=>['completed','failed','dialogue'].includes(__npc.behavior?.exchange?.stage));
 const d=await log('end');
 assert.ok(d.continuing && d.holder==='npc' && !d.held && d.stage==='completed');
 assert.ok(rows.every(r=>r.id===a.id));
 assert.deepEqual(errors,[]);
 mkdirSync('reports/ai-01-8',{recursive:true});
 writeFileSync('reports/ai-01-8/buttons.json',JSON.stringify(rows,null,2)+'\n');
}finally{await browser?.close();await server.close();}
