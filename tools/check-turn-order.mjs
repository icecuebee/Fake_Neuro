import {playerClosing,runSequence} from './turn-order.mjs';
import {wireEmbrace} from './npc-embrace.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const file='/src/play/proximity.js';
const code=wireEmbrace(readFileSync((process.argv[2]||'npc/npc-web')+file,'utf8'),file);
const {createProximity}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const prox=createProximity();
const player={pos:{x:0,z:1},vel:{x:0,z:0},movingByKey:false};
const root={position:{x:0,z:0}};
const sample=(now,armed=true)=>prox.update({now,seen:true,armed,distance:player.pos.z-root.position.z,allowClose:playerClosing(player,root)});
assert.equal(sample(0),null);
root.position.z=.6; assert.equal(sample(1,false),null);
root.position.z=.18; assert.equal(sample(2),null);
player.movingByKey=true;player.vel.x=1;assert.equal(sample(3),null);
player.vel.z=-.4;assert.equal(sample(4).kind,'too_close');
for(const [order,expected] of Object.entries({before:'say,end,act,done',during:'say,act,end,done',after:'act,done,say,end',split:'say,end,act,done,then,end'})){
 const log=[];
 const controller={async execute(){log.push('act');await new Promise(r=>setTimeout(r,4));log.push('done');return true}};
 const say=async(s,start)=>{log.push(s);start?.();log.push('end')};
 const run=(text,decision='act')=>runSequence({execution:{decision,order,after:'then'},text,current:()=>true,source:'llm',valid:true,say,controller});
 assert.equal((await run('say')).acted,true);
 assert.equal(log.join(','),expected);
 for(const [line,decision] of [['你认真的？你先说个理由我再考虑考虑','act'],['让我想想','ask'],['不行','decline']]){
  log.length=0;
  assert.equal((await run(line,decision)).acted,false);
  assert.deepEqual(log,[line,'end']);
 }
}
console.log('player-only proximity, four schedules, ask and refusal OK');
