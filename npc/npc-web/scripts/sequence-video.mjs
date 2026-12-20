import {createServer} from 'vite';
import {chromium} from 'playwright';
import {readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {localModels} from './model-files.mjs';
import {previous} from './sequence-baseline.mjs';

const dir=process.env.MATRIX_DIR || 'reports';
mkdirSync(dir,{recursive:true});
const solo=process.argv.includes('--reach');
const prefix=join(dir,solo?'sequence-reach':'sequence-cup');
const encoder=process.env.FFMPEG_PATH || join(process.env.LOCALAPPDATA??'', 'ms-playwright','ffmpeg-1013','ffmpeg-win64.exe');
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});

let tiles;
try {
  for(const old of [true,false]){
    const server=await createServer({configFile:false,plugins:old?[previous,localModels]:[localModels],
      server:{host:'127.0.0.1',port:5278,hmr:false,open:false},logLevel:'error'});
    await server.listen();
    const page=await browser.newPage({viewport:{width:1080,height:800}});
    try {
      const base=server.resolvedUrls.local[0];
      await page.route('**/*',r=>{
        const u=new URL(r.request().url());
        if(u.origin!==new URL(base).origin)return r.abort();
        if(u.pathname.startsWith('/api/'))return r.fulfill({json:{configured:false}});
        return r.continue();
      });
      await page.addInitScript(()=>localStorage.setItem('npc-web.settings.v1',JSON.stringify({mode:'mock',tts:false})));
      await page.goto(base+'?pair=AA');
      await page.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
      tiles=await page.evaluate(async ({old,tiles,solo})=>{
        const imgs=old?null:await Promise.all(tiles.map(async data=>{
          const img=new Image();img.src='data:image/jpeg;base64,'+data;await img.decode();return img;
        }));
        const n=window.__npc,{stage,rig,body,playerAvatar,exchange:x,vrm}=n;
        n.setIdle(false);n.setReaction(false);n.setRecall(false);
        body.teleport(-0.75,1.15,Math.PI);playerAvatar.setVisible(false);rig.reset();
        const {renderer,camera,scene}=stage;
        renderer.shadowMap.enabled=false;renderer.setPixelRatio(1);renderer.setSize(480,490,false);
        scene.children.filter(n=>n.isDirectionalLight).forEach(n=>n.intensity*=0.65);
        const raw=k=>vrm.humanoid.getRawBoneNode(k);
        const dt=1/48;
        for(let i=0;i<20;i++)rig.apply({dt});
        const out=document.createElement('canvas');out.width=old?480:960;out.height=660;
        const ctx=out.getContext('2d',{willReadFrequently:true}),frames=[];
        const label=(text,x,y,size,color='#edf3fd')=>{ctx.font='bold '+size+'px Microsoft YaHei,sans-serif';ctx.fillStyle=color;ctx.fillText(text,x,y)};
        const target=rig.reach.preset('right',36,9,-6);
        if(solo)rig.reach.start('right',target);
        else if(!x.start('move'))throw Error('无法启动');
        camera.aspect=480/490;
        if(solo){camera.position.set(-1.70,1.63,1.38);camera.lookAt(-0.13,1.08,0.26);}
        else {camera.position.set(-1.48,1.32,3.13);camera.lookAt(-0.06,0.81,0.37);}
        camera.updateProjectionMatrix();
        const ink=old?'#ffd08a':'#71e3cd';
        const title={move:'伸手',hold:'停留',return:'收手',pickup:'接近',close:'抓握',lift:'提起',carry:'横移',place:'放下',open:'松手',clear:'撤手',done:'归位'};
        const joints=['neck','rightShoulder','rightUpperArm','rightLowerArm','rightHand','rightIndexProximal'];
        const prev=joints.map(k=>raw(k).quaternion.clone());
        const names=['头颈','肩部','上臂','前臂','手腕','手指'];
        const speed=joints.map(()=>0);
        const trail=[];
        let phase;
        for(let step=1;step<=(solo?144:408);step++){
          n.interactions.apply({dt},null);
          const st=solo?rig.reach.state:x.state;
          if(st.phase==='abort')throw Error(st.reason);
          joints.forEach((k,i)=>{
            const q=raw(k).quaternion, d=prev[i].angleTo(q)/dt;
            speed[i]=0.63*speed[i]+0.37*d;prev[i].copy(q);
          });
          const slow=solo || step<=60 || step>285;
          if(!slow && step%2!==0)continue;
          renderer.render(scene,camera);
          const point=p=>{const v=p.project(camera);return [240*(1+v.x),52+245*(1-v.y)];};
          if(!old)ctx.drawImage(imgs[frames.length],0,0);
          ctx.save();if(!old)ctx.translate(480,0);
          ctx.fillStyle='#10151b';ctx.fillRect(0,0,480,660);
          ctx.drawImage(renderer.domElement,0,52);
          label(old?'优化前':'优化后',22,35,23,ink);
          label(title[st.phase],136,34,19);
          label((step*dt).toFixed(2)+' s',270,34,17);
          label(slow?'0.5× 慢放':'1× 原速',370,34,16,'#b8c8da');
          const wrist=raw('rightHand').getWorldPosition(vrm.scene.position.clone());
          const carrying=st.phase==='carry';
          if(carrying!==(phase==='carry'))trail.length=0;
          phase=st.phase;
          trail.push(point(carrying?st.position:wrist));
          if(trail.length>(carrying?45:28))trail.shift();
          for(let i=1;i<trail.length;i++){
            ctx.beginPath();ctx.moveTo(...trail[i-1]);ctx.lineTo(...trail[i]);
            ctx.globalAlpha=0.18+0.68*i/trail.length;ctx.strokeStyle=ink;ctx.lineWidth=2.7;ctx.stroke();
          }
          ctx.globalAlpha=1;
          ctx.beginPath();ctx.arc(...trail.at(-1),4,0,2*Math.PI);ctx.fillStyle=ink;ctx.fill();
          label(carrying?'杯心轨迹':'手腕轨迹',20,574,16,ink);
          label('各关节转动快慢',310,574,16,'#b8c8da');
          for(let i=0;i<6;i++){
            const x=21+75*i;
            label(names[i],x,613,16);
            ctx.fillStyle='#35404f';ctx.fillRect(x,628,60,6);
            ctx.fillStyle=ink;ctx.fillRect(x,628,60*Math.min(1,speed[i]/3.6),6);
          }
          if(!old){ctx.fillStyle='#35404f';ctx.fillRect(0,8,2,644);}
          ctx.restore();frames.push(out.toDataURL('image/jpeg',.94).split(',')[1]);
        }
        if(phase!=='done')throw Error(phase);
        return frames;
      },{old,tiles,solo});
    }finally{await page.close();await server.close();}
  }
}finally{await browser.close();}
const jpg=tiles.map(v=>Buffer.from(v,'base64'));
writeFileSync(prefix+'.jpg',jpg[solo?15:20]);
const result=spawnSync(existsSync(encoder)?encoder:'ffmpeg',['-hide_banner','-loglevel','error','-y','-f','image2pipe','-framerate','24','-vcodec','mjpeg','-i','pipe:0','-an','-pix_fmt','yuv420p','-c:v','libvpx-vp9','-b:v','2100k','-deadline','realtime','-cpu-used','4',prefix+'.webm'],{input:Buffer.concat(jpg),windowsHide:true});
if(result.status!==0)throw result.error??Error(result.stderr.toString());
console.log(prefix,tiles.length,'frames');
