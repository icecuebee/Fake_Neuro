// Joint mode serves the regular NPC source. No source transforms or temporary NPC copy.
import { createServer } from 'vite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const voices = resolve(process.env.NPC_PLAYER_ROOT || '../..', 'tools/favorite-voice.mjs');
const favorite = existsSync(voices) ? (await import(pathToFileURL(voices))).favorite : null;
const voiceBridge = {
  name:'joint-voice',
  configureServer(server){
    server.middlewares.use("/__favorite_voice",favorite ?? ((_,res)=>res.writeHead(503).end()));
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
    server.middlewares.use("/__native_ready",(_req,res)=>res.end("native-v1"));
    server.middlewares.use("/__joint_ready",(_req,res)=>res.end("joint-v1"));
  }
};

const server = await createServer({
  mode:'npc-joint', plugins:[voiceBridge],
  server:{host:'127.0.0.1', port:5178, strictPort:true, open:false},
});
await server.listen();
server.printUrls();
