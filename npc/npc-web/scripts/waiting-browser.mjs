import {createServer} from 'vite';
import {chromium} from 'playwright';
import {localModels} from './model-files.mjs';
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';

const server=await createServer({configFile:false,plugins:[localModels],server:{host:'127.0.0.1',port:5401,hmr:false,open:false},logLevel:'error'});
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
 await p.setViewportSize({width:900,height:760});
 await p.evaluate(()=>__npc.stage.renderer.setSize(152,152,false));
 const wait=async(f,timeout=30000)=>{
   try{await p.waitForFunction(f,null,{timeout});}
   catch(e){console.error(await p.evaluate(()=>({decision:__npc?.behavior,wait:__npc?.waiting,last:__npc?.lastWait,player:__npc?.player.playing})));throw e;}
 };
 async function fresh(){
   await p.reload();
   await wait(()=>window.__npc?.perception,90000);
   await p.evaluate(()=>{__npc.stage.renderer.setSize(152,152,false);__npc.intentScene.set('none');document.getElementById('intent-face').click();});
   await wait(()=>__npc.perception.entities[0]?.visibility==='clear');
 }
 const say=s=>p.evaluate(async text=>{await __npc.send(text);},s);
 const rows=[];
 async function read(label){
   const x=await p.evaluate(label=>({label,wait:__npc.waiting,reason:__npc.lastWait?.reason,
     decision:__npc.behavior?.waiting,pending:__npc.initiative.pending?.kind,holder:__npc.intentScene.holder,
     palm:__npc.rig.readPalm('right').point.toArray(),speech:__npc.brain.memoryState.turns.at(-1)?.herText,
     playing:!!__npc.player.playing}),label);
   rows.push(x);console.log(label,x.wait?.kind,x.wait?.reason,x.reason,x.palm[2],x.playing);
   return x;
 }
 await p.click('#intent-face');
 await wait(()=>__npc.perception.entities[0]?.visibility==='clear');
 const start=await read('rest');
 await say('请伸手');
 await wait(()=>__npc.waiting?.weight===1 && !__npc.motion.active);
 const hand=await read('hand');
 assert.ok(hand.palm[2]>start.palm[2]+0.13);
 await say('等我一下。');
 await wait(()=>__npc.player.playing);
 const during=await read('talk');
 assert.ok(during.wait?.paused && during.wait.id===hand.wait.id);
 assert.ok(during.palm[2]>start.palm[2]+0.10);
 await say('（摇头）');
 await wait(()=>!__npc.waiting);
 await p.waitForTimeout(1550);
 const back=await read('shake');
 assert.ok(back.palm[2]<hand.palm[2]-0.06);
 await wait(()=>__npc.perception.entities[0]?.visibility==='clear' && !__npc.player.playing);
 await say('请伸手');
 await wait(()=>__npc.waiting?.weight===1);
 await p.evaluate(()=>__npc.body.teleport(0,3.4,Math.PI));
 await wait(()=>!__npc.waiting);
 await read('left');
 await p.evaluate(()=>__npc.body.teleport(0,1.6,Math.PI));
 await wait(()=>__npc.perception.entities[0]?.visibility==='clear');
 await p.selectOption('#intent-object','npc');
 await p.check('#initiative-on');
 await say('我有点渴。');
 await wait(()=>__npc.waiting?.source==='initiative' && __npc.waiting?.weight===1,42000);
 const proposal=await read('proposal');
 assert.equal(proposal.pending,'share');
 await say('等一下，我有个问题。');
 const pending=await read('pause');
 assert.equal(pending.pending,'share');
 assert.equal(pending.wait?.id,proposal.wait.id);
 await say('你今天开心吗？');
 assert.equal((await read('chat')).pending,'share');
 await say('不用了，谢谢。');
 await wait(()=>!__npc.waiting && __npc.initiative.blocked);
 const refused=await read('refused');
 assert.equal(refused.holder,'npc');
 assert.equal(refused.pending,undefined);
 await p.uncheck('#initiative-on');
 // 上个场景刚明确拒绝。新的模型选择用独立会话，避免上一轮的戒备影响伸手意愿。
 await fresh();
 await say('请伸手');
 await wait(()=>__npc.waiting?.weight===1);
 await p.route('**/fixture/v1/chat/completions',r=>{
   const raw={turn_id:1,intent:'回应',self_check:{want_to_convey:['耐心']},
     utterance:{text:'好。',behavior:'none',waitAction:'withdraw'},timeline:[]};
   return r.fulfill({json:{choices:[{message:{content:JSON.stringify(raw)}}]}});
 });
 await p.evaluate(()=>{__npc.brain.setLLMConfig({endpoint:location.origin+'/fixture/v1',model:'fixture',stream:false});__npc.brain.setMode('llm');});
 await say('还有件事。');
 const choice=await read('model');
 assert.equal(choice.wait,null);
 assert.equal(choice.decision?.source,'llm');
 assert.equal(choice.decision?.action,'withdraw');
 assert.deepEqual(errors,[]);
 mkdirSync('reports/ai-01-9',{recursive:true});
 writeFileSync('reports/ai-01-9/browser.json',JSON.stringify(rows,null,2)+'\n');
}finally{await browser?.close();await server.close();}
