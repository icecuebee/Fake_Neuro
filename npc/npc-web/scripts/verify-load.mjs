import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { createEffort, relativeMass, npcSupport } from '../src/play/effort.js';

function checkResponse(){
  const prop=scale=>relativeMass({type:'box',scale});
  assert(prop(0.8)<prop(1) && prop(1)<prop(1.2));
  const contacts=[{side:'left',offset:{x:0.145}},{side:'right',offset:{x:-0.145}}];
  const p=new Vector3(),sample=createEffort(1);
  const tick=()=>sample(p,1/60,1,contacts);
  const steady=tick();
  assert(steady.left===0.5 && steady.right===0.5);
  p.y+=0.001;
  assert(tick().total>1);
  for(let i=0;i<60;i++)tick();
  p.x+=0.001;
  const start=tick();
  assert(start.right>start.left);
  const stop=tick();
  assert(stop.left>stop.right);
  for(let i=0;i<60;i++)sample(p,1/60,0,contacts);
  assert(contacts.every(c=>c.pressure<0.001));
  for(const phase of ['secure','release']) for(const elapsed of [0,0.10,0.20,0.30]){
    const give=npcSupport({phase,elapsed,giver:'npc',taker:'player'});
    const take=npcSupport({phase,elapsed,giver:'player',taker:'npc'});
    assert(Math.abs(give+take-1)<1e-8);
    assert(phase==='secure'?give>=0.5:take>=0.5);
  }
}

// 从实际蒙皮骨和物体中心采样。长度单位毫米，落台前 8 毫米处记录下降速度。
export function verifyLoad(rows){
  checkResponse();
  assert.equal(rows.length,30);
  const within=(x,a,b)=>Number.isFinite(x)&&x>=a&&x<=b;
  for(const id of 'GRAHE')for(const hz of [30,60]){
    const set=rows.filter(r=>r.id===id&&r.hz===hz);
    assert.equal(set.length,3);
    const {cup,ball,box}=Object.fromEntries(set.map(r=>[r.prop,r]));
    assert(cup&&ball&&box);
    for(const r of set){
      const why=JSON.stringify(r);
      assert(r.side===(hz===30?'right':'left')&&r.phase==='done',why);
      assert.deepEqual(r.owners,['npc','stand']);
      for(const k of ['drift','under','gap','landing','finalLoad'])assert(within(r[k],0,0.1),why);
      assert(within(r.sink,3,48)&&within(r.pause,85,260),why);
      assert(within(r.landingSpeed,25,90)&&r.peakSpeed>=r.landingSpeed,why);
      if(r.prop==='cup')assert(within(r.fingerDelay,70,190),why);
      assert(within(r.peakLoad,0.2,1.5),why);
    }
    assert(box.sink>cup.sink*1.6&&cup.sink>ball.sink*1.5,JSON.stringify(set));
    assert(box.shoulder>cup.shoulder&&cup.shoulder>ball.shoulder,JSON.stringify(set));
    assert(box.peakLoad>1 && box.peakLoad>cup.peakLoad && cup.peakLoad>ball.peakLoad);
    assert(within(box.low,0.25,0.5)&&within(box.imbalance,0.04,0.35)&&within(box.shareError,0,1e-8));
    // 高于肩的落点必须保留伸臂余量。对其余落点检查真实卸力幅度。
    const shoulder=box.shoulderHeight;
    assert(within(shoulder,600,2100));
    if(shoulder>1035)assert(box.rise>20 && box.rise>cup.rise && cup.rise>ball.rise,JSON.stringify(set));
    else assert(within(box.rise,-2,8));
  }
  console.log('五款模型 30 组承重、分担、落台减速及卸力检查通过');
}
