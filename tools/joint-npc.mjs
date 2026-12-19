import {wireRoom} from './room-motion.mjs';
import {wireEmbrace} from './npc-embrace.mjs';
import {wireBody} from './body-director.mjs';
import {wirePerformance} from './npc-performance.mjs';
import {favorite} from './favorite-voice.mjs';
// Vite overlay for the local NPC checkout. No edits to the NPC developer's sources.
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import {readFileSync} from "node:fs";
const {createServer}=await import(pathToFileURL(resolve("node_modules/vite/dist/node/index.js")));
const bridge=readFileSync(new URL("joint-receiver.js",import.meta.url),"utf8");
const patches=[
  ["play/playerAvatar.js","function frame(p) {","function frame(p) { restoreLive(vrm);"],
  ["play/rig.js","    vrm.update(dt);","    if(opts.playerControlled) applyLive(vrm,reach?.active);\n    vrm.update(dt);"],
  ["play/playerMotion.js","    const frame = playerGesture.advance",`    if(live()){
      const epoch=liveEpoch();
      playerAvatar.frame({...transform,now,dt:dt??0,gestureBones:{},gestureEpoch:epoch});
      if (takeSample()){
        playerAvatar.root.updateMatrixWorld(true);
        pipeline.push(playerAvatar.visible?observation.read():{},now,epoch,visible);
        onMeasured?.(visible,epoch,now);
      }
      lastEpoch=epoch;
      return {epoch,active:true};
    }
    const frame = playerGesture.advance`],
  ["link/panel.js","await play(line);","if (!live()) await play(line); else if (line.observation || line.text.trim()) { line.actions=[]; await play(line); }"]
];
const overlay={
  name:"joint-player",enforce:"pre",
  resolveId(id){if(id==="virtual:live-vrm")return "\0"+id},
  load(id){if(id==="\0virtual:live-vrm")return bridge},
  transform(code,id){
    if(id.endsWith("/src/main.js"))return wireRoom(wireEmbrace(wireBody(wirePerformance(code),id),id),id);
    if(/\/src\/(play\/(reachStance|body)|brain\/handIntent|interaction\/room|perceive\/environment)\.js$/.test(id))return wireRoom(code,id);
    if(id.endsWith("/src/interaction/npcApproach.js")||id.endsWith("/src/play/proximity.js"))return wireEmbrace(code,id);
    if(id.endsWith("/src/brain/index.js"))return wireBody(code,id);
    if(id.endsWith("/src/play/rig.js"))code=wireRoom(wireBody(code,id),id);
    for(const [path,from,to] of patches)if(id.endsWith("/src/"+path)){
      if(!code.includes(from))this.error("NPC source changed: "+path);
      return 'import {applyLive,restoreLive,live,liveEpoch,takeSample} from "virtual:live-vrm";\n'+code.replace(from,to);
    }
  },
  configureServer(server){
    server.middlewares.use("/__favorite_voice",favorite);
    server.middlewares.use("/__joint_voice",async(req,res)=>{
      if(req.method!=="POST" || req.headers.origin!=="http://127.0.0.1:5178" ||
        req.headers["content-type"]!=="application/json"){res.writeHead(403).end();return}
      try{
        const chunks=[];let size=0;
        for await(const piece of req){
          if((size+=piece.length)>8192){res.writeHead(413).end();return}
          chunks.push(piece);
        }
        const base="http://127.0.0.1:4180";
        const r=await fetch(base+"/local-tts",{method:"POST",body:Buffer.concat(chunks),
          headers:{"Content-Type":"application/json",Origin:base},redirect:"error",signal:AbortSignal.timeout(20500)});
        if(!r.ok){res.writeHead(r.status).end();return}
        const audio=Buffer.from(await r.arrayBuffer());
        res.writeHead(200,{"Content-Type":"audio/wav","Cache-Control":"no-store"}).end(audio);
      }catch{res.writeHead(503).end()}
    });
    server.middlewares.use("/__joint_ready",(_req,res)=>res.end("joint-v1"));
  }
};
const server=await createServer({mode:"npc-link",plugins:[overlay],server:{host:"127.0.0.1",port:5178,strictPort:true,open:false}});
await server.listen();
server.printUrls();
