// Node.js 18+. Run as a separate process, not in the capture page.
let cursor=0, session="";
function handle(e){
  console.log(e.id,e.kind,e.text,e.analysis?.interpretation??"");
}
while(true){
  let batch;
  try{
    const r=await fetch("http://127.0.0.1:4180/npc/v1/events?after="+cursor,{signal:AbortSignal.timeout(2000)});
    if(!r.ok)throw Error(r.status);
    batch=await r.json();
  }catch{
    await new Promise(r=>setTimeout(r,1000));
    continue;
  }
  if(session!==batch.session){session=batch.session;cursor=0;continue;}
  if(cursor<batch.oldest-1){console.warn("Some events expired");cursor=batch.oldest-1;}
  for(const e of batch.events)if(e.id>cursor){handle(e);cursor=e.id;}
  await new Promise(r=>setTimeout(r,150));
}
