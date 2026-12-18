import assert from 'node:assert/strict';
import {sampleModels} from './sample-models.mjs';
process.env.MATRIX_DIR??='reports/ai-01-4';
const rows=await sampleModels('reach-intent',async({id})=>{
 const n=window.__npc;
 n.setIdle(false);n.setReaction(false);n.setRecall(false);n.setAttentionGate(false);n.rig.setHeadTurn(false);
 const move=async(z,yaw)=>{
   if(z>0)document.querySelector('#intent-face').click();
   else n.body.teleport(0,z,yaw);
   for(let t=0;t<80;t++){
     await new Promise(r=>setTimeout(r,70));
     if(n.perception.entities[0]?.visibility===(z<0?'out_of_fov':'clear') && t>2)return;
   }
   throw Error('门控未稳定 '+id);
 };
 await move(1.6,Math.PI);
 const out=[];
 for (const [holder,input] of [['none','（伸手）你好'],['player','（伸出右手）给你'],['npc','（伸手）给我吧'],['stand','（伸手）这个呢'],['none','（伸手）'],['player','（伸手）可以吗？'],['npc','（伸手）可以吗？'],['none','（向前指）你好'],['none','（伸手）等一下']]){
   if(input.includes('等一下')) await move(-1.6,0);
   const pick=document.querySelector('#intent-object');
   pick.value=holder;
   pick.dispatchEvent(new Event('change'));
   const before=n.brain.memoryState.turns.length;
   await n.send(input);
   const g=n.lastGestureContext;
   out.push({id,holder,input,sem:g?.sem,sequence:g?.sequence,reason:g?.reason,conf:g?.conf,env:n.environment,readout:document.querySelector('#intent-readout').textContent,
     newTurns:n.brain.memoryState.turns.length-before,
     interpretation:input==='（伸手）'?null:n.behavior?.understanding?.chosen,
     reply:input==='（伸手）'?null:n.brain.memoryState.turns.at(-1)?.herText});
 }
 return out;
},{},async p=>p.on('pageerror',e=>console.error(e.message)));
assert.equal(rows.length,45);
for(const r of rows) {
 if(r.input.includes('等一下')) {assert.equal(r.reason,'out_of_fov');assert.ok(!r.interpretation);continue;}
 if(r.input.includes('向前指')){assert.equal(r.sem,'point_forward');continue;}
 assert.equal(r.sequence?.at(-1),'reach_out',JSON.stringify(r));
 assert.ok(r.env.hand?.toward>0.32,JSON.stringify(r));
 if(r.input==='（伸手）'){
   assert.equal(r.newTurns,0);
   assert.match(r.readout,/意图不明/);
   continue;
 }
 if(r.input.includes('可以吗')){
   assert.equal(r.interpretation,'uncertain');
   assert.equal(r.reply,r.holder==='npc'?'你想要我手里的杯子吗？':'你是想把杯子递给我吗？');
   continue;
 }
 assert.equal(r.interpretation,({none:'handshake',player:'offer',npc:'request',stand:'uncertain'})[r.holder],JSON.stringify(r));
 if(r.holder!=='none')assert.equal(r.env.objects[0]?.holder,r.holder,JSON.stringify(r));
}
console.log(rows.length+' 项通过');
