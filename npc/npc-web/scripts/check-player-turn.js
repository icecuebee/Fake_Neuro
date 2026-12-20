import assert from 'node:assert/strict';
import { createGestureInput, PLAYER_ACTIONS } from '../src/play/gestureInput.js';
import { createPipeline } from '../src/perceive/pipeline.js';
import { interpret } from '../src/brain/interpret.js';
import { buildUserMessage } from '../src/brain/prompt.js';

let n = 0;
const check = (value, label) => { assert.ok(value, label); n++; };
const visible = { seen:true, visibility:'clear' };
const gateFrame = { entities:[{...visible, id:'player_1'}] };
const presence = {tier:'clear',seen:true,distance:1.4};

function capture(actions, fps, seed = 1, epochs) {
  const p = createPipeline(), input = createGestureInput({seed});
  let start = 0;
  for (const token of actions) {
    const a = input.play(token, start);
    const emit = (bones, t, epoch) => p.push(bones, t, epoch, visible);
    for (let t=start; t<=start+a.dur+1/fps; t+=1/fps) input.advance(t,emit);
    start += a.dur+0.3;
  }
  return p.observeWindow({ since:0,until:start,gateFrame,epochs });
}
for (const a of PLAYER_ACTIONS) {
  for (const fps of [5,8,15,30,60]) {
    const g = capture([a.token],fps, fps*37);
    check(g.sem === a.token && g.certainty === 'observed', a.token+' '+fps+' fps '+JSON.stringify(g.segments));
  }
}
const observe = (...actions) => capture(actions, 30);
const pair = observe('nod','shake');
check(pair.sequence.join() === 'nod,shake', '顺序保留');
check(capture(['nod','shake'], 8, 1, new Set([2])).sequence.join() === 'shake', '仅本轮');
const meaning = (text, g, prev) => interpret(text,g,presence,prev)?.meaning;
check(meaning('嗯',pair) !== meaning('嗯',observe('shake','nod')), '顺序改变理解');
check(meaning('好',observe('nod'),{herText:'那我们继续吗？'}) === '回应上一句提议', '承接提问');
check(meaning('好，我没意见。',observe('shake'))?.includes('确认'), '复合短答不覆盖摇头');
const wave=observe('wave');
check(meaning('不用了，谢谢',wave)==='婉拒', '拒绝');
check(meaning('再见',wave)==='道别', '道别');
check(meaning('嗨',wave)==='招呼', '招呼');
check(!meaning('你好',{...wave,ambiguous:true}), '含糊时不猜');
check(!meaning('你好',{...wave,certainty:'glimpsed'}), '余光不猜');
check(!interpret('你好',wave,{...presence,seen:false}), '不可见');
const line=buildUserMessage('好',1,pair,null,interpret('好',pair,presence));
check(/点头.*摇头/s.test(line) && !/nod|shake|Alt|epoch/.test(line), '给模型中文观测，不泄露键或动作代码');
check(!/点头|摇头/.test(buildUserMessage('好',1,{...pair, reason:'no-match'})), '未通过的动作不能进入上下文');
console.log(n+' 项通过');
