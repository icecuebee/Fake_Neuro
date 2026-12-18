import {sampleModels} from '../scripts/sample-models.mjs';
process.env.MATRIX_DIR='reports/ai-01-5';
await sampleModels('rotate',async ({id})=>{
 const n=window.__npc;
 n.setIdle(false);n.setReaction(false);n.setRecall(false);n.setAttentionGate(false);n.rig.setHeadTurn(false);
 n.intentScene.set('player');n.body.teleport(0,1.6,Math.PI);
 await new Promise(r=>setTimeout(r,600));
 const before=n.environment;
 let poses=[];const t=setInterval(()=>poses.push(n.intentScene.pose),50);
 await n.send('（伸手）给你。');clearInterval(t);
 return [{id,d:n.intentScene.distance,before,poses,world:n.behavior.context.scene.world,g:n.lastGestureContext?.reason,seen:n.perception.entities[0]?.visibility}];
},{},async p=>p.on('pageerror',e=>console.error(e.message)));
