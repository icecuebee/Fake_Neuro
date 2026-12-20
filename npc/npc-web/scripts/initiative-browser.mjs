import {createServer} from 'vite';
import {chromium} from 'playwright';
import {localModels} from './model-files.mjs';
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';

const server=await createServer({configFile:false,plugins:[localModels],server:{host:'127.0.0.1',port:5398,hmr:false,open:false},logLevel:'error'});
let browser;
try{
 await server.listen();
 const base=server.resolvedUrls.local[0];
 browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const p=await browser.newPage({viewport:{width:640,height:680}});
 const errors=[];
 p.on('pageerror',e=>{if(errors.length<3)console.log(e.message);errors.push(e.message);});
 await p.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==new URL(base).origin || url.pathname.startsWith('/__npc_llm/'))return route.abort();
   return route.continue();
 });
 await p.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false,debug:true})));
 await p.goto(base+'?pair=AA');
 await p.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
 if(!await p.isVisible('#intent-face'))await p.keyboard.press('F2');
 await p.evaluate(()=>__npc.stage.renderer.setSize(160,160,false));
 const read=()=>p.evaluate(()=>({state:__npc.initiative,holder:__npc.intentScene.holder,
   memory:__npc.brain.memoryState.turns,decision:__npc.behavior?.exchange,
   history:__npc.brain.memoryStore.cupHistory.snapshot(),seen:__npc.perception.entities[0]?.visibility,
   log:__npc.recorder.entries.filter(r=>r.source==='initiative').length}));
 const rows=[];
 await p.click('#intent-face');await p.selectOption('#intent-object','player');
 await p.check('#cup-auto');
 await p.evaluate(()=>{const s=document.querySelector('#need-thirst');s.value=90;s.dispatchEvent(new Event('input'));});
 await p.check('#initiative-on');
 const wait=async(test,timeout=24000)=>{
   try{await p.waitForFunction(test,null,{timeout});}catch(e){console.log(JSON.stringify(await read()).slice(0,1850));throw e;}
 };
 await wait(()=>__npc.initiative.pending?.kind==='borrow');
 rows.push(await read());
 console.log('自主发问',rows[0].state.last);
 assert.equal(rows[0].memory.at(-1).initiative,true);
 assert.equal(rows[0].log,1);
 assert.equal(rows[0].holder,'player');
 await p.fill('#input','（伸手）好。');await p.press('#input','Enter');
 await wait(()=>__npc.behavior?.exchange!=null);
 const offered=await read();
 console.log('确认',offered.decision.chosen);
 assert.equal(offered.decision.chosen,'transfer',JSON.stringify(offered));
 await wait(()=>['completed','failed','cancelled'].includes(__npc.behavior?.exchange?.stage),130000);
 rows.push(await read());
 assert.equal(rows[1].holder,'npc');assert.equal(rows[1].history.completed,1);
 assert.equal(rows[1].decision.count,1);
 await p.click('#cup-restart');await p.click('#intent-face');
 await p.fill('#input','我有点渴。');await p.press('#input','Enter');
 await wait(()=>__npc.initiative.pending?.kind==='share',32000);
 rows.push(await read());
 await p.fill('#input','不用了，谢谢。');await p.press('#input','Enter');
 await wait(()=>__npc.initiative.blocked);
 await p.waitForTimeout(4500);
 rows.push(await read());
 assert.equal(rows.at(-1).log,2);
 assert.equal(rows.at(-1).holder,'npc');
 await wait(()=>!__npc.player.playing);
 await p.click('#cup-restart');
 await p.selectOption('#intent-object','player');
 await p.click('#intent-face');
 await p.fill('#input','我现在腾不出手。');await p.press('#input','Enter');
 await wait(()=>__npc.initiative.pending?.kind==='help',32000);
 rows.push(await read());
 await p.evaluate(()=>document.activeElement?.blur());
 await p.keyboard.press('6');
 await wait(()=>__npc.initiative.blocked,10000);
 rows.push(await read());
 assert.equal(rows.at(-1).log,3);
 assert.equal(rows.at(-1).holder,'player');
 assert.equal(rows.at(-1).memory.length,rows.at(-2).memory.length);
 assert.deepEqual(errors,[]);
 mkdirSync('reports/ai-01-7',{recursive:true});
 writeFileSync('reports/ai-01-7/browser.json',JSON.stringify(rows,null,2)+'\n');
 console.log('主动借杯、一次真实换手、提议给杯及拒绝通过');
}finally{await browser?.close();await server.close();}
