import { linkedInput } from './vision.js';
import { createInbox } from './inbox.js';

const kinds = { text: '文字', motion: '动作', voice: '语音转写' };
const headers = { 'X-NPC-Link': 'v1' };

export function connectPlayer({ demo, ready, play, mode, responding, onPending, tracking = () => false, sample }) {
  const box = document.createElement('section');
  box.id = 'player-link';
  box.innerHTML = '<strong></strong><span role="status"></span><small></small><button type="button" hidden></button>';
  document.getElementById('app').append(box);
  const [title, status, last, button] = box.children;
  title.textContent = demo ? '模拟玩家 · 本地规则' : '玩家输入 v1 · 本地规则';
  status.textContent = '正在连接…';
  const inbox = createInbox();
  let playing = false, sending = false, requested = 0, count = 0;
  const host = 'http://127.0.0.1:4180';
  const notify = data => parent.postMessage({type:'semantic-state',...data},host);
  let online=false,completed='',failed=false,received='',session='';
  const available=()=>online && !playing && !inbox.pending && ready();
  async function deliver(line) {
    const input = linkedInput(line, tracking(), sample);
    if (!input) return;
    await play(input);
    line.failed = input.failed;
  }
  if(!demo && parent!==window){
    window.addEventListener('message',async e=>{
      const packet=e.data;
      if(e.origin!==host || e.source!==parent || packet?.type!=='semantic-turn')return;
      const {ticket,observation}=packet;
      if(!available() || typeof observation!=='string' || !observation.trim() ||
          observation.length>600 || !Number.isFinite(packet.at) || Math.abs(Date.now()-packet.at)>1500){
        notify({ticket,result:'busy'});return;
      }
      playing=true;
      notify({ticket,result:'accepted'});
      last.textContent='已检查场景内的玩家模型';
      try {
        const turn={text:'',actions:[],visualTurn:true};
        await deliver(turn);
        count++;
        notify({ticket,result:turn.failed?'failed':'done'});
      } catch {notify({ticket,result:'failed'});}
      finally {playing=false;}
    });
  }
  async function request(path, method = 'GET') {
    const response = await fetch('/__npc_input' + path, { headers, method, cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw Error(data.mock || 'offline');
    return data;
  }
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = sending = true;
    requested = Date.now();
    try { await request('/next', 'POST'); }
    catch { status.textContent = '发送失败，请检查模拟器'; requested = 0; }
    finally { sending = false; }
  };
  async function dispatch() {
    if (playing || !inbox.pending || !ready()) return;
    const { line, kind, id } = inbox.take();
    requested = 0;
    playing = true;
    last.textContent = '#' + id + ' ' + kinds[kind] + ' · ' +
      [...line.actions.map(a => a.label), line.text].filter(Boolean).join(' · ');
    try { await deliver(line); count++; }
    catch { line.failed=true;last.textContent = '本次播放失败，请检查角色与页面状态'; }
    finally { if(line.ticket){completed=line.ticket;failed=!!line.failed;} playing = false; }
  }
  async function poll() {
    try {
      const data = await request(inbox.path);
      if(session!==data.session){
        session=data.session;
        received=completed='';
      }
      inbox.ingest(data);
      if(inbox.pending)onPending?.(inbox.hasSpeech);
      for(const e of data.events??[])if(e.oneShot)received=e.session+'/'+e.id;
      online=true;
      void dispatch();
      const waiting = playing || inbox.pending || !ready();
      status.textContent = (waiting ? '处理中' : '已连接') + ' · 已处理 ' + count +
        (inbox.missed ? ' · 缓存过期 ' + inbox.missed : '') +
        (inbox.skipped ? ' · 跳过 ' + inbox.skipped : '');
      if (demo && kinds[data.mock]) {
        button.hidden = false;
        button.disabled = !!waiting || sending || Date.now() - requested < 3000;
        button.textContent = '发送模拟' + kinds[data.mock];
      }
    } catch (error) {
      online=false;
      button.disabled = true;
      status.textContent = error.message === 'failed' ? '模拟器未启动，请检查 4180 端口和 Python 后重启' :
        error.message === 'starting' ? '模拟器准备中…' : '等待 4180 服务 · 自动重连中';
    } finally {
      if(!demo){
        const source=mode?.()==='llm'?'API':'Mock';
        title.textContent='玩家输入 v1 · '+source;
        if(parent!==window)notify({ready:available(),online,source,session,received,completed,failed,responding:playing || responding()});
      }
      setTimeout(poll, 160);
    }
  }
  void poll();
}
