import {sampleModels} from './sample-models.mjs';
import assert from 'node:assert/strict';
process.env.MATRIX_DIR??='reports/ai-01-5';
const rows=await sampleModels('cup',async ({id,only})=>{
 const n=window.__npc;
 if(only&&id!==only)return [{id}];
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 n.setIdle(false);n.setReaction(false);n.setRecall(false);n.setAttentionGate(false);n.rig.setHeadTurn(false);
 n.stage.renderer.setSize(160,160,false);
 const out=[];
 const el=k=>document.getElementById(k);
 for(const holder of ['player','npc']){
   el('intent-face').click();
   n.intentScene.set(holder);
   el('cup-auto').checked=true;
   for(let t=0;t<100;t++){
     await pause(75);
     if(t>3&&n.perception.entities[0]?.visibility==='clear' && n.environment.objects.length)break;
   }
   const poses=[];
   const timer=setInterval(()=>poses.push(n.intentScene.pose),80);
   await n.send(holder==='player'?'（伸手）给你。':'（伸手）给我吧。');
   clearInterval(timer);
   const x=()=>n.behavior?.exchange;
   for(let i=0;i<650 && ['queued','approach','running','waiting'].includes(x()?.stage);i++)await pause(100);
   const rot=poses.map(p=>p.rotation);
   const angle=Math.max(...rot.map(q=>2*Math.acos(Math.min(1,Math.abs(q.reduce((a,v,i)=>a+v*rot[0][i],0))))))*180/Math.PI;
   const b=n.behavior;
   const row={id,holder,x:x(),after:n.intentScene.holder,angle,maxTilt:Math.max(...poses.map(p=>p.tilt)),z:n.body.pos.z,
    g:n.lastGestureContext?.reason,world:b.context.scene.world,reading:b.understanding,detail:el('cup-status').textContent};
   out.push(row);
   if(x()?.stage!=='completed')el('cup-stop').click();
   await pause(400);
 }
 return out;
},{only:process.env.ONE_MODEL},async p=>{
 p.on('pageerror',e=>console.error(e.message));
 p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,160));});
});
for(const r of rows.filter(r=>r.holder))console.log(r.id,r.holder,r.x?.stage,r.detail,r.angle.toFixed(1),r.z,r.x?.history);
for(const r of rows.filter(r=>r.holder)){
 assert.equal(r.x?.stage,'completed',JSON.stringify(r));
 assert.equal(r.x.count,1);
 assert.deepEqual(r.x.changes,[r.after]);
 assert.notEqual(r.after,r.holder);
 if(r.holder==='player')assert.ok(r.angle>2 && r.maxTilt<=17.2);
}
