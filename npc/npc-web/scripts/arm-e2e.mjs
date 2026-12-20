// Replace only Holistic's output in this test browser. Exercise both real VRM rigs,
// the production pose publisher, and the NPC receiver. No physical device involved.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { graphicsArgs } from './graphics-args.mjs';

const host='http://127.0.0.1:4180', npc='http://127.0.0.1:5178';
const browser=await chromium.launch({args:[...graphicsArgs,
  '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
try {
  for (const mode of ['default','realsense']) {
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message);if(errors.length===1)console.error(e.stack?.slice(0,500));});
    const jpeg=Buffer.from(await page.evaluate(()=>{
      const c=document.createElement('canvas');
      c.width=640;c.height=480;
      return c.toDataURL('image/jpeg').split(',')[1];
    }),'base64');
    let depth=0;
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if (![host,npc].includes(url.origin)) return route.abort();
      if (url.origin===host && /^\/assets\/index-.*\.js$/.test(url.pathname)) {
        const response=await route.fetch();
        const body=(await response.text()).replace(/new [\w$]+\.Holistic\(/,'new window.SyntheticPose(');
        assert.ok(body.includes('new window.SyntheticPose('),'check the Holistic constructor in the preview build');
        return route.fulfill({response, body});
      }
      if (url.pathname==='/api/rs/rgbd') {
        assert.equal(mode,'realsense');
        const mm=Buffer.alloc(320*240*2);
        for(let i=0;i<320*240;i++) mm.writeInt16LE(Math.abs(i%320-160)<32?1200:1200-depth,2*i);
        await new Promise(r=>setTimeout(r,70));
        return route.fulfill({body:Buffer.concat([mm,jpeg]),contentType:'application/octet-stream',
          headers:{'X-Capture-Ms':String(Date.now())}});
      }
      return route.continue();
    });
    await page.addInitScript(()=>{
      // A continuously drawn synthetic stream stays alive through long sweeps.
      navigator.mediaDevices.getUserMedia=async opts=>{
        if(opts.audio || !opts.video) throw Error('video only');
        const c=document.createElement('canvas');
        c.width=640; c.height=480;
        const ctx=c.getContext('2d'), stream=c.captureStream(15);
        const timer=setInterval(()=>{
          if(!stream.active){clearInterval(timer);return;}
          ctx.fillStyle='#1e293b'; ctx.fillRect(0,0,c.width,c.height);
          ctx.fillStyle='white'; ctx.fillRect(performance.now()%610,150,20,20);
        },60);
        return stream;
      };
      window.extension=0;
      window.received=0;
      addEventListener('message',e=>{if(e.data?.type==='vrm-pose')window.received++;});
      window.SyntheticPose=class {
        setOptions() {}
        close() {}
        onResults(cb) {this.cb=cb;}
        async send({image}) {
          const pt=(x,y,z=0)=>({x,y,z,visibility:1});
          const p=Array.from({length:33},(_,i)=>pt(i%2?.05:-.05,-.64));
          for(const i of [0,1]){
            const sign=i?-1:1;
            p[11+i]=pt(.17*sign,-.48);
            p[13+i]=pt(.23*sign,-.26,-window.extension*.65);
            p[15+i]=pt(.28*sign,-.14,-window.extension*1.6);
            p[19+i]=pt(.29*sign,-.12,-window.extension*1.8);
            p[23+i]=pt(.13*sign,0);
            p[25+i]=pt(.13*sign,.4);
            p[27+i]=pt(.13*sign,.8);
          }
          const screen=p.map(v=>pt(.5+v.x,.7+v.y));
          if(window.sweep!=null){
            for(const i of [0,1]){
              const sign=i?-1:1;
              for(const [id,t] of [[11,0],[13,.52],[15,1],[19,1.14]]){
                const width=window.span ?? .2;
                const z=window.span ? .45 : .12;
                p[id+i]=pt(sign*(.18+.5*t),-.48,-z*t);
                screen[id+i]=pt(.5+sign*width*(.5+1.45*t*window.sweep),.32,-z*t);
                if(window.span && id===15 && (screen[id+i].x<0 || screen[id+i].x>1)){
                  p[id+i].visibility=.1;
                  p[id+i].z=performance.now()%200<100?-.05:-.4;
                }
              }
            }
          }
          const palm=Array.from({length:21},(_,i)=>pt(.22+.002*i,.45+.001*i));
          this.cb({image,poseWorldLandmarks:p,poseLandmarks:screen,
            leftHandLandmarks:palm,rightHandLandmarks:palm.map(v=>pt(1-v.x,v.y))});
        }
      };
      addEventListener('mapped-player',e=>{window.playerRig=e.detail;});
      window.reach=()=>{
        const rig=window.__npc?.playerVrm ?? window.playerRig;
        if(!rig) return null;
        const f=window.__npc?.body.forward ?? {x:0,z:1};
        const point=name=>{
          const node=rig.humanoid.getNormalizedBoneNode(name);
          return node.getWorldPosition(node.position.clone());
        };
        return ['left','right'].map(side=>{
          const d=point(side+'Hand').sub(point(side+'UpperArm'));
          return +(d.x*f.x+d.z*f.z).toFixed(3);
        });
      };
    });
    await page.goto(host+'/?joint=1&safe=1&cam='+mode,{waitUntil:'domcontentloaded'});
    const frame=await (await page.waitForSelector('#npc-scene')).contentFrame();
    await frame.waitForFunction(()=>window.__npc?.playerVrm,null,{timeout:60000});
    if (mode==='default') await page.getByRole('button',{name:'开启普通摄像头'}).click();
    await page.getByText('实时骨骼 · 已连接',{exact:true}).waitFor({timeout:45000});
    const sample=async label=>{
      // Wait for real pose deliveries, including slow starts under GPU load.
      assert.deepEqual(errors,[]);
      const start=await frame.evaluate(()=>({n:window.received,t:performance.now()}));
      await frame.waitForFunction(({n,t})=>window.received>=n+15 && performance.now()-t>=1200,start);
      await frame.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const result=await Promise.all([page,frame].map(f=>f.evaluate(()=>window.reach())));
      console.log(mode,label,result);
      assert.deepEqual(errors,[]);
      assert.ok(result.every(pair=>pair?.every(Number.isFinite)));
      return result.flat();
    };
    const baseline=await sample('rest');
    assert.ok(baseline.every(v=>Math.abs(v)<.05),'neutral pose must settle');
    await page.evaluate(()=>{window.extension=.25;});
    const moved=await sample('same XY, new estimated Z');
    if(mode==='default') {
      assert.ok(moved.every((v,i)=>v-baseline[i]>.15),'both rigs must reach forward');
      await page.evaluate(()=>{window.extension=0;});
      const back=await sample('return');
      assert.ok(back.every((v,i)=>Math.abs(v-baseline[i])<.05));
    } else {
      assert.ok(moved.every((v,i)=>Math.abs(v-baseline[i])<.05),'ignore monocular Z');
      depth=450;
      const measured=await sample('450 mm depth difference');
      assert.ok(measured.every((v,i)=>v-baseline[i]>.15),'both rigs must use sensor depth');
    }
    if(mode==='default') {
      const sweep=async fraction=>{
        await page.evaluate(v=>{window.sweep=v;},fraction);
        return sample('straight arm, projected fraction '+fraction);
      };
      const side=await sweep(1), middle=await sweep(.65), front=await sweep(.1);
      assert.ok(front.every((z,i)=>z>middle[i]+.035 && middle[i]>side[i]+.1 && z>side[i]+.25));
      const meter=await page.locator('[data-arm-reach]').innerText();
      const cm=meter.match(/\d+/g)?.map(Number);
      assert.ok(cm?.length===2 && cm.every((v,i)=>Math.abs(v-100*front[i])<3),meter);
      const out=await sweep(1);
      assert.ok(out.every((z,i)=>Math.abs(z-side[i])<.04));
      // Move closer: shoulders fill 36% of the image. Wrist leaves the frame at ~.61.
      const read=()=>page.locator('[data-arm-reach]').innerText();
      await page.evaluate(()=>{window.span=.36;});
      const clipped=await sweep(1);
      assert.ok(clipped.every(z=>Math.abs(z)<.05));
      assert.match(await read(),/看肘/);
      const inside=await sweep(.60);
      assert.ok(inside.every(z=>z>.1 && z<.30));
      assert.doesNotMatch(await read(),/看肘|未跟踪/);
      const forward=await sweep(.1);
      assert.ok(forward.every(z=>z>.38));
      await page.evaluate(()=>{window.span=.48;});
      await sweep(1);
      assert.match(await read(),/未跟踪/);
    } else {
      assert.equal(await page.locator('[data-arm-reach]').count(),0);
    }
    await page.close();
  }
} finally {await browser.close();}
