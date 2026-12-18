import { verifyBalance } from './verify-balance.mjs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { models, localModels } from './model-files.mjs';

// 以实际蒙皮骨的脚踝、脚掌朝向和骨盆检验支撑，不借用求解器内部的锚点。
const server = await createServer({configFile:false, plugins:[localModels],
  server:{host:'127.0.0.1',port:5264,hmr:false,open:false},logLevel:'error'});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(base).origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html><body></body>'});
    return route.continue();
  });
  await page.goto(base);
  const rows = await page.evaluate(async ids => {
    const { loadVRM } = await import('/src/avatar/load.js');
    const { createRig } = await import('/src/play/rig.js');
    const result = [];
    for (const id of ids) {
      const vrm = await loadVRM('/__sample/'+id+'.vrm');
      const scene = new vrm.scene.constructor();
      scene.add(vrm.scene);
      const rig = createRig(vrm,{scene,headTurn:false,reach:true});
      const stance = rig.stance;
      const v = (...args) => vrm.scene.position.clone().set(...args);
      const raw = name => vrm.humanoid.getRawBoneNode(name);
      const pos = name => raw(name).getWorldPosition(v(0,0,0));
      const foot = side => {
        const name = side+'Foot', p = pos(name);
        const q = raw(name).getWorldQuaternion(raw(name).quaternion.clone());
        return {p,q};
      };
      // 分组近似质量权重，静息坐标随根节点变换。只衡量侧向转移，不把它作为压力传感器读数。
      const center = () => {
        const c=pos('hips').multiplyScalar(0.29).addScaledVector(pos('neck'),0.21).addScaledVector(pos('head'),0.08);
        for(const side of ['left','right']) {
          c.addScaledVector(pos(side+'UpperLeg'),0.055).addScaledVector(pos(side+'LowerLeg'),0.075)
            .addScaledVector(pos(side+'Foot'),0.03).addScaledVector(pos(side+'UpperArm'),0.012)
            .addScaledVector(pos(side+'LowerArm'),0.023).addScaledVector(pos(side+'Hand'),0.015);
        }
        return c;
      };
      const feet = () => [foot('left'),foot('right')];
      const length = pos('leftUpperLeg').distanceTo(pos('leftLowerLeg'))+pos('leftLowerLeg').distanceTo(pos('leftFoot'));
      for (const hz of [30,60]) for (const mode of ['turn','carry','squat','reach','blocked']) {
        const dt=1/hz;
        stance.reset(); rig.reset(); rig.apply({dt});
        const rest=feet(), hips=pos('hips'), height=rig.arms.right.shoulder.y;
        const restCenter=vrm.scene.worldToLocal(center());
        const shoulder=()=>pos('leftUpperArm').lerp(pos('rightUpperArm'),0.5);
        const restShoulder=shoulder();
        const trunk=()=>pos('neck').sub(pos('hips')).normalize();
        const initial=trunk();
        let torso=0, drift=0, balance=0;
        const localHip=vrm.scene.worldToLocal(hips.clone());
        let planted=rest.slice(), yaw=0, slip=0, floor=0, lift=0, shift=0, lower=0, travel=0, rotation=0;
        let steps=0, count=0, bias=0, end;
        if (mode==='reach') rig.reach.start('right',rig.reach.preset('right',rig.arms.right.length*82,5,-5));
        for (let i=1;i<=5*hz;i++) {
          const t=i*dt;
          if (mode==='squat') stance.bend(t<=2 ? length*0.36 : 0,dt);
          else if (mode!=='reach') {
            const p=mode==='turn' ? v(0.22,height-0.14,0.12) :
              v(0.28*Math.cos(Math.min(1,t/3)*Math.PI),height-0.28,0.75);
            stance.update(t<=3?p:null,dt,'both',mode==='blocked' ? ()=>true : undefined,null,mode==='carry' ? 1 : 0);
          }
          rig.apply({dt});
          const f=feet();
          const dy=f.map((a,j)=>a.p.y-rest[j].p.y);
          const hip=pos('hips'), delta=hip.clone().sub(vrm.scene.localToWorld(localHip.clone()));
          if (mode==='squat') {
            torso=Math.max(torso,initial.angleTo(trunk()));
            drift=Math.max(drift,shoulder().sub(restShoulder).setY(0).length());
          }
          lower=Math.max(lower,-delta.y);
          shift=Math.max(shift,delta.setY(0).length());
          floor=Math.max(floor,Math.abs(Math.min(...dy)));
          lift=Math.max(lift,...dy);
          travel=Math.max(travel,stance.state.travel);
          rotation=Math.max(rotation,Math.abs(stance.state.yaw));
          for(let j=0;j<2;j++){
            if(dy[j]>0.0001) {
              if(planted[j]) steps++;
              planted[j]=null;
            } else {
              planted[j] ??= f[j];
              slip=Math.max(slip,f[j].p.distanceTo(planted[j].p));
              yaw=Math.max(yaw,f[j].q.angleTo(planted[j].q));
            }
            if(dy[1-j]>0.015 && mode==='carry'){
              const lateral=rig.frame.right;
              const sign=Math.sign(f[j].p.clone().sub(f[1-j].p).dot(lateral));
              bias+=sign*delta.dot(lateral);
              balance+=sign*center().sub(vrm.scene.localToWorld(restCenter.clone())).dot(lateral);
              count++;
            }
          }
          end=Math.max(hip.distanceTo(hips),...f.map((a,j)=>a.p.distanceTo(rest[j].p)));
        }
        const mm=m=>+(m*1000).toFixed(3), deg=a=>+(a*180/Math.PI).toFixed(3);
        result.push({id,hz,mode,steps,turnDeg:deg(rotation),travel:mm(travel),floor:mm(floor),slip:mm(slip),
          plantedDeg:deg(yaw),lift:mm(lift),shift:mm(shift),supportBias:mm(bias/(count||1)),lower:mm(lower),end:mm(end),
          centerBias:mm(balance/(count||1)),torsoDeg:deg(torso),shoulderDrift:mm(drift),
          reached:mode==='reach' ? rig.reach.state?.outcome==='reached' : undefined});
      }
    }
    return result;
  },Object.keys(models));
  const dir=process.env.MATRIX_DIR || 'reports';
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/model-balance.json',JSON.stringify(rows,null,2)+'\n');
  verifyBalance(rows);
} finally {
  await browser?.close();
  await server.close();
}
