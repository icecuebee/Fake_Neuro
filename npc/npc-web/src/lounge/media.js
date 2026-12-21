import {createTTS} from '../play/tts.js';
import {neuralVoice} from '../play/neuralVoice.js';
import {bindConnection} from '../localConnection.js';
import {localProfile} from '../ui.js';

const $=id=>document.getElementById(id);
// Start before VRM setup and shader compilation can block the first frame.
const loungeProfile=localProfile(12000);
export function mediaControls(joint,actors,log){
  const dialog=$('media'),enabled=$('tts-toggle'),note=$('voice-note');
  const fields=['endpoint','model','token'].map($);
  const button=$('api-toggle'),status=$('api-result');
  enabled.checked=joint;
  const system=createTTS({enabled:joint});
  const output=neuralVoice(system,joint,true);
  let second=null;
  if(joint){
    const first=dialog.querySelector('select');
    first.parentElement.prepend(actors[0].name);
    const row=document.createElement('label');
    second=first.cloneNode(true);
    second.setAttribute('aria-label',actors[1].name+'音色');
    second.value=localStorage.getItem('npc.lounge.voice2')||'5';
    second.onchange=()=>localStorage.setItem('npc.lounge.voice2',second.value);
    row.append(actors[1].name,second);
    $('voices').append(row);
    note.textContent='点击场景启用声音。默认使用本地 03 和 05，启用茉兔时两人共用云端音色。';
  }else note.textContent='此入口使用浏览器系统语音。真人联调入口提供本地音色、听写和动捕。';
  $('settings').onclick=()=>dialog.showModal();
  $('close-media').onclick=()=>dialog.close();
  enabled.onchange=()=>{
    output.enabled=enabled.checked;
    if(enabled.checked)output.warmup();
  };
  document.addEventListener('pointerdown',()=>{if(output.enabled)output.unlock?.();});
  let active=null;
  const source=$('api-source');
  button.disabled=true;
  const profile=loungeProfile.then(async saved=>{
    if(saved){
      $('source-choice').hidden=false;
      $('local-model').textContent=saved.host+' · '+saved.model+'（密钥仅由本机服务读取）';
    }else source.value='manual';
    await selectSource();
    return saved;
  });
  let manual;
  async function selectSource(){
    if(active)stop();
    const local=source.value==='local';
    $('local-model').hidden=!local;
    for(const field of fields)field.disabled=local;
    for(const id of ['manual-model','forget','api-info'])$(id).hidden=local;
    button.disabled=true;
    if(!local){
      manual??=bindConnection(fields,$('api-info'),$('forget'),'current',button);
      await manual;
    }
    button.disabled=false;
  }
  source.onchange=selectSource;
  function stop(){
    active?.abort();
    active=null;
    for(const a of actors){a.brain.setMode('mock');a.brain.setLLMConfig(null);}
    button.textContent='启动 API';
    status.textContent='已切回本地模拟';
  }
  button.onclick=async()=>{
    if(active){stop();return;}
    const saved=await profile;
    const local=source.value==='local'&&saved;
    const [endpoint,model,apiKey]=local?['/__npc_llm',saved.model,'']:fields.map(field=>field.value.trim());
    if(!local){
      try{
        const u=new URL(endpoint);
        if(u.username||u.password||u.search||u.hash||
          !(u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))throw Error();
      }catch{status.textContent='请填写 HTTPS 或本机 HTTP 接口地址';return;}
    }
    if(!model){status.textContent='请填写模型名称';return;}
    active=new AbortController();
    for(const a of actors){
      a.brain.setLLMConfig({endpoint,model,apiKey,sessionSignal:active.signal,stream:false});
      a.brain.setMode('llm');
    }
    button.textContent='暂停 API';
    status.textContent='已启用，下一次对话将调用模型';
  };
  for(const field of fields)field.addEventListener('input',()=>{if(active&&source.value==='manual')stop();});
  $('forget').addEventListener('click',stop);
  window.addEventListener('pagehide',()=>{active?.abort();output.cancel();});
  return {
    get mode(){return active?'llm':'mock';},
    get playing(){return output.speaking;},
    cancel:()=>output.cancel(),
    async think(a,text,options){
      const token=active;
      const result=await a.brain.think(text,options);
      if(token&&token===active&&!options.signal?.aborted){
        if(result.source==='llm')status.textContent=a.name+' · 模型已回应';
        else {status.textContent='模型没有返回可用的计划';log(null,a.name+' 的模型请求未成功，本轮使用本地回应。');}
      }
      return result;
    },
    async speak(a,utterance,start){
      if(!output.enabled||!output.supported){start();return;}
      let began=false;
      try{
        await output.speak(utterance.text,utterance.prosody,{
          voice:a===actors[1]?second?.value:undefined,
          onStart:()=>{began=true;start();a.lips.begin(utterance.text,performance.now());},
          onBoundary:word=>a.lips.word(word),onEnd:()=>a.lips.end()
        });
      }finally{
        a.lips.end();
        if(!began){start();if(output.enabled)note.textContent='未能播放，请点击场景或选择系统语音。';}
      }
    }
  };
}
