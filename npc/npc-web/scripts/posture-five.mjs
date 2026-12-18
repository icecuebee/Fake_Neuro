import {createServer} from 'vite';
import {chromium} from 'playwright';
import {writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {localModels} from './model-files.mjs';
import {previous} from './posture-baseline.mjs';

const dir=process.env.MATRIX_DIR || 'reports';
mkdirSync(dir,{recursive:true});
const ids=['G','R','A','H','E'];
const prefix=join(dir,'posture-five');
const encoder=process.env.FFMPEG_PATH || join(process.env.LOCALAPPDATA??'', 'ms-playwright','ffmpeg-1013','ffmpeg-win64.exe');
const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});

const cells=[],tiles=[];
try {
  for(const old of [true,false]) for(const id of ids){
    const server=await createServer({configFile:false,plugins:old?[previous,localModels]:[localModels],
      server:{host:'127.0.0.1',port:5288,hmr:false,open:false},logLevel:'error'});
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
      await page.goto(base+'?pair='+id+id);
      await page.waitForFunction(()=>window.__npc?.perception,null,{timeout:90000});
      const cell=await page.evaluate(()=>{
        const n=window.__npc,{stage,rig,body,playerAvatar,exchange:x,vrm}=n;
        n.setIdle(false);n.setReaction(false);n.setRecall(false);
        body.teleport(-0.75,1.15,Math.PI);playerAvatar.setVisible(false);rig.reset();
        const {renderer,camera,scene}=stage;
        renderer.shadowMap.enabled=false;renderer.setPixelRatio(1);renderer.setSize(288,320,false);
        scene.children.filter(n=>n.isDirectionalLight).forEach(n=>n.intensity*=0.65);
        const raw=k=>vrm.humanoid.getRawBoneNode(k);
        const dt=1/30;
        for(let i=0;i<20;i++)rig.apply({dt});
        const pos=k=>raw(k).getWorldPosition(vrm.scene.position.clone());
        const height=pos('head').y+0.12;
        const set=(k,value)=>{document.getElementById('pair-'+k).value=value;};
        set('prop','cup');set('side','right');set('scale','1');set('height','floor');
        if(!x.start('move'))throw Error('无法启动');
        const frames=[];
        camera.aspect=288/320;
        camera.updateProjectionMatrix();
        const range=0.64*height/Math.tan(camera.fov*Math.PI/360);
        for(let step=1;step<=150;step++){
          n.interactions.apply({dt},null);
          const st=x.state;
          if(st.phase==='abort')throw Error(st.reason);
          // 机位按初始身高缩放，推近只依赖时钟，前后保持一致。
          const zoom=0.5-0.5*Math.cos(Math.PI*Math.min(1,step/40,Math.max(0,(130-step)/55)));
          const d=range*(1-0.25*zoom);
          const h=height*(0.44-0.155*zoom);
          camera.position.set(-.06-.29*d,h+.20*d,.37+.94*d);
          camera.lookAt(-0.06,h,0.37);
          renderer.render(scene,camera);
          frames.push({jpg:renderer.domElement.toDataURL('image/jpeg',.94),y:pos('leftMiddleDistal').y});
        }
        return frames;
      });
      cells.push(cell);
      console.log(old?'before':'after',id,(Math.min(...cell.map(c=>c.y))*100).toFixed(1));
    }finally{await page.close();await server.close();}
  }
  const page=await browser.newPage();
  for(let i=0;i<cells[0].length;i++){
    tiles.push(await page.evaluate(async ({i,row,ids})=>{
      const canvas=document.createElement('canvas');canvas.width=1440;canvas.height=826;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#10151b';ctx.fillRect(0,0,1440,826);
      const label=(text,x,y,size,color='#edf3fd')=>{
        ctx.font='bold '+size+'px Microsoft YaHei,sans-serif';ctx.textAlign='center';ctx.fillStyle=color;ctx.fillText(text,x,y);
      };
      label('地面取杯   /   空闲手中指末节离地高度',267,38,24);
      label('上排  优化前',679,38,22,'#ffd08a');
      label('下排  优化后',857,38,22,'#71e3cd');
      label('模拟时间  '+((i+1)/30).toFixed(2)+' s     × 0.8',1240,38,20,'#b8c8da');
      const names=['AvatarSample G','AvatarSample R','默认角色','HAST-SEC','ElegantLady'];
      names.forEach((name,j)=>label(ids[j]+'   '+name,j*288+144,83,19));
      await Promise.all(row.map(async ({jpg,y},j)=>{
        const img=new Image();img.src=jpg;await img.decode();
        const x=288*(j%5),top=j<5?98:462;
        ctx.drawImage(img,x,top);
        label((y*100).toFixed(1)+' cm',x+144,top+349,21,j<5?'#ffd08a':'#71e3cd');
      }));
      for(let j=1;j<5;j++){ctx.fillStyle='#35404f';ctx.fillRect(288*j,59,2,755);}
      return canvas.toDataURL('image/jpeg',.94).split(',')[1];
    },{i,row:cells.map(c=>c[i]),ids}));
  }
}finally{await browser.close();}
const jpg=tiles.map(v=>Buffer.from(v,'base64'));
writeFileSync(prefix+'.jpg',jpg[48]);
const result=spawnSync(existsSync(encoder)?encoder:'ffmpeg',['-hide_banner','-loglevel','error','-y','-f','image2pipe','-framerate','24','-vcodec','mjpeg','-i','pipe:0','-an','-pix_fmt','yuv420p','-c:v','libvpx-vp9','-b:v','4100k','-deadline','realtime','-cpu-used','4',prefix+'.webm'],{input:Buffer.concat(jpg),windowsHide:true});
if(result.status!==0)throw result.error??Error(result.stderr.toString());
console.log(prefix,tiles.length,'frames');
