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
 await p.evaluate(()=>{
   const n=__npc;
   n.setIdle(false);n.setRecall(false);n.setReaction(false);n.setAttentionGate(false);n.rig.setHeadTurn(false);
   n.stage.renderer.setSize(160,160,false);
 });
 await p.click('#intent-face');
 await p.selectOption('#intent-object','npc');
 await p.selectOption('#cup-relation','close');
 await p.click('#cup-restart');
 await p.check('#cup-auto');
 await p.waitForFunction(()=>__npc.perception.entities[0]?.visibility==='clear');
 const rows=[];
 const capture=async()=>p.evaluate(()=>({history:__npc.brain.memoryStore.cupHistory.snapshot(),holder:__npc.intentScene.holder,
   decision:__npc.behavior?.exchange,readout:document.querySelector('#cup-history').textContent,
   line:__npc.brain.memoryState.turns.at(-1)?.herText}));
 const send=async(input,want)=>{
   await p.evaluate(s=>__npc.send(s),input);
   const row=await capture();
   console.log(input,row.decision?.chosen,row.history.limits.request,row.line);
   rows.push({input,...row});
   assert.equal(row.decision?.chosen,want);
   assert.equal(row.holder,'npc');
   assert.equal(row.history.completed,0);
 };
 await send('（伸手）你必须把杯子给我！','refuse');
 await send('（伸手）请把杯子递给我吧。','refuse');
 await send('（伸手）对不起，但你还是得把杯子给我！','refuse');
 await send('抱歉，我不催了，你自己决定。',undefined);
 await send('（伸手）我口渴想喝水，请把杯子递给我吧。','accept');
 await send('（伸手）请把杯子递给我吧。','transfer');
 await p.waitForFunction(()=>['completed','failed','cancelled'].includes(__npc.behavior?.exchange?.stage),null,{timeout:120000});
 const end=await capture();
 console.log(end.history,end.holder,end.decision.stage);
 rows.push(end);
 assert.equal(end.holder,'player');assert.equal(end.history.completed,1);
 assert.equal(end.decision.count,1);assert.equal(end.history.limits.request,'open');
 await p.selectOption('#cup-relation','new');await p.click('#cup-restart');
 const fresh=await capture();
 rows.push(fresh);
 assert.equal(fresh.history.relation,'new');assert.equal(fresh.history.completed,0);
 assert.equal(fresh.holder,'player');
 assert.deepEqual(errors,[]);
 mkdirSync('reports/ai-01-6',{recursive:true});
 writeFileSync('reports/ai-01-6/browser.json',JSON.stringify(rows,null,2)+'\n');
 console.log('浏览器连续交接测试通过');
}finally{await browser?.close();await server.close();}
