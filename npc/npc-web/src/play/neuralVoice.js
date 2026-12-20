import { bindConnection } from '../localConnection.js';
export function neuralVoice(system, joint, roleVoices=false) {
  if (!joint) return system;
  const label = document.querySelector('#tts-toggle').closest('label');
  label.querySelector('span').textContent = 'NPC 语音';
  const row = document.createElement('div');
  row.className = 'row';
  row.innerHTML = '<select aria-label="NPC 音色"><option value="G">G · IndexTTS 2.5 高兴</option><option value="Q">Q · VoxCPM2</option><option value="3">轻快 · 03</option><option value="5">柔和 · 05</option><option value="19">温暖 · 19</option><option value="36">俏皮 · 36</option><option value="system">系统语音</option></select><button type="button">试听</button><small></small>';
  label.after(row);
  const [select, button, status] = row.children;
  row.style.flexWrap = 'wrap';
  select.style.maxWidth = '70%';
  const panel = document.createElement('div');
  panel.innerHTML = '<h3>A · 千问茉兔 Momo</h3><label class="row">百炼北京站<input type="password" placeholder="DashScope API Key" autocomplete="off"></label><p class="api-note">独立于对话模型。启动后仅将 NPC 台词发送给阿里云合成，可能按量计费。密钥加密保存在此浏览器。</p><button type="button">启动茉兔</button> <button type="button">试听茉兔</button> <button type="button">清除密钥</button><div class="dim"></div>';
  document.querySelector('#api-info').after(panel);
  const secret = panel.querySelector('input');
  const [toggle, audition, clear] = panel.querySelectorAll('button');
  const hint = panel.querySelector('.dim');
  bindConnection([secret], hint, clear, 'momo', toggle);
  let online = false;
  function mode(active) {
    cancel();
    online = active;
    toggle.textContent = active ? '暂停茉兔' : '启动茉兔';
    select.disabled = active;
    hint.textContent = active ? '茉兔已启用' : '已切回本地';
  }
  toggle.onclick = () => {
    if (!online && !secret.value.trim()) { hint.textContent = '请先填写百炼密钥'; return; }
    mode(!online);
  };
  clear.addEventListener('click',()=>mode(false));
  secret.addEventListener('input',()=>{ if (online) mode(false); });
  audition.onclick = () => {
    if (!online) { hint.textContent = '请先启动茉兔'; return; }
    if (!system.enabled) { hint.textContent = '请先在 F2 开启语音'; return; }
    button.click();
  };
  const key = roleVoices?'npc.lounge.voice1':'npc.favorites.voice';
  select.value = localStorage.getItem(key) || (roleVoices?'3':'G');
  if (!select.value) select.value = '3';
  let generation = 0, pending = 0, current, duration, tail = Promise.resolve();
  function cancel() {
    generation++;
    pending = 0;
    current?.abort();
    tail = Promise.resolve();
    system.cancel();
    status.textContent = '';
  }
  select.onchange = () => { cancel(); localStorage.setItem(key, select.value); };
  button.onclick = () => {
    if (!system.enabled) status.textContent = '请开启语音';
    else speak('嗨，你来啦！今天想聊点什么呀？');
  };
  // One output device and a small memory-only cache. Never retain service keys or fallback results under G/Q.
  const cache=new Map();
  let context, lastEnd=-Infinity;
  function unlock(){
    if(!window.AudioContext)return;
    context ??= new AudioContext({latencyHint:'interactive'});
    if(context.state==='suspended')context.resume().catch(()=>{});
  }
  function warmup(){
    if(!system.enabled)return;
    if(select.value==='system')return system.warmup();
    unlock();
    if(!online && !pending)fetch('/__joint_voice',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text:'好。',sid:3,speed:1.04}),signal:AbortSignal.timeout(10000)
    }).then(r=>r.arrayBuffer()).catch(()=>{});
  }
  async function play(text, prosody, opts, signal) {
    let started=false;
    try {
      const voice=online?'A':(opts.voice||select.value);
      const favorite=['G','Q','A'].includes(voice);
      status.textContent='合成中';
      if(online)hint.textContent='茉兔合成中';
      unlock();
      const ctx=context;
      const resolveAudio=async id=>{
        const tag=id+'|'+text;
        if(id!=='A' && cache.has(tag))return cache.get(tag);
        const remote=favorite && id===voice;
        const response=await fetch(remote?'/__favorite_voice':'/__joint_voice',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify(remote?{text,voice,key:online?secret.value.trim():undefined}:{text,sid:Number(id),speed:1.04}),
          signal:AbortSignal.any([signal,AbortSignal.timeout(remote?48000:22000)])
        });
        if(!response.ok)throw Error(String(response.status));
        const buffer=await ctx.decodeAudioData(await response.arrayBuffer());
        if(id!=='A' && buffer.duration<12){
          if(cache.size>=12)cache.delete(cache.keys().next().value);
          cache.set(tag,buffer);
        }
        return buffer;
      };
      let backup=false, clip;
      try{clip=await resolveAudio(voice);}
      catch(error){
        if(signal.aborted || !['G','Q'].includes(voice))throw error;
        backup=true;
        clip=await resolveAudio('3');
      }
      signal.throwIfAborted();
      if(ctx.state!=='running')throw Error('点击窗口启用声音');
      // Include real leading samples on a cold device. Copy every original sample, including sample zero.
      const lead=ctx.currentTime-lastEnd>2 ? .14 : .025;
      const offset=Math.ceil(clip.sampleRate*lead);
      const data=ctx.createBuffer(clip.numberOfChannels,clip.length+offset,clip.sampleRate);
      for(let channel=0;channel<clip.numberOfChannels;channel++)
        data.copyToChannel(clip.getChannelData(channel),channel,offset);
      const source=ctx.createBufferSource();
      source.buffer=data;
      source.connect(ctx.destination);
      await new Promise((resolve,reject)=>{
        const origin=ctx.currentTime+.012;
        const audible=origin+offset/data.sampleRate;
        let done=false, index=-1;
        const bounds=[];
        function finish(error){
          if(done)return;
          done=true;
          clearInterval(timer);
          clearTimeout(limit);
          signal.removeEventListener('abort',abort);
          source.onended=null;
          try{source.stop();}catch{}
          source.disconnect();
          lastEnd=ctx.currentTime;
          if(signal.aborted)return resolve();
          if(error && !started)return reject(error);
          duration=clip.duration*1000;
          status.textContent=error?'播放中断':backup?voice+' 未就绪 · 已用 03':'播放完成';
          if(online)hint.textContent=status.textContent;
          resolve();
          opts.onEnd?.({durationMs:duration,bounds});
        }
        const abort=()=>finish();
        signal.addEventListener('abort',abort,{once:true});
        const timer=setInterval(()=>{
          const t=ctx.currentTime-audible;
          if(t<0 || done)return;
          if(!started){
            started=true;
            status.textContent=backup?voice+' 未就绪 · 备用 03':voice+' · 播放中';
            if(online)hint.textContent='茉兔播放中';
            opts.onStart?.();
          }
          const i=Math.min(text.length-1,Math.floor(text.length*t/clip.duration));
          if(i===index)return;
          index=i;
          const ev={charIndex:i,charLength:1,atMs:t*1000};
          bounds.push(ev);opts.onBoundary?.(ev);
        },20);
        const limit=setTimeout(()=>finish(Error('timeout')),data.duration*1000+4500);
        source.onended=()=>finish();
        try{source.start(origin);}catch(error){finish(error);}
      });
    } catch (e) {
      if (!signal.aborted && !started) {
        status.textContent = online ? '茉兔连接失败 · 系统备用' : select.value + ' 不可用 · 系统备用';
        if (online) hint.textContent = '茉兔失败 ' + e.message + ' · 请检查北京站密钥和额度';
        await system.speak(text, prosody, opts);
      }
    }
  }
  function speak(text, prosody = {}, opts = {}) {
    if (!system.enabled || !text?.trim()) return Promise.resolve();
    if (!opts.queue) cancel();
    if (!online && (opts.voice||select.value) === 'system') return system.speak(text, prosody, opts);
    const gen = generation;
    pending++;
    tail = tail.then(async () => {
      if (gen !== generation) return;
      current = new AbortController();
      try { await play(text, prosody, opts, current.signal); }
      finally { if (generation === gen) { pending--; current = null; } }
    });
    return tail;
  }
  return {
    speak, cancel, warmup, unlock,
    get neural() { return online || select.value !== 'system'; },
    get enabled() { return system.enabled; },
    set enabled(v) { if (!v) cancel(); system.enabled = v; },
    get supported() { return this.neural || system.supported; },
    get speaking() { return pending > 0 || system.speaking; },
    get voiceName() { return online ? 'Momo' : this.neural ? select.selectedOptions[0].textContent : system.voiceName; },
    get voiceCount() { return this.neural ? 7 : system.voiceCount; },
    get lastDurationMs() { return this.neural ? duration : system.lastDurationMs; }
  };
}
