import { PLAYER_ACTIONS, playerGestureDuration } from '../compile/playerGesture.js';
import { GESTURES } from '../compile/gestures.js';

// 所有别名整段匹配。不能把“没有点头”“假装没看见他挥手”当成动作。
const aliases = [
  ['reach_out', /(?:向前|往前)?伸(?:了|出|出了|了出|一伸)?(?:右)?手(?:来|去)?|(?:把|将)?(?:右)?手(?:向前|往前)?伸出(?:来|去)?/],
  ['nod', /点(?:了)?(?:点|一下|下)?头|点头示意|颔首/],
  ['shake', /摇(?:了)?(?:摇|一下|下)?头|摆(?:了)?摆头/],
  ['wave_left', /(?:用)?左手挥(?:了)?(?:挥)?手?|挥(?:了)?(?:挥)?左手/],
  ['wave', /(?:用右手)?挥(?:了)?(?:挥|一下|下)?(?:右)?手|招(?:了)?(?:招)?手|挥手(?:示意|告别|打招呼)/],
  ['thumbs_up', /竖(?:起|了|起了)?(?:大)?拇指|比(?:了)?(?:个)?赞|点赞/],
  ['raise_hand', /举(?:起|了|起了)?(?:右)?手|抬起(?:右)?手|把(?:右)?手举起来/],
  ['shrug', /耸(?:了)?(?:耸|一下)?肩(?:膀)?/],
  ['palm_up', /摊(?:了)?(?:摊|开)?(?:双|两)?手/],
  ['hand_chest', /(?:把|将)?(?:右)?手(?:放|按|贴)(?:到|在|向)?(?:心口|胸前|胸口)|抚胸/],
  ['lean_forward', /(?:身体|身子|上身)?(?:向|往)?前倾(?:身)?|探身/],
  ['lean_back', /(?:身体|身子|上身)?(?:向|往)?后(?:倾|仰)(?:身)?/],
  ['look_down', /低(?:下|了|下了)?头(?:思考|沉思)?/],
  ['look_up', /抬(?:起|了|起了)?头/],
  ['point_forward', /(?:用右手)?(?:指向前方|(?:向|往)前指)/],
].map(([token, pattern]) => [token, new RegExp('^(?:'+pattern.source+')$')]);

const modifiers = [
  ['rate', 0.75, /^(?:缓慢|慢慢|慢速|徐徐)/],
  ['rate', 1.30, /^(?:快速|迅速|飞快|快快)/],
  ['strength', 0.74, /^(?:轻轻|轻微|微微|轻柔|悄悄|偷偷|稍微|小幅度|小幅|轻)/],
  ['strength', 1.22, /^(?:用力|大力|使劲|重重|大幅度|大幅|猛)/],
];

export const ROLEPLAY_TOKENS = Object.freeze(aliases.map(([token]) => token));

function actionOf(part) {
  let rest = part.replace(/^(?:首先|先|然后|接着|随后|最后|再|又)/,'');
  const options = {};
  for (;;) {
    const mod = modifiers.find(([, , re]) => re.test(rest));
    if (!mod) break;
    const [key, value, re] = mod;
    if (options[key]) return null;
    options[key] = value;
    rest = rest.replace(re,'').replace(/^[地的、]/,'');
  }
  const offer=/^(?:伸手)?(?:递出|递给你|递上|递)(?:一杯)?(?:水杯|杯子|杯|水)$|^(?:把|将)?(?:水杯|杯子|水)递(?:出|出去|给你|过去)$/.test(rest);
  const sustain=offer || /^(?:保持伸手|持续伸手|伸手不收回)$/.test(rest);
  const token = sustain?'reach_out':aliases.find(([, re]) => re.test(rest))?.[0];
  if (!token) return null;
  const spec = PLAYER_ACTIONS.find(a => a.token === token);
  const label = token==='reach_out' ? '伸出右手' : spec?.label ?? GESTURES[token].desc.split('（')[0];
  const duration = playerGestureDuration(token, options.rate);
  return { token, label:offer?'递出水杯':label, duration, ...options, ...(sustain?{sustain,offer}:{}) };
}

export function parseRoleplay(input) {
  const raw = input.trim();
  const cmd=raw.match(/[（(]\s*(收回(?:右?手|水杯|杯子)?|撤回|放下(?:水杯|杯子|杯|水)?|(?:(?:把|将)?(?:水杯|杯子|水))?放(?:到|在|回)(?:台座|台子|台面|台|桌子|桌)上?|(?:拿起|取回|取走)(?:水杯|杯子|杯|水))\s*[）)]/);
  if(cmd){
    const text=raw.replace(cmd[0],'').trim();
    if(/[（(）)]/.test(text))return {error:'取放或收回请单独操作，可在后面加对白。'};
    return {text,actions:[],cupAction:/^收|^撤/.test(cmd[1])?'cancel':/^拿|^取/.test(cmd[1])?'take':'place'};
  }
  let text = '', note = null, previous = 0, seconds = 0;
  const actions = [];
  for (const char of raw) {
    if ('（('.includes(char)) {
      if (note !== null) return {error:'动作括号不能嵌套，请分开写。'};
      note = '';
    } else if ('）)'.includes(char)) {
      if (note === null) return {error:'动作缺少左括号。'};
      const items = note.replace(/\s+/gu,'').replace(/[。.!！]+$/,'')
        .replace(/^(?:然后|接着|随后|再)/,'')
        .split(/[,，、；;。→]+(?:然后|接着|随后|再)?|然后|接着|随后|再|并且/);
      for (const item of items) {
        if (!item) return {error:'括号内缺少动作，试试（点头）或（先挥手，再摇头）。'};
        const act = actionOf(item);
        if (!act) return {error:'暂不支持「'+item.slice(0,26)+'」。请修改或删除这条动作后再发送。'};
        const delay = Math.min(0.65, text.slice(previous).trim().length * 0.075);
        actions.push({...act, offset:text.length, delay});
        previous = text.length;
        seconds += delay + act.duration;
        // 给 10 秒的感知历史留出渲染与收势余量。
        if (seconds > 8 || actions.length > 6) return {error:'本句动作较长，请分开发送（最多 6 个动作、约 8 秒）。'};
      }
      note = null;
    } else if (note !== null) note += char;
    else text += char;
  }
  if (note !== null) return {error:'动作缺少右括号。'};
  const leading = text.length - text.trimStart().length;
  text = text.trim();
  for (const act of actions) act.offset = Math.max(0, Math.min(text.length, act.offset-leading));
  if (actions.length && !/[\p{L}\p{N}\p{S}]/u.test(text)) text = '';
  return { text, actions };
}

// 动作标记只驱动玩家。交给识别层的额外数据只有动作序号和对白位置。
export function createRoleplayPlayer({ input, sample, show, now = () => performance.now()/1000 }) {
  let current = null;
  function stop() {
    if (!current) return;
    if (current.owned === input.epoch && input.playing) input.stop();
    current = null;
    show('');
  }
  async function run({text,actions}, onStart) {
    stop();
    const job = { epoch:input.epoch, owned:null };
    current = job;
    async function wait(until, moving) {
      while (current === job && input.epoch === job.epoch) {
        if (moving) sample(now());
        const left = until - now();
        if (left <= 0 && (!moving || !input.playing)) return true;
        await new Promise(resolve => setTimeout(resolve, Math.max(5,Math.min(33,1000*left))));
      }
      return false;
    }
    try {
      for (const [i,act] of actions.entries()) {
        const prefix = text.slice(0,act.offset).trim();
        const progress = '你 · ' + (i+1) + '/' + actions.length;
        if (act.delay) {
          show(progress+'　'+prefix);
          if (!await wait(now()+act.delay,false)) return;
        }
        if (job !== current || input.epoch !== job.epoch) return;
        const at = now();
        const started = input.play(act.token,at,act);
        if (!started) throw Error('该动作不可用');
        job.owned = job.epoch = started.epoch;
        onStart(started.epoch, act.offset);
        show([progress, prefix, '〔'+act.label+'〕'].filter(Boolean).join('　'));
        if (!await wait(at+started.dur,true)) return;
      }
    } finally {
      if (current === job) stop();
    }
  }
  return { run, stop };
}
