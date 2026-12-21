// Device-local storage. No secret is put in a URL, project file or log.
const dbName="npc-link-connection-v1";
function result(req){
  return new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function open(){
  const req=indexedDB.open(dbName,1);
  req.onupgradeneeded=()=>req.result.createObjectStore("connection");
  return result(req);
}
async function write(db,value,slot){
  const tx=db.transaction("connection","readwrite");
  const store=tx.objectStore("connection");
  if(value)store.put(value,slot);else store.delete(slot);
  await new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error);
  });
}
export async function bindConnection(fields, status, clear, slot="current", trigger=document.getElementById("api-toggle")){
  let dirty=false, generation=0, key;
  function display(text){status.textContent=text}
  let db;
  try{
    db=await open();
    const saved=await result(db.transaction("connection").objectStore("connection").get(slot));
    if(saved){
      key=saved.key;
      const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:saved.iv},key,saved.cipher);
      const data=JSON.parse(new TextDecoder().decode(plain));
      if(!dirty && fields.every(el=>!el.value)){
        fields.forEach((el,i)=>el.value=data[i]);
        display("已恢复本机配置 · 点击启动后才调用");
      }
    }else key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  }catch{display("浏览器存储不可用，请允许本站存储");return}
  async function save(){
    dirty=true;
    const revision=++generation;
    const values=fields.map(el=>el.value.trim());
    try{
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(JSON.stringify(values)));
      if(revision!==generation)return;
      await write(db,{key,iv,cipher},slot);
      if(revision===generation)display("已加密保存到当前浏览器");
    }catch{display("保存失败，请检查浏览器存储权限")}
  }
  fields.forEach(field=>field.addEventListener("input",save));
  trigger.addEventListener("click",()=>{if(!fields[0].disabled)void save();});
  clear.onclick=async()=>{
    if(fields[0].disabled)return;
    generation++;
    fields.forEach(field=>field.value="");
    try{await write(db,null,slot);display("本机配置已清除")}
    catch{display("清除失败，请检查浏览器存储权限")}
  };
}
