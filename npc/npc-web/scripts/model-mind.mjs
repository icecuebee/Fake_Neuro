import { verifyMotor } from './verify-mind.mjs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

const server=await createServer({configFile:false,plugins:[localModels],
  server:{host:'127.0.0.1',port:5271,hmr:false,open:false},logLevel:'error'});
let browser;
try {
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const rows=[];
  for(const id of Object.keys(models)) {
    const page=await browser.newPage({viewport:{width:480,height:480}});
    await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.origin!==new URL(base).origin)return route.abort();
      if(u.pathname.startsWith('/api/'))return route.fulfill({json:{configured:false}});
      return route.continue();
    });
    await page.goto(base+'?pair='+id+id);
    await page.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
    const data=await page.evaluate(async id=>{
      const {compileNpcPlan}=await import('/src/compile/motion.js');
      const {createGate}=await import('/src/perceive/gate.js');
      const n=window.__npc,{rig,exchange,interactions,vrm,body,tracking,playerAvatar:p}=n;
      n.setReaction(false);n.setIdle(false);n.setRecall(false);
      const {stance,reach}=rig;
      const v=(x=0,y=0,z=0)=>vrm.scene.position.clone().set(x,y,z);
      const pos=k=>vrm.humanoid.getRawBoneNode(k).getWorldPosition(v());
      const mm=x=>+(1000*x).toFixed(4);
      const results=[];
      for(const hz of [30,60]) {
        const dt=1/hz;
        function reset() {
          rig.reset();body.teleport(-0.75,1.15,Math.PI);rig.apply({dt});
        }
        const ui = key => document.getElementById('motor-'+key);
        function select(state,level) {
          ui('mind').value=state;
          ui('mind').dispatchEvent(new Event('change'));
          ui('intensity').value=String(level);
          ui('intensity').dispatchEvent(new Event('input'));
          if(ui('mind').value!==state || ui('value').value!==level+'%')throw Error('心态控件异常');
        }
        for(const state of ['calm','nervous','excited','hesitant','tired']) {
          reset();
          select(state,100);
          const hand=()=>pos('rightHand'), rest=hand(), feet=['leftFoot','rightFoot'].map(pos);
          const target=reach.preset('right',rig.arms.right.length*82,-2,-5);
          const direction=target.clone().sub(rest).normalize();
          reach.start('right',target);
          let shift=0,backtrack=0,max=0,hold=0,foot=0,arrival=0,finish=0,tail=0;
          for(let i=0;i<5*hz && reach.active;i++) {
            if(i===3)select('calm',0); // 进行中调节不能改变本次任务
            rig.apply({dt});
            const s=reach.state, wrist=hand();
            const along=wrist.clone().sub(rest).dot(direction);
            if(s.phase==='move') {
              max=Math.max(max,along);
              backtrack=Math.max(backtrack,max-along);
            }
            if(s.phase==='hold') {
              arrival ||= (i+1)*dt;
              hold=Math.max(hold,s.error);
            }
            if(s.phase==='return')tail=Math.max(tail,-along);
            shift=Math.max(shift,stance.state.shift);
            foot=Math.max(foot,pos('leftFoot').distanceTo(feet[0]),pos('rightFoot').distanceTo(feet[1]));
            finish=(i+1)*dt;
          }
          const outcome=reach.state.outcome, end=hand().distanceTo(rest);
          reset();
          // 搬杯使用完整的台词编译及播放路径，验证自动继承，不再手选。
          select('',0);
          const plan={utterance:{text:'让我来吧。',mind:{state,intensity:1}},timeline:[]};
          n.player.play(compileNpcPlan(plan));
          for(let frame=0;frame<6*hz && n.player.playing;frame++)n.player.sample(dt);
          if(n.player.playing)throw Error('对白未完成');
          const set=(key,value)=>{document.getElementById('pair-'+key).value=value;};
          set('prop','cup');set('side','right');set('scale','1');
          const finger=vrm.humanoid.getRawBoneNode('rightIndexProximal');
          const open=finger?.quaternion.clone();
          if(!exchange.start('move'))throw Error('搬运无法启动');
          let peak=0,grip=0,duration=0,phase='',gap=0;
          let object=exchange.state.position;
          for(let i=0;i<hz*15;i++){
            interactions.apply({dt},null);
            const s=exchange.state;
            if(phase==='carry') {
              peak=Math.max(peak,s.position.distanceTo(object)*hz);
              duration+=dt;
              if(open)grip=Math.max(grip,open.angleTo(finger.quaternion)*180/Math.PI);
            }
            if(s.holder==='npc')gap=Math.max(gap,s.gap);
            phase=s.phase;
            object=s.position;
            if(['done','abort'].includes(phase))break;
          }
          const landing=exchange.state.target.distanceTo(object);
          results.push({id,hz,state,arrival:mm(arrival),finish:mm(finish),backtrack:mm(backtrack),foot:mm(foot),
            shift:mm(shift),hold:mm(hold),tail:mm(tail),outcome,end:mm(end),phase,peak:mm(peak),carry:mm(duration),
            grip:+grip.toFixed(3),gap:mm(gap),landing:mm(landing)});
          exchange.stop(true);
          const row=results.at(-1);
          // 用另一只手追踪小球，并检查抓住后小球没有离开实际掌面。
          reset();
          select(state,100);
          document.getElementById('track-side').value='left';
          tracking.start('transfer');
          let held=0,offset=0;
          for(let i=0;i<hz*12;i++){
            interactions.apply({dt},null);
            if(tracking.state.held){
              held++;
              offset=Math.max(offset,tracking.ball.position.distanceTo(rig.readPalm('left',{span:true,radius:0.042}).point));
            }
            if(tracking.state.phase==='done')break;
          }
          Object.assign(row,{transfer:tracking.state.phase,held,offset:mm(offset),
            ballLanding:mm(tracking.ball.position.distanceTo(v(-0.21,1.025,0.65)))});
          tracking.stop(true);

          // 双手托盒交给玩家，按实际玩家骨骼可见性推进，持有权只能转移一次。
          reset();
          p.reset();
          const gate=createGate({occluder:(a,b)=>n.occluder.query(a,b)});
          const render=now=>p.frame({now,dt,pos:body.pos,yaw:body.yaw,gestureBones:{},gestureEpoch:null});
          render(0);
          set('prop','box');
          if(!exchange.start('take'))throw Error('双人递盒无法启动');
          let entry;
          for(let i=1;i<hz*14;i++){
            render(i*dt);
            if(i%2===1){
              const eye=v(),forward=v();
              rig.getHeadGaze(eye,forward);
              entry=gate.update({eye,forward},[body.entity()],i*dt).entities[0];
            }
            interactions.apply({dt},entry);
            if(['done','abort'].includes(exchange.state.phase))break;
          }
          const endState=exchange.state;
          Object.assign(row,{box:endState.phase,owners:endState.changes,reason:endState.reason,spread:mm(endState.peak)});
          exchange.stop(true);
        }
      }
      return results;
    },id);
    rows.push(...data);
    console.log(id,data.filter(r=>r.hz===60).map(r=>[r.state,r.arrival,r.backtrack,r.peak,r.grip,r.phase,r.transfer,r.box,r.reason]));
    await page.close();
  }
  const dir=process.env.MATRIX_DIR||'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-mind.json',JSON.stringify(rows,null,2)+'\n');
  verifyMotor(rows);
}finally{await browser?.close();await server.close();}
