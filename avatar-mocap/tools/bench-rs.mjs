// Local camera smoke test. No frame export or image logging.
import {spawn} from "node:child_process";
import {mkdtempSync,readFileSync} from "node:fs";
import {resolve} from "node:path";
import {preview} from "vite";
import {setTimeout as wait} from "node:timers/promises";
const children=[];
function run(file,args,env={}){
 const child=spawn(file,args,{windowsHide:true,env:{...process.env,...env},stdio:["ignore","ignore","inherit"]});
 children.push(child);
 return child;
}
let server;
try {
 process.env.BRIDGE_ORIGIN="http://127.0.0.1:18787";
 run("python",["../depth-tool/rs_service.py","8091","../.tmp"],{RS_NO_EXPORT:"1"});
 run("node",["bridge/server.mjs"],{BRIDGE_PORT:"18787",VMC_PORT:"39540"});
 const readings=[];
 server=await preview({preview:{host:"127.0.0.1",port:14173,strictPort:true,open:false},
 plugins:[{name:"benchmark",configurePreviewServer(app){
 app.middlewares.use((req,res,next)=>{
 if(req.url.startsWith("/reading?")){
 const val=decodeURIComponent(req.url.slice(9));
 readings.push(val); console.log(val);res.end();return;
 }
 if(req.url!=="/")return next();
 res.writeHead(200,{"Content-Type":"text/html;charset=utf-8"});
 res.end(readFileSync("dist/index.html","utf8")+`<script>
 let started=false,previous="";
 const timer=setInterval(()=>{
 const b=document.querySelector('button[title="打开摄像头"]');
 if(b&&!started){started=true;b.click();}
 const stat=[...document.querySelectorAll("div")].find(d=>!d.children.length&&d.textContent.includes("取图 "));
 if(stat&&stat.textContent!==previous){previous=stat.textContent;fetch("/reading?"+encodeURIComponent(previous));}
 },200);
 </script>`);
 });
 }}]});
 const url="http://127.0.0.1:14173/api/rs/";
 await wait(3000);
 for(const path of ["color.jpg","rgbd"]){
 let at=0,n=0,sum=0;
 const start=performance.now();
 while(performance.now()-start<2400){
 const r=await fetch(url+path+"?after="+at,{signal:AbortSignal.timeout(3000)});
 if(!r.ok)throw Error(path+" status "+r.status);
 const bytes=new Uint8Array(await r.arrayBuffer());
 const offset=path==="rgbd"?153600:0;
 if(bytes[offset]!==255 || bytes[offset+1]!==216)throw Error("Bad JPEG");
 if(offset){
 const t=Number(r.headers.get("x-capture-ms"));
 if(t<=at)throw Error("Duplicate frame");
 at=t;sum+=Date.now()-at;
 }else await wait(66);
 n++;
 }
 console.log(path,n*1000/(performance.now()-start),"fps",sum/n,"ms (paired only)");
 }
 run("C:/Program Files/Google/Chrome/Application/chrome.exe",["--headless","--disable-background-networking","--no-first-run","--user-data-dir="+mkdtempSync(resolve("../.tmp/rs-check-")),"http://127.0.0.1:14173/"]);
 for(let i=0;i<40 && readings.length<11;i++)await wait(500);
 if(!readings.length)throw Error("No live preview readings");
} finally {
 for(const child of children)child.kill();
 await server?.close();
}
