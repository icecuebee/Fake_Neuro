import { sampleModels } from './sample-models.mjs';
import { verifyPort } from './verify-pre-ai.mjs';

const rows=await sampleModels('port',async ({id})=>{
  const n=window.__npc,{rig,motion:m,interactions,body,playerAvatar:p}=n;
  n.setReaction(false);n.setIdle(false);n.setRecall(false);
  const results=[],dt=1/30,entry={seen:true,visibleBones:['rightHand','leftHand']};
  const step=gate=>{
    p.frame({now:performance.now()/1000,dt,pos:body.pos,yaw:body.yaw,gestureBones:{}});
    interactions.apply({dt},gate);
  };
  const check=(v,msg)=>{if(!v)throw Error(id+' '+msg);};
  const control=document.getElementById('pair-prop');
  control.value='ball';
  const invalid=[null,{}, {action:'move',scale:999},{action:'give',mind:'bogus'},
    {action:'reach',forwardCm:NaN},{action:'reach'},{action:'move',bones:{}},{action:'move',height:'sky'},
    {action:'toString'},{action:'followBall',seconds:-1},{action:'move',intensity:0.5}];
  for(const c of invalid)check(m.submit(c).reason==='invalid'&&!m.active,'validation');
  const cases=[
    ['reach',{forwardCm:rig.arms.right.length*76,style:'up',mind:'excited'}],
    ['reach',{forwardCm:160},'limited'],
    ['move',{prop:'box',height:'standard',mind:'tired'}],
    ['give',{prop:'cup',side:'left',mind:'hesitant'}],
    ['receive',{prop:'ball'}],['shake',{}],['highFive',{}],
    ['give',{prop:'box'},'declined'],['receive',{},'occluded'],
    ['followHand',{seconds:1},'target_lost'],['followBall',{seconds:3}],
    ['transferBall',{}],['move',{},'cancelled'],['reach',{forwardCm:30},'interrupted'],
    ['shake',{},'response_timeout'],
  ];
  for(const [action,args,expected='ok'] of cases){
    rig.reset();p.reset();body.teleport(-0.75,1.15,Math.PI);step(null);
    const start=m.submit({action,...args});
    check(start.ok,action+' '+JSON.stringify(start));
    check(m.cancel(start.id+1).reason==='stale','stale');
    check(m.submit({action:'move'}).reason==='busy','lock');
    for(let i=0;i<30*22&&m.active;i++){
      if(expected==='cancelled'&&i===12)m.cancel(start.id);
      if(expected==='interrupted'&&i===10)interactions.stop();
      if(m.state.status==='waiting'&&expected!=='response_timeout')m.respond(start.id,expected!=='declined');
      step(['target_lost','occluded'].includes(expected)?null:entry);
    }
    const final=m.state;
    const events=m.events.filter(e=>e.id===start.id);
    results.push({id,action,expected,phase:final.phase,reason:final.reason,status:final.status,
      holder:final.holder,ended:!m.active,events:events.map(e=>e.phase),owners:[...new Set(events.map(e=>e.holder).filter(Boolean))]});
    check(control.value==='ball','changed form');
    if(m.active)m.cancel(start.id);
    for(let i=0;i<12;i++)step(null);
  }
  return results;
});
verifyPort(rows);
