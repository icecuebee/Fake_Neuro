import { sampleModels } from './sample-models.mjs';
import { writeFileSync,existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifyExpression } from './verify-pre-ai.mjs';

const video=process.argv.includes('--video');
const order=['hesitant','excited','guarded','calm','tired','nervous'];
const rows=await sampleModels('expression',async ({id,video,order})=>{
  const n=window.__npc,{rig,vrm,body,stage,playerAvatar}=n;
  const {motorProfile}=await import('/src/play/motor.js');
  n.setReaction(false);n.setIdle(false);n.setRecall(false);
  const pos=k=>vrm.humanoid.getRawBoneNode(k).getWorldPosition(vrm.scene.position.clone());
  const frames=[],results=[],dt=1/30,render=video&&id==='A';
  const {renderer,camera,scene}=stage;
  const w=352,h=342;
  if(render){
    playerAvatar.setVisible(false);renderer.setPixelRatio(1);renderer.setSize(w,h,false);
    renderer.shadowMap.enabled=false;
    scene.children.filter(n=>n.isDirectionalLight).forEach(n=>n.intensity*=0.61);
    camera.aspect=w/h;camera.position.set(1.12,1.21,2.23);camera.lookAt(0,1.04,0.10);camera.updateProjectionMatrix();
  }
  for(const [i,state] of order.entries()){
    rig.reset();body.teleport(-0.75,1.15,Math.PI);rig.apply({dt});
    const initial=pos('leftHand'),q=vrm.humanoid.getRawBoneNode('neck');
    const rest=q?.quaternion.clone(),height=pos('leftUpperArm').y;
    const drive={...motorProfile({state,intensity:1}),reach:1,recover:1,delay:0,dwell:1};
    const target=rig.reach.preset('right',rig.arms.right.length*79,-2,-5);
    if(!rig.reach.start('right',target,'natural',drive))throw Error('reach');
    let hold,peak=0,previous=initial;
    for(let j=0;j<90;j++){
      rig.apply({dt});
      const p=pos('leftHand'),s=rig.reach.state;
      peak=Math.max(peak,p.distanceTo(previous));previous=p;
      if(s.phase==='hold'&&!hold){
        hold={at:j,gap:s.error,up:p.y-initial.y,out:p.clone().sub(initial).dot(rig.frame.right)*-1,
          lift:pos('leftUpperArm').y-height,neck:rest?rest.angleTo(q.quaternion):null};
      }
      if(render){
        if(!frames[j]){
          const c=document.createElement('canvas');c.width=3*w;c.height=h*2;frames[j]=c;
        }
        renderer.render(scene,camera);
        const g=frames[j].getContext('2d'),x=i%3*w,y=Math.floor(i/3)*h;
        g.drawImage(renderer.domElement,x,y);g.fillStyle='#324152';g.fillRect(x,y,1,h);g.fillRect(x,y,w,1);
        g.font='bold 23px Arial';g.fillStyle='#8ee2db';g.fillText('ABCDEF'[i],x+16,y+33);
      }
    }
    results.push({id,state,...hold,peak,end:pos('leftHand').distanceTo(initial),outcome:rig.reach.state.outcome});
  }
  if(render)await window.saveGrid(frames.map(c=>c.toDataURL('image/jpeg',.94).split(',')[1]));
  return results;
},{video,order},async page=>{
  if(!video)return;
  await page.exposeFunction('saveGrid',images=>{
    const dir=process.env.MATRIX_DIR||'reports',frames=images.map(s=>Buffer.from(s,'base64'));
    const bin=process.env.FFMPEG_PATH||join(process.env.LOCALAPPDATA??'','ms-playwright','ffmpeg-1013','ffmpeg-win64.exe');
    writeFileSync(join(dir,'expression.jpg'),frames[38]);
    const r=spawnSync(existsSync(bin)?bin:'ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate','18','-vcodec','mjpeg','-i','pipe:0','-an','-pix_fmt','yuv420p','-c:v','libvpx-vp9','-b:v','2500k','-deadline','realtime',join(dir,'expression.webm')],{input:Buffer.concat(frames),windowsHide:true});
    if(r.status!==0)throw r.error??Error(r.stderr.toString());
  });
});
verifyExpression(rows);
