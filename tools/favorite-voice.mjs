import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';

const root=fileURLToPath(new URL('../.tmp/voice-v2/', import.meta.url));
const script=fileURLToPath(new URL('./favorite-voice.py', import.meta.url));
let worker, busy=false;
function stop(){
  worker?.proc.kill();
  worker=null;
}
process.once('exit',stop);
function local(voice,text){
  const index=existsSync(resolve(root,'index-tts-main/.venv/Scripts/python.exe'))?'index-tts-main':'index';
  const home=resolve(root,voice==='G'?index+'/.venv':'vox');
  const python=resolve(home,'Scripts/python.exe');
  const model=resolve(root,voice==='G'?'IndexTTS-2.5':'VoxCPM2');
  if(!existsSync(python)||!existsSync(resolve(model,voice==='G'?'.synth-ok':'.ready')))throw Error('offline');
  if(worker?.voice!==voice){
    stop();
    const proc=spawn(python,['-B','-X','utf8',script,voice],{
      cwd:voice==='G'?resolve(root,index):root, windowsHide:true,
      stdio:['pipe','pipe','ignore'],env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'}
    });
    const lines=createInterface({input:proc.stdout});
    worker={voice,proc,lines};
    proc.stdin.on('error',()=>{});
    proc.once('error',()=>lines.close());
    proc.once('exit',()=>{if(worker?.proc===proc)worker=null});
  }
  const {proc,lines}=worker;
  return new Promise((ok,fail)=>{
    function finish(line){
      clearTimeout(timer);
      lines.off('line',receive);
      lines.off('close',finish);
      if(line?.startsWith('WAV '))ok(Buffer.from(line.slice(4),'base64'));
      else{stop();fail(Error('unavailable'))}
    }
    function receive(line){if(line.startsWith('WAV ')||line==='FAILED')finish(line)}
    const timer=setTimeout(finish,44000);
    lines.on('line',receive);
    lines.once('close',finish);
    proc.stdin.write(JSON.stringify(text)+'\n');
  });
}
async function momo(key,text){
  const signal=AbortSignal.timeout(20000);
  const r=await fetch('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',{
    method:'POST',redirect:'error',signal,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({model:'qwen3-tts-flash',input:{text,voice:'Momo',language_type:'Chinese'}})
  });
  if(!r.ok)throw Error('service',{cause:r.status});
  const {output}=await r.json();
  const url=new URL(output.audio.url);
  if(url.protocol!=='https:'||!url.hostname.endsWith('.aliyuncs.com'))throw Error('url');
  const audio=await fetch(url,{redirect:'error',signal});
  if(!audio.ok)throw Error('audio');
  return Buffer.from(await audio.arrayBuffer());
}
export async function favorite(req,res){
  if(req.method!=='POST'||req.headers.origin!=='http://127.0.0.1:5178'||req.headers['content-type']!=='application/json')return res.writeHead(403).end();
  const parts=[];
  let size=0;
  for await(const chunk of req){
    if((size+=chunk.length)>8192)return res.writeHead(413).end();
    parts.push(chunk);
  }
  if(busy)return res.writeHead(429).end();
  busy=true;
  try{
    const {text,voice,key}=JSON.parse(Buffer.concat(parts).toString());
    if(!['G','A','Q'].includes(voice)||typeof text!=='string'||!text.trim()||text.length>320||
      (voice==='A' && (typeof key!=='string'||!key.trim())))return res.writeHead(400).end();
    const audio=voice==='A'?await momo(key,text):await local(voice,text);
    if(audio.length<45||audio.toString('ascii',0,4)!=='RIFF')throw Error('audio');
    res.writeHead(200,{'Content-Type':'audio/wav','Cache-Control':'no-store'}).end(audio);
  }catch(e){res.writeHead([400,401,403,429].includes(e.cause)?e.cause:503).end()}
  finally{busy=false}
}
