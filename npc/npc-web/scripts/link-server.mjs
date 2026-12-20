import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const local = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// 演示只启动仓库自带的模拟器。未读到输入提示前不访问 4180，避免误连真人服务。
function startMock(server) {
  const root = resolve(server.config.root, '../..');
  const bundled = resolve(root, 'NPC-Link-v1/runtime/python.exe');
  const python = process.platform === 'win32' && existsSync(bundled) ? bundled :
    (process.platform === 'win32' ? 'python' : 'python3');
  const child = spawn(python, ['-B', '-u', '-X', 'utf8', 'shared/mock.py'],
    { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  let state = 'starting', buffer = '';
  const fail = () => { state = 'failed'; };
  child.on('error', fail);
  child.on('exit', fail);
  child.stdin.on('error', fail);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer = (buffer + chunk).slice(-256);
    const match = buffer.match(/Enter = (text|motion|voice), q = quit > $/);
    if (match && state !== 'failed') state = match[1];
  });
  const close = () => { if (child.exitCode === null) child.kill(); };
  server.httpServer.once('close', close);
  return {
    get state() { return state; },
    next() {
      if (!['text', 'motion', 'voice'].includes(state)) return false;
      state = 'starting';
      child.stdin.write('\n');
      return true;
    },
  };
}

export function playerLink({ demo = false, port = 4180 } = {}) {
  return {
    name: 'npc-local-input', apply: 'serve',
    configureServer(server) {
      const mock = demo ? startMock(server) : null;
      server.middlewares.use('/__npc_input', async (req, res) => {
        const reply = (status, body = {}) => {
          res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(body));
        };
        if (!local.has(req.socket.remoteAddress) || req.headers['sec-fetch-site'] !== 'same-origin' ||
            req.headers['x-npc-link'] !== 'v1') return reply(403);
        if (mock && req.url === '/next' && req.method === 'POST') {
          return reply(mock.next() ? 200 : 409);
        }
        // 只允许两个固定 GET，绝不转发浏览器的请求头、任意地址或感知端控制命令。
        if (req.method !== 'GET' || !/^\/(health|events\?after=\d{1,16})$/.test(req.url)) return reply(404);
        if (mock?.state === 'failed') return reply(503, { mock: 'failed' });
        if (mock?.state === 'starting') return reply(503, { mock: 'starting' });
        try {
          const upstream = await fetch('http://127.0.0.1:'+port+'/npc/v1' + req.url, {
            redirect: 'error', signal: AbortSignal.timeout(2000),
          });
          if (!upstream.ok) return reply(502);
          const { version, session, oldest, latest, events } = await upstream.json();
          // 只保留轮次标记。动作标签供玩家模型使用，不转发分析、推测或录音。
          const rows = events?.map(({version,session,id,kind,utterance,actions,oneShot}) => ({
            version,session,id,kind,utterance,actions, ...(oneShot === true ? {oneShot:true} : {})
          }));
          reply(200, { version, session, oldest, latest, events: rows, mock: mock?.state });
        } catch { reply(503); }
      });
    },
  };
}
