import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

const server=await createServer({configFile:false,plugins:[localModels],server:{host:'127.0.0.1',port:5260,hmr:false,open:false},logLevel:'error'});
let browser;
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch();
  const page=await browser.newPage();
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==new URL(base).origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
    return route.continue();
  });
  await page.goto(base);
  const results=await page.evaluate(async ids=>{
    const {loadVRM}=await import('/src/avatar/load.js');
    const {createRig}=await import('/src/play/rig.js');
    const {createPlayerMotion}=await import('/src/play/playerMotion.js');
    const {createPipeline}=await import('/src/perceive/pipeline.js');
    const {createGate}=await import('/src/perceive/gate.js');
    const {PERCEPTION}=await import('/src/perceive/config.js');
    const {createGestureInput,PLAYER_ACTIONS}=await import('/src/play/gestureInput.js');
    const actors={}, tracks={}, results={};
    const dt=1/30;
    for(const id of ids){
      const vrm=await loadVRM('/__sample/'+id+'.vrm');
      const scene=new vrm.scene.constructor();
      scene.add(vrm.scene);
      actors[id]=createRig(vrm,{scene});
      // 另一具独立模型生成实际关节观测，随后为每个观察者重新计算视野。
      const {playerAvatar:avatar,body,observation:{templates,read}}=createPlayerMotion({
        vrm:await loadVRM('/__sample/'+id+'.vrm'),scene,npc:actors[id],
      });
      const head=vrm.scene.position.clone();
      body.teleport(0,1.45,Math.PI);
      const stream=createGestureInput({seed:735});
      const clips={};
      for(const {token} of PLAYER_ACTIONS){
        const info=stream.play(token,0);
        avatar.reset();
        clips[token]=[];
        for(let i=0;i<=Math.floor(info.dur*30);i++){
          const g=stream.sample(i*dt);
          avatar.frame({now:i*dt,dt,pos:body.pos,yaw:body.yaw,gestureBones:g?.bones,gestureEpoch:1});
          const entity=body.entity();
          clips[token].push({bones:read(),entity,head:avatar.rig.getHeadWorld(head).clone()});
        }
      }
      tracks[id]={templates,clips};
      body.dispose();avatar.dispose();
    }
    for(const [npc,rig] of Object.entries(actors))for(const [player,{templates,clips}] of Object.entries(tracks)){
      rig.reset();
      const gate=createGate(PERCEPTION),pipe=createPipeline({templates});
      let clock=0;
      const head=clips.wave[0].head;
      const diff=head.y-rig.getHeadWorld(head.clone()).y;
      for(let i=0;i<40;i++)rig.apply({dt,gazeTarget:head});
      const h=rig.headTurn.state;
      const pitch=h.neckPitch+h.headPitch;
      const actions={};
      for(const [token,frames] of Object.entries(clips)){
        pipe.reset();
        let obs;
        for(const f of frames){
          clock+=dt;
          rig.apply({dt,gazeTarget:f.head});
          const gateFrame=gate.update(rig.getHeadGaze(),[f.entity],clock);
          pipe.push(f.bones,clock,undefined,gateFrame.entities[0]);
          obs=pipe.observe({gateFrame,now:clock});
        }
        actions[token]=obs.sem;
      }
      results[npc+player]={differenceCm:+(diff*100).toFixed(2),pitchDeg:+pitch.toFixed(1),actions,
        pass:(Math.abs(diff)<0.4 || pitch*diff>0) && Object.entries(actions).every(([k,v])=>k===v)};
    }
    return results;
  },Object.keys(models));
  const dir=process.env.MATRIX_DIR || 'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-sight.json',JSON.stringify(results,null,2)+'\n');
  const bad=Object.entries(results).filter(([,v])=>!v.pass);
  console.log('视线与动作识别',Object.keys(results).length,'组，异常',bad);
  if(bad.length)process.exitCode=1;
}finally{await browser?.close();await server.close();}
