import {createServer} from 'vite';
import {chromium} from 'playwright';
import {writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {localModels} from './model-files.mjs';
import {previous} from './load-baseline.mjs';

const dir=process.env.MATRIX_DIR || 'reports';
mkdirSync(dir,{recursive:true});
const prefix=join(dir,'load-box');
const encoder=process.env.FFMPEG_PATH || join(process.env.LOCALAPPDATA??'', 'ms-playwright','ffmpeg-1013','ffmpeg-win64.exe');
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});

let tiles;
try {
  for(const old of [true,false]){
    const server=await createServer({configFile:false,plugins:old?[previous,localModels]:[localModels],
      server:{host:'127.0.0.1',port:5289,hmr:false,open:false},logLevel:'error'});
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
      const output=await page.evaluate(async ({old,tiles})=>{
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
        set('prop','box');set('side','right');set('scale','1');set('height','standard');
        if(!x.start('move'))throw Error('无法启动');
        const ink=old?'#ffd08a':'#71e3cd';
        const title={pickup:'伸手',close:'合指',lift:'提起',carry:'横移',place:'放下',open:'卸力松手',clear:'撤手',done:'归位'};
        camera.aspect=480/490;
        camera.updateProjectionMatrix();
        let prev=x.state.position,phase='',base,rest;
        const cuts=[];
        for(let step=1;step<=408;step++){
          n.interactions.apply({dt},null);
          const st=x.state,t=step*dt;
          if(st.phase==='abort')throw Error(st.reason);
          const hip=pos('hips');
          if(phase!==st.phase){
            phase=st.phase;cuts.push([phase,t.toFixed(2),frames.length]);
            if(phase==='close')base=hip.y;
          }
          const vy=(st.position.y-prev.y)/dt;
          prev=st.position;
          if(phase==='place' && st.position.y<=1.0355)rest??=hip.y;
          const slow=(step>=44&&step<=102)||(step>=226&&step<=324);
          if(!slow && step%2)continue;
          // 推近落台细节的时刻只取决于模拟时间。
          const u=Math.max(0,Math.min(1,(t-3.90)/0.92,(7.70-t)/0.8));
          const zoom=u*u*(3-2*u);
          camera.position.set(-2.34+1.07*zoom,1.16+0.05*zoom,2.19-0.81*zoom);
          camera.lookAt(0.025+0.095*zoom,0.77+0.21*zoom,0.385+0.045*zoom);
          renderer.render(scene,camera);
          if(!old)ctx.drawImage(imgs[frames.length],0,0);
          ctx.save();if(!old)ctx.translate(480,0);
          ctx.fillStyle='#10151b';ctx.fillRect(0,0,480,660);ctx.drawImage(renderer.domElement,0,52);
          label(old?'优化前':'优化后',22,35,23,ink);
          label(title[phase],133,34,19);
          label(t.toFixed(2)+' s',263,34,17);
          label(slow?'0.5× 慢放':'1× 原速',370,34,16,'#b8c8da');
          const point=p=>{const v=p.clone().project(camera);return [240*(1+v.x),52+245*(1-v.y)]};
          if(phase!=='done'){
            const [px,py]=point(hip);
            const ref=rest??base;
            if(ref!==undefined && (t<2.25||rest!==undefined)){
              const [,y]=point(hip.clone().setY(ref));
              ctx.setLineDash([5,4]);ctx.strokeStyle='#abc0d5';ctx.lineWidth=1.7;
              ctx.beginPath();ctx.moveTo(px-51,y);ctx.lineTo(px+51,y);ctx.stroke();ctx.setLineDash([]);
            }
            ctx.beginPath();ctx.arc(px,py,5,0,2*Math.PI);ctx.lineWidth=2;ctx.strokeStyle='#131b2c';ctx.stroke();ctx.fillStyle=ink;ctx.fill();
          }
          const fmt=x=>(Math.abs(x)<0.05?0:x).toFixed(1);
          label('髋部离地',21,575,18,ink);
          label(fmt(100*hip.y)+' cm',172,575,20);
          label('盒子竖直速度',21,617,18,'#bbccde');
          label(fmt(100*vy)+' cm/s',172,617,20);
          label(t<3.7?'相对起点高度':'相对落点高度',323,575,17,'#bbccde');
          label(fmt(100*(st.position.y-(t<3.7?0.85:1.035)))+' cm',323,617,21,ink);
          if(!old){ctx.fillStyle='#35404f';ctx.fillRect(0,8,2,644);}
          ctx.restore();frames.push(out.toDataURL('image/jpeg',.94).split(',')[1]);
        }
        if(x.state.phase!=='done')throw Error(x.state.phase);
        return {frames,cuts};
      },{old,tiles});
      tiles=output.frames;console.log(old,output.cuts);
    }finally{await page.close();await server.close();}
  }
}finally{await browser.close();}
const jpg=tiles.map(v=>Buffer.from(v,'base64'));
writeFileSync(prefix+'.jpg',jpg[51]);
const result=spawnSync(existsSync(encoder)?encoder:'ffmpeg',['-hide_banner','-loglevel','error','-y','-f','image2pipe','-framerate','24','-vcodec','mjpeg','-i','pipe:0','-an','-pix_fmt','yuv420p','-c:v','libvpx-vp9','-b:v','2100k','-deadline','realtime','-cpu-used','4',prefix+'.webm'],{input:Buffer.concat(jpg),windowsHide:true});
if(result.status!==0)throw result.error??Error(result.stderr.toString());
console.log(prefix,tiles.length,'frames');
