import {createServer} from 'vite';
import {chromium} from 'playwright';
import {writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {localModels} from './model-files.mjs';
import {previous} from './posture-baseline.mjs';

const dir=process.env.MATRIX_DIR || 'reports';
mkdirSync(dir,{recursive:true});
const grip=process.argv.includes('--grip');
const prefix=join(dir,grip?'posture-grip':'posture-floor');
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
      tiles=await page.evaluate(async ({old,tiles,grip})=>{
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
        const pos=k=>raw(k).getWorldPosition(vrm.scene.position.clone());
        const set=(k,value)=>{document.getElementById('pair-'+k).value=value;};
        set('prop',grip?'ball':'cup');set('side','right');set('scale','1');set('height',grip?'waist':'floor');
        if(!x.start('move'))throw Error('无法启动');
        camera.aspect=480/490;
        camera.position.set(-0.86,1.26,3.43);camera.lookAt(-0.05,0.70,0.36);
        camera.updateProjectionMatrix();
        const ink=old?'#ffd08a':'#71e3cd';
        const title={pickup:'接近',close:'抓握',lift:'提起',carry:'横移',place:'放下',open:'松手',clear:'撤手',done:'归位'};
        for(let step=1;step<=(grip?134:267);step++){
          n.interactions.apply({dt},null);
          const st=x.state;
          if(st.phase==='abort')throw Error(st.reason);
          const slow=step>=33 && step<=140;
          if(!slow && step%2!==0)continue;
          if(grip){
            camera.position.copy(st.position);
            camera.position.x-=0.22;camera.position.y+=0.31;camera.position.z+=0.31;
            camera.lookAt(st.position);
          }
          renderer.render(scene,camera);
          if(!old)ctx.drawImage(imgs[frames.length],0,0);
          ctx.save();if(!old)ctx.translate(480,0);
          ctx.fillStyle='#10151b';ctx.fillRect(0,0,480,660);
          ctx.drawImage(renderer.domElement,0,52);
          label(old?'优化前':'优化后',22,35,23,ink);
          label(title[st.phase],136,34,19);
          label((step*dt).toFixed(2)+' s',270,34,17);
          label(slow?'0.5× 慢放':'1× 原速',370,34,16,'#b8c8da');
          const marker=(p,r)=>{
            const v=p.clone().project(camera);
            if(Math.abs(v.x)>1||Math.abs(v.y)>1||v.z>1||v.z<0)return;
            ctx.beginPath();ctx.arc(240*(1+v.x),52+245*(1-v.y),r,0,2*Math.PI);
            ctx.strokeStyle=ink;ctx.lineWidth=2;ctx.stroke();
          };
          const fmt=n=>n.toFixed(1);
          if(grip){
            const tips=['Index','Middle','Ring','Little'].map(k=>pos('right'+k+'Distal'));
            const gap=p=>p.distanceTo(st.position)-0.042;
            const nearest=tips.sort((a,b)=>gap(a)-gap(b))[0];
            if(gap(nearest)<0.10)marker(nearest,7);
            label('四指末节关节到球面的最小距离',21,577,18,ink);
            label(fmt(gap(nearest)*1000)+' mm',340,577,21);
            label('负值表示关节中心进入球内',21,617,17,'#b8c8da');
          }else{
            const tip=pos('leftMiddleDistal'),k=pos('rightLowerLeg'),l=pos('leftLowerLeg');
            marker(tip,7);
            label('空闲手中指末节关节离地',21,578,18,ink);
            label(fmt(tip.y*100)+' cm',333,578,21);
            label('两膝关节间距',21,618,18,'#b8c8da');
            label(fmt(k.distanceTo(l)*100)+' cm',333,618,21);
          }
          if(!old){ctx.fillStyle='#35404f';ctx.fillRect(0,8,2,644);}
          ctx.restore();frames.push(out.toDataURL('image/jpeg',.94).split(',')[1]);
        }
        if(x.state.phase!=='carry')throw Error(x.state.phase);
        return frames;
      },{old,tiles,grip});
    }finally{await page.close();await server.close();}
  }
}finally{await browser.close();}
const jpg=tiles.map(v=>Buffer.from(v,'base64'));
writeFileSync(prefix+'.jpg',jpg[62]);
const result=spawnSync(existsSync(encoder)?encoder:'ffmpeg',['-hide_banner','-loglevel','error','-y','-f','image2pipe','-framerate','24','-vcodec','mjpeg','-i','pipe:0','-an','-pix_fmt','yuv420p','-c:v','libvpx-vp9','-b:v','2100k','-deadline','realtime','-cpu-used','4',prefix+'.webm'],{input:Buffer.concat(jpg),windowsHide:true});
if(result.status!==0)throw result.error??Error(result.stderr.toString());
console.log(prefix,tiles.length,'frames');
